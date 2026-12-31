"""Windows-specific regressions for the portable transport and local CLI discovery."""
import os
from pathlib import Path
import subprocess
import sys

import pytest

pytestmark = pytest.mark.skipif(sys.platform != 'win32', reason='Windows desktop distribution')


def test_desktop_login_context_keeps_personal_configuration(tmp_path, monkeypatch):
    import app.agent.cli_runtime as cli_runtime

    personal = tmp_path / 'personal'
    personal.mkdir()
    local = tmp_path / 'Local AppData'
    monkeypatch.setenv('CODEX_HOME', str(personal))
    monkeypatch.setenv('LOCALAPPDATA', str(local))
    codex = tmp_path / 'codex.exe'
    monkeypatch.setattr(cli_runtime, 'windows_codex', lambda: codex)
    calls = []

    def run(arguments, **kwargs):
        calls.append((arguments, os.environ['CODEX_HOME']))
        return type('Status', (), {'returncode': 0})()

    monkeypatch.setattr(cli_runtime.subprocess, 'run', run)
    cli_runtime.prepare_desktop_cli(interactive=False)
    instructions = personal / 'AGENTS.md'
    instructions.write_text('User preferences', encoding='utf-8')
    cli_runtime.prepare_desktop_cli(interactive=False)
    assert calls == [([str(codex), 'login', 'status'], str(home)) for home in
                     (personal, local / 'RepoLore/codex')]
    assert instructions.read_text(encoding='utf-8') == 'User preferences'


@pytest.mark.parametrize('dedicated', [False, True])
def test_first_login_continues_in_same_context(tmp_path, monkeypatch, capsys, dedicated):
    import app.agent.cli_runtime as cli_runtime

    local = tmp_path / 'local'
    personal = tmp_path / 'personal'
    personal.mkdir()
    if dedicated:
        (personal / 'AGENTS.override.md').write_text('Personal instructions', encoding='utf-8')
    monkeypatch.setenv('CODEX_HOME', str(personal))
    monkeypatch.setenv('LOCALAPPDATA', str(local))
    monkeypatch.setenv('REPOLORE_DESKTOP_CODEX_BIN', '')
    binary = tmp_path / 'codex.exe'
    monkeypatch.setattr(cli_runtime, 'windows_codex', lambda: binary)
    calls = []
    statuses = iter([1, 0, 0, 0])

    def run(arguments, **kwargs):
        calls.append((arguments[1:], os.environ['CODEX_HOME']))
        return subprocess.CompletedProcess(arguments, next(statuses))

    monkeypatch.setattr(cli_runtime.subprocess, 'run', run)
    cli_runtime.prepare_desktop_cli(interactive=True)
    cli_runtime.prepare_desktop_cli(interactive=True)
    expected = str(local / 'RepoLore/codex') if dedicated else str(personal)
    assert calls == [(args, expected) for args in (['login', 'status'], ['login'],
                                                   ['login', 'status'], ['login', 'status'])]
    output = capsys.readouterr().out
    assert output.count('完成授權') == 1
    assert ('專用環境' in output) == dedicated


def test_login_timeout_explains_next_action(tmp_path, monkeypatch):
    import app.agent.cli_runtime as cli_runtime

    monkeypatch.setenv('CODEX_HOME', str(tmp_path))
    monkeypatch.setenv('REPOLORE_DESKTOP_CODEX_BIN', '')
    monkeypatch.setattr(cli_runtime, 'windows_codex', lambda: tmp_path / 'codex.exe')
    def timed_out(command, **kwargs):
        raise subprocess.TimeoutExpired(command, 20)
    monkeypatch.setattr(cli_runtime.subprocess, 'run', timed_out)
    with pytest.raises(RuntimeError, match='逾時.*重新開啟'):
        cli_runtime.prepare_desktop_cli(interactive=True)


@pytest.mark.parametrize('outcome', [1, 'interrupt', 'unconfirmed'])
def test_unsuccessful_login_can_resume(tmp_path, monkeypatch, outcome):
    import app.agent.cli_runtime as cli_runtime

    monkeypatch.setenv('CODEX_HOME', str(tmp_path))
    monkeypatch.setenv('REPOLORE_DESKTOP_CODEX_BIN', '')
    monkeypatch.setattr(cli_runtime, 'windows_codex', lambda: tmp_path / 'codex.exe')
    def run(arguments, **kwargs):
        if arguments[1:] == ['login'] and outcome == 'interrupt':
            raise KeyboardInterrupt()
        code = 0 if arguments[1:] == ['login'] and outcome == 'unconfirmed' else 1
        return subprocess.CompletedProcess(arguments, code)
    monkeypatch.setattr(cli_runtime.subprocess, 'run', run)
    with pytest.raises(RuntimeError, match='重新開啟 RepoLore'):
        cli_runtime.prepare_desktop_cli(interactive=True)


