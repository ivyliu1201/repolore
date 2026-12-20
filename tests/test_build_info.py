"""The Docker worker must match the host before opening a project."""
import io
import json
import queue
import subprocess
import sys

import pytest

from app.build_info import ROOT, source_fingerprint
from app.web_bridge import DockerProject


def test_source_fingerprint_includes_paths_and_bytes_but_not_python_cache(tmp_path):
    files = ['app/sub/module.py', 'app/prompts/tasks/說明.md', 'app/config/agent.toml']
    left, right = tmp_path / 'left', tmp_path / 'right'
    for root, order in [(left, files), (right, reversed(files))]:
        for name in order:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'abc')
    expected = source_fingerprint(left)
    assert source_fingerprint(right) == expected
    for name in files:
        path = right / name
        path.write_bytes(b'abd')
        assert source_fingerprint(right) != expected
        path.write_bytes(b'abc')
        renamed = path.rename(path.with_name('other'))
        assert source_fingerprint(right) != expected
        renamed.unlink()
        assert source_fingerprint(right) != expected
        path.write_bytes(b'abc')
    extra = right / 'app' / 'extra'
    extra.touch()
    assert source_fingerprint(right) != expected
    extra.rename(extra.with_suffix('.pyc'))
    cache = right / 'app' / 'sub' / '__pycache__'
    cache.mkdir()
    (cache / 'ignored').write_bytes(b'ignored')
    (right / 'outside').touch()
    assert source_fingerprint(right) == expected


class FakeProcess(io.StringIO):
    def __init__(self, *responses, exit_code=None):
        super().__init__()
        self.stdin = self
        self.lines = queue.Queue()
        self.stdout = iter(self.lines.get, None)
        self.responses = iter(responses)
        self.exit_code = exit_code

    def write(self, line):
        request = json.loads(line)
        request_id = request.pop('id')
        # Record the application payload separately from the transport ID.
        super().write(json.dumps(request) + '\n')
        response = next(self.responses, None)
        self.lines.put(json.dumps({'id': request_id, **response}) if response else None)
        return len(line)

    def close(self):
        self.lines.put(None)
        super().close()

    def poll(self):
        return self.exit_code

    def wait(self, timeout):
        assert self.stdin.closed
        self.exit_code = 0
        return self.exit_code


def test_docker_checks_version_before_project(tmp_path, monkeypatch):
    result = {'ok': True, 'project': {'commit': None}}
    process = FakeProcess({'ok': True, 'version': source_fingerprint(ROOT)}, result)
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: process)
    worker = DockerProject(tmp_path)
    try:
        assert worker.dispatch({'action': 'project'}) == result
        assert [json.loads(line) for line in process.stdin.getvalue().splitlines()] == [
            {'action': 'version'}, {'action': 'project'}]
    finally:
        worker.close()


@pytest.mark.parametrize('responses', [
    [{'ok': True, 'version': 'outdated'}], [{'ok': False, 'error': '不支援的操作'}], [],
], ids=['mismatch', 'unsupported', 'eof'])
def test_docker_closes_incompatible_worker(tmp_path, monkeypatch, responses):
    process = FakeProcess(*responses)
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: process)
    with pytest.raises(RuntimeError) as exc:
        DockerProject(tmp_path)
    assert str(exc.value) == 'Docker 映像與目前程式不一致，請在專案根目錄執行 docker build -t repolore:local . 後重新選擇專案'
    assert process.stdin.closed and process.poll() == 0


def test_docker_closes_worker_on_version_timeout(tmp_path, monkeypatch):
    process = FakeProcess()
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: process)

    def timeout(self, request, timeout):
        assert request == {'action': 'version'} and timeout > 0
        raise queue.Empty

    monkeypatch.setattr(DockerProject, 'request', timeout)
    with pytest.raises(RuntimeError, match='Docker 映像與目前程式不一致'):
        DockerProject(tmp_path)
    assert process.stdin.closed and process.poll() == 0


def test_docker_start_failure_is_not_a_version_error(tmp_path, monkeypatch):
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: FakeProcess(exit_code=125))
    with pytest.raises(RuntimeError) as exc:
        DockerProject(tmp_path)
    assert str(exc.value) == DockerProject.start_error


def test_worker_version_does_not_open_repository_or_database(tmp_path):
    database = tmp_path / 'project.sqlite3'
    result = subprocess.run(
        [sys.executable, '-X', 'utf8', '-m', 'app.web_worker', str(tmp_path / 'missing'),
         '--database', str(database)], input='{"action":"version"}\n', capture_output=True,
        encoding='utf-8', check=True, timeout=30)
    assert json.loads(result.stdout) == {'ok': True, 'version': source_fingerprint(ROOT)}
    assert not database.exists()


def test_worker_that_cannot_open_project_exits_after_version(tmp_path):
    result = subprocess.run(
        [sys.executable, '-X', 'utf8', '-m', 'app.web_worker', str(tmp_path / 'missing'),
         '--database', str(tmp_path / 'project.sqlite3')],
        input='{"action":"version"}\n{"action":"project"}\n', capture_output=True, encoding='utf-8', timeout=30)
    assert result.returncode != 0
    assert [json.loads(line) for line in result.stdout.splitlines()] == [{'ok': True, 'version': source_fingerprint(ROOT)}]


def test_docker_reader_uses_saved_volume_only_after_worker_stops(tmp_path, monkeypatch):
    process = FakeProcess({'ok': True, 'version': source_fingerprint(ROOT)},
                          {'ok': True, 'text': 'live'}, {'ok': True, 'conversation': {'id': 'live'}})
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: process)
    worker = DockerProject(tmp_path, volume='saved-project')
    try:
        assert worker.read_source({'action': 'source'})['text'] == 'live'
        assert worker.read_conversation({'action': 'conversation'})['conversation']['id'] == 'live'
    finally:
        worker.close()

    def read_saved(command, **kwargs):
        assert command[:6] == ['docker', 'run', '--rm', '--network', 'none', '--read-only']
        assert command.count('--mount') == 1
        assert command[command.index('--mount') + 1] == 'type=volume,source=saved-project,target=/data,readonly'
        assert command[-1] == '--conversation'
        return subprocess.CompletedProcess(command, 0, stdout='{"ok":true,"conversation":{"id":"saved"}}')

    monkeypatch.setattr(subprocess, 'run', read_saved)
    assert worker.read_conversation({'action': 'conversation'})['conversation']['id'] == 'saved'
