"""Exercise the copy-and-paste installer with Windows PowerShell and a local release."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import sysconfig
from threading import Thread
from zipfile import ZipFile

import pytest


pytestmark = pytest.mark.skipif(sys.platform != 'win32', reason='Windows PowerShell installer')
COMMAND_GENERATOR = Path(__file__).resolve().parents[1] / 'packaging/windows/install_command.py'
LICENSE_PATH = ('runtime/Lib/site-packages/pywin32-312.dist-info/licenses/'
                'com/win32comext/mapi/src/MAPIStubLibrary/LICENSE')


def test_release_artifact_name(monkeypatch):
    monkeypatch.syspath_prepend(str(COMMAND_GENERATOR.parent))
    build = runpy.run_path(str(COMMAND_GENERATOR.with_name('build.py')))
    assert build['PROJECT']['name'] == 'repolore'
    assert build['ARTIFACT'].name == 'RepoLore-0.2.0-windows-x64.zip'


def test_release_includes_application_resources(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(COMMAND_GENERATOR.parent))
    build = runpy.run_path(str(COMMAND_GENERATOR.with_name('build.py')))
    build['add_application'](tmp_path)
    for name in ('app/prompts/system.md', 'app/prompts/tasks/overview-web.md', 'app/config/agent.toml'):
        assert (tmp_path / name).read_bytes() == (build['ROOT'] / name).read_bytes()


@pytest.fixture
def release(tmp_path):
    """A real Python executable, with an inert desktop module in place of login and UI."""
    assets = tmp_path / 'assets'
    assets.mkdir()
    package = assets / 'RepoLore-test-windows-x64.zip'
    base = Path(sys.base_prefix)
    with ZipFile(package, 'w') as archive:
        archive.write(Path(sys._base_executable), 'RepoLore/runtime/python.exe')
        for library in base.glob('*.dll'):
            archive.write(library, f'RepoLore/runtime/{library.name}')
        version = f'{sys.version_info.major}{sys.version_info.minor}'
        archive.writestr(f'RepoLore/runtime/python{version}._pth',
                         f"..\n{sysconfig.get_path('stdlib')}\n{base / 'DLLs'}\n")
        archive.writestr('RepoLore/app/__init__.py', '')
        archive.write(COMMAND_GENERATOR.parents[2] / 'app/settings.py', 'RepoLore/app/settings.py')
        # The actual release contains this path. Its origin stream exceeded MAX_PATH in staging.
        archive.writestr(f'RepoLore/{LICENSE_PATH}', 'fixture license')
        archive.writestr('RepoLore/app/desktop.py', """