def test_headless_login_failure_never_opens_login(tmp_path, monkeypatch):
    import app.agent.cli_runtime as cli_runtime

    monkeypatch.setenv('CODEX_HOME', str(tmp_path))
    monkeypatch.setenv('REPOLORE_DESKTOP_CODEX_BIN', '')
    binary = tmp_path / 'codex.exe'
    monkeypatch.setattr(cli_runtime, 'windows_codex', lambda: binary)
    calls = []
    def run(command, **kwargs):
        calls.append(command)
        return subprocess.CompletedProcess(command, 1)
    monkeypatch.setattr(cli_runtime.subprocess, 'run', run)
    with pytest.raises(RuntimeError, match='尚未登入'):
        cli_runtime.prepare_desktop_cli(interactive=False)
    assert calls == [[str(binary), 'login', 'status']]


def test_windows_cli_resolves_npm_and_native_distributions(tmp_path, monkeypatch):
    from app.agent.cli_runtime import windows_codex

    monkeypatch.setenv('PATH', str(tmp_path))
    (tmp_path / 'codex.cmd').touch()
    npm = (tmp_path / 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64'
           / 'vendor/x86_64-pc-windows-msvc/bin/codex.exe')
    npm.parent.mkdir(parents=True)
    npm.touch()
    assert windows_codex() == npm
    binary = tmp_path / 'codex.exe'
    binary.touch()
    assert windows_codex() == binary


@pytest.mark.parametrize('outcome', ['opens', 'unavailable', 'raises'])
def test_browser_handoff_always_shows_address(monkeypatch, capsys, outcome):
    from app import desktop

    url = 'http://127.0.0.1:40517'
    calls = []
    def open_browser(address):
        calls.append(address)
        if outcome == 'raises':
            raise desktop.webbrowser.Error('Missing browser')
        return outcome == 'opens'
    monkeypatch.setattr(desktop.webbrowser, 'open', open_browser)
    desktop._open_workspace(url)
    lines = capsys.readouterr().out.splitlines()
    assert calls == [url] and url in lines
    assert ('請將下列網址貼到瀏覽器，即可開啟 RepoLore。' in lines) == (outcome != 'opens')
    assert any('Ctrl+C' in line for line in lines)


@pytest.mark.parametrize(('arguments', 'own_console', 'pause'), [
    ([], True, True), ([], False, False), (['--no-browser'], True, False),
    (['--install-shortcut'], True, False),
])
def test_only_interactive_shortcut_retains_error(arguments, own_console, pause, monkeypatch, capsys):
    from app import desktop

    monkeypatch.setattr(sys, 'argv', ['desktop', *arguments])
    monkeypatch.setattr(desktop, '_standalone_console', lambda: own_console)
    prompts = []
    monkeypatch.setattr('builtins.input', prompts.append)
    def missing_cli():
        raise RuntimeError('找不到 Codex CLI。')
    monkeypatch.setattr(desktop, 'main', missing_cli)
    assert desktop.run() == 1
    assert 'Codex CLI' in capsys.readouterr().err
    assert bool(prompts) == pause


def test_shortcut_preserves_collisions_and_updates_portable_path(tmp_path):
    import pythoncom
    from win32com.shell import shell
    from app.workspace.shortcut import ARGUMENTS, TITLE, install_shortcut

    def new_link():
        # Read and write links independently of the ctypes implementation under test.
        return pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                          shell.IID_IShellLink)

    desktop = tmp_path / '重新導向 桌面'
    desktop.mkdir()
    previous = tmp_path / '上一版 App'
    current = tmp_path / '目前 發行版'
    for install in (previous, current):
        (install / 'runtime').mkdir(parents=True)
        (install / 'runtime/python.exe').touch()
    assert TITLE == 'RepoLore'
    foreign = desktop / (TITLE + '.lnk')
    link = new_link()
    link.SetDescription('捷徑屬於使用者')
    link.SetPath(str(Path(sys.executable).resolve()))
    link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(foreign), 1)
    foreign_bytes = foreign.read_bytes()
    path = install_shortcut(previous, desktop)
    assert path.name == 'RepoLore (2).lnk'
    assert path != foreign and path.is_file()
    timestamp = path.stat().st_mtime_ns
    assert install_shortcut(previous, desktop) == path
    assert path.stat().st_mtime_ns == timestamp
    assert install_shortcut(current, desktop) == path
    updated = new_link()
    updated.QueryInterface(pythoncom.IID_IPersistFile).Load(str(path))
    assert Path(updated.GetPath(4)[0]) == current / 'runtime/python.exe'
    assert updated.GetArguments() == ARGUMENTS
    assert Path(updated.GetWorkingDirectory()) == current
    assert foreign.read_bytes() == foreign_bytes
    assert set(desktop.iterdir()) == {foreign, path}
    foreign.unlink()
    assert install_shortcut(previous, desktop) == path
    assert set(desktop.iterdir()) == {path}


