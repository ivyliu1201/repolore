"""Opt-in release acceptance using a real Codex login and a synthetic Git project.

Run with host Python: python tests/live/windows_release.py ZIP --codex PATH_TO_CODEX_EXE.
Only the launcher receives the restricted PATH. Model requests consume account usage.
"""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import zipfile


@contextmanager
def launch(executable, repository, environment):
    process = subprocess.Popen(
        [executable, '-B', '-X', 'utf8', '-m', 'app.desktop',
         '--no-browser', '--port', '0', '--project', repository],
        cwd=repository.parent, env=environment, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
    )
    lines = queue.Queue()

    def read_output():
        for line in process.stdout:
            lines.put(line.strip())
        lines.put(None)

    threading.Thread(target=read_output, daemon=True).start()
    deadline = time.monotonic() + 60
    try:
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=1)
            except queue.Empty:
                continue
            if line is None:
                raise RuntimeError(f'Launcher exited before serving HTTP (exit {process.wait()})')
            if line.startswith('http://127.0.0.1:'):
                yield line
                return
            print(line, flush=True)
        raise TimeoutError('Launcher did not report a loopback URL')
    finally:
        # The console launcher waits for a child. Stop this test-owned tree only.
        if process.poll() is None:
            subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'],
                           stdout=subprocess.DEVNULL, check=False)
        process.wait(timeout=15)
        process.stdout.close()


def api(base, path, body=None):
    request = Request(base + path, data=None if body is None else json.dumps(body).encode(),
                      headers={'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})
    try:
        with urlopen(request, timeout=330) as response:
            return json.load(response)
    except HTTPError as error:
        detail = json.load(error).get('error', '')
        raise RuntimeError(f'{path} returned {error.code}: {detail}') from None


def verify(archive, codex):
    if os.name != 'nt' or not codex.is_file() or codex.name.lower() != 'codex.exe':
        raise ValueError('Run on Windows with the installed native codex.exe')
    system = Path(os.environ['SystemRoot'])
    with tempfile.TemporaryDirectory(prefix='repolore-release-') as temporary:
        root = Path(temporary)
        if archive.is_dir():
            # Exercise the exact files extracted by Explorer, including origin metadata.
            executable = archive / 'runtime/python.exe'
        else:
            install = root / '解壓縮 package'
            with zipfile.ZipFile(archive) as package:
                package.extractall(install)
            executable = install / 'RepoLore/runtime/python.exe'
        git_exe = shutil.which('git')
        repo = root / '測試 repository'
        repo.mkdir()
        git_env = {**os.environ, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
                   'GIT_AUTHOR_NAME': 'Fixture', 'GIT_COMMITTER_NAME': 'Fixture',
                   'GIT_AUTHOR_EMAIL': 'fixture@example.invalid', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid'}

        def git(*args):
            return subprocess.check_output([git_exe, '-c', 'core.hooksPath=' + os.devnull, *args],
                                           cwd=repo, env=git_env, encoding='utf-8').strip()

        git('init', '-q')
        (repo / 'README.md').write_text('# Order status\nservice.order_status returns the order state.\n', encoding='utf-8')
        source = repo / 'service.py'
        source.write_text('def order_status():\n    return "ready_for_collection"\n', encoding='utf-8')
        git('add', '.')
        git('commit', '-qm', 'Synthetic release fixture')
        revision = git('rev-parse', 'HEAD')
        dirty = 'def order_status():\n    return "UNCOMMITTED_SENTINEL"\n'
        source.write_text(dirty, encoding='utf-8')
        environment = {**os.environ, 'PATH': os.pathsep.join(map(str, (codex.parent, system / 'System32', system))),
                       'REPOLORE_DATA_DIR': str(root / 'user data')}
        for name in ('PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV'):
            environment.pop(name, None)
        with launch(executable, repo, environment) as base:
            with urlopen(base, timeout=10) as response:
                assert b'app.js' in response.read()
            state = api(base, '/api/project')['project']
            assert state['head'] == revision
            print('PASS launcher, web interface and project selection', flush=True)
            models = api(base, '/api/models')['models']
            assert models
            api(base, '/api/consent', {'accepted': True})
            project = api(base, '/api/map', {})['project']
            assert project['commit'] == revision and project['overview']['evidence']
            print('PASS model catalog and indexed overview', flush=True)
            result = api(base, '/api/ask', {'question': 'order_status 回傳哪個字串？請引用實作的行號。'})
            answer = result['answer']
            assert answer['commit'] == revision and 'ready_for_collection' in json.dumps(answer)
            assert 'UNCOMMITTED_SENTINEL' not in json.dumps(answer)
            assert any(item['path'] == 'service.py' for item in answer['evidence'])
            query = urlencode({'commit': revision, 'path': 'service.py', 'start': 1, 'end': 2})
            excerpt = api(base, '/api/source?' + query)
            assert 'ready_for_collection' in json.dumps(excerpt)
            api(base, '/api/leave', {})
        with launch(executable, repo, environment) as base:
            project = api(base, '/api/project')['project']
            history = api(base, '/api/conversation')['conversation']['messages']
            assert project['commit'] == revision and not project['needs_index']
            assert any(message.get('answer') == answer for message in history)
            api(base, '/api/leave', {})
        assert git('rev-parse', 'HEAD') == revision and git('status', '--porcelain').strip() == 'M service.py'
        assert source.read_text(encoding='utf-8') == dirty
        print('PASS cited answer, dirty-file isolation, restart, persisted index and history', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('zip', type=Path)
    parser.add_argument('--codex', required=True, type=Path)
    arguments = parser.parse_args()
    verify(arguments.zip.resolve(), arguments.codex.resolve())