import json
import os
from pathlib import Path
import sys
from app.settings import env
result = {'cwd': os.getcwd(), 'args': sys.orig_argv}
Path(env('TEST_LAUNCH')).write_text(json.dumps(result), encoding='utf-8')
""")
    return package, hashlib.sha256(package.read_bytes()).hexdigest()


@contextmanager
def serve(assets):
    handler = partial(SimpleHTTPRequestHandler, directory=str(assets))
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


def install(local, launch_record, url, digest):
    generate = runpy.run_path(str(COMMAND_GENERATOR))['powershell_block']
    return run_paste(generate(url, digest), local, launch_record, local.parent)


def run_paste(block, local, launch_record, cwd):
    # Run the exact Release command as if pasted, under the user's execution policy.
    command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" + block
    env = {**os.environ, 'LOCALAPPDATA': str(local), 'REPOLORE_TEST_LAUNCH': str(launch_record)}
    return subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command],
                          env=env, cwd=cwd, capture_output=True, timeout=90,
                          encoding='utf-8', errors='replace')


def assert_launched(result, launch_record, local):
    assert result.returncode == 0, result.stdout + result.stderr
    assert launch_record.is_file(), result.stdout + result.stderr
    launch = json.loads(launch_record.read_text(encoding='utf-8'))
    root = Path(launch['cwd'])
    assert root.parent == local / 'RepoLore'
    assert Path(launch['args'][0]) == root / 'runtime/python.exe'
    assert launch['args'][1:] == ['-B', '-X', 'utf8', '-m', 'app.desktop']
    return root


def test_manual_build_can_be_moved_and_installed_before_release(tmp_path, release):
    package, digest = release
    render = runpy.run_path(str(COMMAND_GENERATOR))['write_install_command']
    script = render(package, digest, 'test', 'fixture/repository', from_current_directory=True)
    downloaded = tmp_path / '下載測試包'
    package.parent.rename(downloaded)
    block = (downloaded / script.name).read_text(encoding='utf-8-sig')
    local = tmp_path / 'local'
    record = tmp_path / 'launch.json'
    assert_launched(run_paste(block, local, record, downloaded), record, local)


def test_upgrade_reports_old_install_and_shortcuts_without_removing_them(tmp_path, release):
    package, digest = release
    local = tmp_path / 'Local'
    old = local / 'ProjectUnderstandingAgent'
    old.mkdir(parents=True)
    desktop = tmp_path / 'Desktop'
    desktop.mkdir()
    links = [desktop / f'Project Understanding Agent{suffix}.lnk' for suffix in ('', ' (2)')]
    for link in links:
        link.write_bytes(b'old shortcut')
    generate = runpy.run_path(str(COMMAND_GENERATOR))['powershell_block']
    block = generate(package.as_uri(), digest).replace(
        "[Environment]::GetFolderPath('DesktopDirectory')", "(Join-Path $PWD.Path 'Desktop')")
    record = tmp_path / 'launch.json'
    result = run_paste(block, local, record, tmp_path)
    assert_launched(result, record, local)
    assert old.is_dir() and f'刪除舊安裝資料夾：{old}' in result.stdout
    assert '請改用 RepoLore 捷徑' in result.stdout
    for link in links:
        assert f'刪除舊捷徑：{link}' in result.stdout
        assert link.read_bytes() == b'old shortcut'


def test_install_reopen_and_recover_from_failed_update(tmp_path, release):
    package, digest = release
    local = tmp_path / '測試 Local AppData'
    record = tmp_path / 'launch.json'
    settings = local / 'RepoLore/codex/existing.txt'
    settings.parent.mkdir(parents=True)
    settings.write_text('preserve', encoding='utf-8')
    with serve(package.parent) as server:
        url = f'{server}/{package.name}'
        root = assert_launched(install(local, record, url, digest), record, local)
        assert not list(local.rglob('*.zip'))
        installed = set(local.rglob('*'))
        exe = root / 'runtime/python.exe'
        assert 'ZoneId=3' in Path(f'{exe}:Zone.Identifier').read_text()
        # Use the native path namespace so the assertion can read the same long NTFS stream.
        license_path = Path('//?/' + (root / LICENSE_PATH).as_posix())
        assert license_path.read_text() == 'fixture license'
        assert 'ZoneId=3' in Path(f'{license_path}:Zone.Identifier').read_text()
        timestamp = exe.stat().st_mtime_ns
        for failed_url, message in ((url, 'SHA-256'), (f'{server}/missing.zip', '網路')):
            record.unlink(missing_ok=True)
            result = install(local, record, failed_url, 'f' * 64)
            assert result.returncode != 0
            diagnostic = result.stdout + result.stderr
            assert message in diagnostic
            assert 'FullyQualifiedErrorId' not in diagnostic
            assert not record.exists()
            assert set(local.rglob('*')) == installed
            assert exe.stat().st_mtime_ns == timestamp
        with ZipFile(package, 'a') as updated:
            updated.writestr('RepoLore/new-file.txt', 'updated')
        new_digest = hashlib.sha256(package.read_bytes()).hexdigest()
        new_root = assert_launched(install(local, record, url, new_digest), record, local)
        assert new_root != root
        assert (new_root / 'new-file.txt').read_text() == 'updated'
        assert not (root / 'new-file.txt').exists()

    # The local release mirror is now offline. Repeating the original paste still starts it.
    assert assert_launched(install(local, record, url, digest), record, local) == root
    assert exe.stat().st_mtime_ns == timestamp
    assert settings.read_text(encoding='utf-8') == 'preserve'


def test_simultaneous_install_publishes_one_complete_copy(tmp_path, release):
    package, digest = release
    local = tmp_path / 'Local'
    records = [tmp_path / f'launch-{index}.json' for index in range(2)]
    with serve(package.parent) as server, ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(install, local, record, f'{server}/{package.name}', digest)
                   for record in records]
        roots = [assert_launched(future.result(), record, local)
                 for future, record in zip(futures, records, strict=True)]
    assert roots[0] == roots[1]
    assert list(local.rglob('python.exe')) == [roots[0] / 'runtime/python.exe']
    assert not list(local.rglob('*.zip'))