def test_shortcut_target_loses_web_mark_on_create_and_reuse(tmp_path):
    from app.workspace.shortcut import install_shortcut

    desktop = tmp_path / '桌面'
    desktop.mkdir()
    install = tmp_path / '發行版'
    (install / 'runtime').mkdir(parents=True)
    target = install / 'runtime/python.exe'
    library = install / 'runtime/python313.dll'
    for file in (target, library):
        file.write_bytes(b'content')
    # Reuse covers a shortcut that an earlier version left blocked by Smart App Control.
    for _ in ('create', 'reuse'):
        for file in (target, library):
            Path(f'{file}:Zone.Identifier').write_text('[ZoneTransfer]\nZoneId=3\n')
        link = install_shortcut(install, desktop)
        assert not Path(f'{target}:Zone.Identifier').exists()
        assert not Path(f'{link}:Zone.Identifier').exists()
        assert 'ZoneId=3' in Path(f'{library}:Zone.Identifier').read_text()
        assert target.read_bytes() == b'content'
    assert set(desktop.iterdir()) == {link}


def test_shortcut_needs_no_unsigned_module(tmp_path):
    (tmp_path / 'runtime').mkdir()
    (tmp_path / 'runtime/python.exe').touch()
    desktop = tmp_path / 'desktop'
    desktop.mkdir()
    code = ("import sys; from pathlib import Path; from app.workspace import shortcut; "
            "assert shortcut._desktop().is_dir(); "
            "shortcut.install_shortcut(Path(sys.argv[1]), Path(sys.argv[2])); "
            "assert not {'pythoncom', 'pywintypes', 'win32com'} & set(sys.modules)")
    subprocess.run([sys.executable, '-c', code, str(tmp_path), str(desktop)], check=True, timeout=30)
    assert [path.name for path in desktop.iterdir()] == ['RepoLore.lnk']


def test_shortcut_install_precedes_login_and_headless_skips_it(tmp_path, monkeypatch):
    from app import desktop
    from app.workspace import shortcut

    # Simulate only entry-point locations. This test never writes to the real desktop.
    monkeypatch.setattr(desktop, '__file__', str(tmp_path / 'app/desktop.py'))
    monkeypatch.setattr(sys, 'executable', str(tmp_path / 'runtime/python.exe'))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv('PATH', os.environ['PATH'])
    installs = []
    monkeypatch.setattr(shortcut, 'install_shortcut', lambda location: installs.append(location) or 'test.lnk')
    def stop_at_login(interactive):
        raise RuntimeError('test login check')
    monkeypatch.setattr(desktop, 'prepare_desktop_cli', stop_at_login)
    monkeypatch.setattr(sys, 'argv', ['desktop', '--install-shortcut'])
    desktop.main()
    assert installs == [tmp_path]
    monkeypatch.setattr(sys, 'argv', ['desktop', '--no-browser'])
    with pytest.raises(RuntimeError, match='test login'):
        desktop.main()
    assert installs == [tmp_path]
    def denied(location):
        raise PermissionError('unwritable desktop')
    monkeypatch.setattr(shortcut, 'install_shortcut', denied)
    monkeypatch.setattr(sys, 'argv', ['desktop'])
    with pytest.raises(RuntimeError, match='test login'):
        desktop.main()


def test_native_worker_reads_commit_and_releases_project_lease(repository, monkeypatch):
    from app.indexer import index_repository
    from app.workspace.native import NativeProject

    repo, fixture_db, write, commit, _ = repository
    monkeypatch.setenv('REPOLORE_DATA_DIR', str(Path(fixture_db).parent / 'user data'))
    write('service.py', 'def cost():\n    return 100\n')
    revision = commit()
    write('service.py', 'def uncommitted(): pass\n')
    project = NativeProject(repo)
    try:
        assert project.dispatch({'action': 'project'})['project']['head'] == revision
        with pytest.raises(RuntimeError, match='另一個'):
            NativeProject(repo)
        index_repository(repo, project.database, revision)
        excerpt = project.read_source({'commit': revision, 'path': 'service.py', 'start': 2, 'end': 2})
        assert excerpt['text'].strip() == 'return 100'
        conversation = project.read_conversation({})['conversation']['id']
    finally:
        project.close()
    reopened = NativeProject(repo)
    try:
        assert reopened.dispatch({'action': 'project'})['project']['commit'] == revision
        assert reopened.read_conversation({})['conversation']['id'] == conversation
    finally:
        reopened.close()
