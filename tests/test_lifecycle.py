"""Observable lifetime of project operations, model turns and worker processes."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import queue
import shutil
import subprocess
import sys
import threading
import time
from urllib.request import urlopen

import pytest

from app.build_info import ROOT, source_fingerprint
from app.web_bridge import DockerProject
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.project import WebProject
from tests.test_explanation_batches import PreparationBackend
from tests.test_models import ModelBackend
from tests.test_web import prepare
from tests.test_workspace_cancel import BlockingWorker


def test_question_interrupts_preparation_and_resumes_only_missing_nodes(repository):
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    revision = commit()
    started, interrupted = threading.Event(), threading.Event()
    order = []

    class Background(PreparationBackend):
        def run(self, mode, question, tools, **options):
            if mode != 'prepare':
                return super().run(mode, question, tools, **options)
            targets = [n['type'] for n in json.loads(question)['nodes']]
            if 'Symbol' in targets and not started.is_set():
                order.append('preparing')
                started.set()
                assert interrupted.wait(15)
                order.append('interrupted')
                raise RuntimeError('Model interrupted')
            order.extend(targets)
            return super().run(mode, question, tools, **options)

        def close(self):
            if started.is_set():
                interrupted.set()

    class Foreground(ModelBackend):
        def run(self, mode, question, tools, **options):
            if mode == 'chat':
                order.append('chat')
            return super().run(mode, question, tools, **options)

    project = WebProject(repo, database, Foreground(), preparation_backend_factory=Background)
    request = {'action': 'prepare', 'commit': revision}
    cached = {**request, 'cached_only': True}
    with closing(Workspace(factory=lambda _: project)) as workspace, ThreadPoolExecutor() as pool:
        workspace.open_project(repo)
        nodes = workspace.execute({'action': 'index'})['project']['nodes']
        feature = next(n['id'] for n in nodes if n['type'] == 'Feature')
        symbol = next(n['id'] for n in nodes if n['type'] == 'Symbol')
        # One group can publish the feature while the selected method is blocked.
        turn = pool.submit(workspace.execute, {**request, 'priority_node': symbol})
        try:
            assert started.wait(5)
            deadline = time.monotonic() + 5
            while True:
                saved = {item['node']: item['answer'] for item in project.dispatch(cached)['answers']}
                if feature in saved:
                    break
                assert time.monotonic() < deadline, 'Completed group was not published'
                time.sleep(.05)
            assert not turn.done()
            question = pool.submit(workspace.execute, {'action': 'ask', 'question': 'What is ready?'})
            result = turn.result(timeout=5)
            assert result['interrupted'] and not result['errors']
            assert symbol in result['pending'] and feature not in result['pending']
            assert question.result(timeout=5)['status'] == 'complete'
        finally:
            interrupted.set()
        resumed = workspace.execute(request)
        assert not resumed['errors'] and not resumed['pending']
        assert sorted(order[:2]) == ['Feature', 'preparing']
        assert order[2:] == ['interrupted', 'chat', 'Symbol']

    with closing(WebProject(repo, database, ModelBackend())) as reopened:
        final = reopened.dispatch(cached)
        answers = {item['node']: item['answer'] for item in final['answers']}
        assert not final['pending'] and set(answers) == {n['id'] for n in nodes}
        assert answers[feature] == saved[feature]


@pytest.mark.parametrize('action', ['ask', 'prepare'])
def test_live_reads_are_pinned_and_do_not_change_running_work(repository, action):
    entered, release = threading.Event(), threading.Event()
    mode = 'chat' if action == 'ask' else 'prepare'

    class SlowBackend(PreparationBackend):
        def run(self, current, question, tools, **options):
            if current == mode:
                entered.set()
                assert release.wait(20)
            return super().run(current, question, tools, **options)

    backend = SlowBackend()
    project, revision = prepare(repository, backend)
    with closing(Workspace(factory=lambda _: project)) as workspace, ThreadPoolExecutor() as pool:
        workspace.open_project(repository[0])
        workspace.execute({'action': 'index'})
        repository[2]('service.py', "def batch_status():\n    return 'uncommitted'\n")
        request = {'action': action, 'commit': revision}
        if action == 'ask':
            request.update(question='Current status?', message_id='running')
        running = pool.submit(workspace.execute, request)
        try:
            assert entered.wait(5)
            source = pool.submit(workspace.execute, {
                'action': 'source', 'path': 'service.py', 'start': 2, 'end': 2, 'commit': revision,
            }).result(timeout=5)
            assert source['commit'] == revision and source['text'].strip() == "return 'ready'"
            for _ in range(2):
                snapshot = pool.submit(workspace.execute, {'action': 'conversation'}).result(timeout=5)
                assert snapshot['work'] == {'action': action, 'message_id': request.get('message_id'),
                                            'queued': False, 'alive': True}
                messages = snapshot['conversation']['messages']
                if action == 'ask':
                    assert [(m['id'], m['question'], m['status']) for m in messages] == [
                        ('running', request['question'], 'pending')]
                else:
                    assert messages == []
            assert not running.done()
            if action == 'ask':
                # A queue placeholder must not conceal a changed persisted message.
                stored = project.dispatch({'action': 'conversation'})['conversation']['messages']
                assert [(m['id'], m['status']) for m in stored] == [('running', 'pending')]
        finally:
            release.set()
        result = running.result(timeout=5)
        if action == 'ask':
            assert result['status'] == 'complete'
            messages = workspace.execute({'action': 'conversation'})['conversation']['messages']
            assert [(m['id'], m['status']) for m in messages] == [('running', 'complete')]
        else:
            assert result['answers'] and not result['errors']
        assert sum(call[0] == mode for call in backend.calls) == 1


@pytest.mark.parametrize('action', ['prepare', 'ask'])
@pytest.mark.parametrize('navigation', ['leave', 'select'])
def test_navigation_rejects_late_work_and_stale_preparation(repository, tmp_path, action, navigation):
    repo, _, write, commit, _ = repository
    write('service.py', 'value = 1\n')
    commit()
    other = tmp_path / 'other'
    shutil.copytree(repo, other)
    old, new = BlockingWorker('old'), BlockingWorker('new')
    new.read_conversation = lambda request: {'conversation': {'id': 'new', 'messages': []}}
    late = threading.Event()

    def dispatch(request):
        old.calls.append(request['action'])
        old.entered.set()
        assert late.wait(15)
        return {'project': {'commit': 'stale'}, 'answer': {'summary': 'old'}, 'pending': ['old-node']}

    def factory(path):
        return old if path == repo else new

    with closing(Workspace(lambda: str(other), factory)) as workspace, ThreadPoolExecutor() as pool:
        session = workspace.open_project(repo)['project']['session_id']
        old.dispatch = dispatch
        request = {'action': action, 'expected_session': session, 'commit': 'old'}
        if action == 'ask':
            request.update(question='Old question', message_id='old-message')
        running = pool.submit(workspace.execute, request)
        try:
            assert old.entered.wait(5)
            selected = pool.submit(workspace.execute, {'action': navigation}).result(timeout=5)['project']
            assert old.closed and not running.done()
            if navigation == 'leave':
                assert selected is None
            else:
                assert selected['path'] == str(other) and selected['commit'] == 'new'
                assert selected['session_id'] != session
                selected = selected.copy()
        finally:
            late.set()
        with pytest.raises(RuntimeError, match='取消'):
            running.result(timeout=5)
        with pytest.raises(RuntimeError, match='取消|切換'):
            workspace.execute({'action': 'prepare', 'commit': 'old', 'expected_session': session})
        # GET observes the selected project without refreshing it from the worker.
        with create_server(0, workspace) as server:
            server.timeout = 5
            serving = pool.submit(server.handle_request)
            with urlopen(f'http://127.0.0.1:{server.server_port}/api/project', timeout=5) as response:
                assert json.load(response)['project'] == selected
            serving.result(timeout=5)
        assert old.calls == ['project', action]
        assert new.calls == (['project'] if navigation == 'select' else [])
        if navigation == 'select':
            snapshot = workspace.execute({'action': 'conversation'})
            assert snapshot['conversation']['messages'] == []
            assert snapshot['work'] == {'action': None, 'message_id': None, 'queued': False, 'alive': True}


@pytest.mark.skipif(sys.platform != 'win32', reason='Windows native worker')
@pytest.mark.parametrize('navigation', ['leave', 'select'])
def test_navigation_reaps_native_worker_and_model(repository, tmp_path, monkeypatch, navigation):
    import _winapi
    from app.workspace.native import NativeProject

    repo, _, write, commit, _ = repository
    write('service.py', 'def service():\n    return 1\n')
    commit()
    other = tmp_path / 'other'
    shutil.copytree(repo, other)
    monkeypatch.setenv('PUA_DATA_DIR', str(tmp_path / 'data'))
    # The SDK starts the fake CLI as usual. It stays blocked even if stdin closes.
    cli = tmp_path / 'model.cmd'
    cli.write_text('@"%TEST_PYTHON%" "%~dp0model.py"\n', encoding='utf-8')
    monkeypatch.setenv('TEST_PYTHON', sys.executable)
    monkeypatch.setenv('PUA_DESKTOP_CODEX_BIN', str(cli))
    (tmp_path / 'model.py').write_text(
        'import os, time\n'
        'from pathlib import Path\n'
        'pid = Path(__file__).with_suffix(".pid")\n'
        'pending = pid.with_suffix(".tmp")\n'
        'pending.write_text(f"{os.getppid()} {os.getpid()}")\n'
        'pending.replace(pid)\n'
        'time.sleep(60)\n', encoding='utf-8')
    pid = cli.with_suffix('.pid')
    with ThreadPoolExecutor() as pool, closing(Workspace(lambda: str(other), NativeProject)) as workspace:
        workspace.open_project(repo)
        process = workspace.worker.process
        indexing = pool.submit(workspace.execute, {'action': 'index'})
        children = []
        try:
            deadline = time.monotonic() + 15
            while not pid.exists():
                assert not indexing.done(), indexing.result()
                assert time.monotonic() < deadline, 'Model did not start'
                time.sleep(.05)
            # Hold handles to the launcher and model across navigation, even if PIDs are reused.
            process_terminate = 0x0001
            for child_pid in pid.read_text().split():
                handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE | process_terminate, False, int(child_pid))
                children.append(handle)
                assert _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT
            assert process.poll() is None
            pool.submit(workspace.execute, {'action': navigation}).result(timeout=10)
            process.wait(timeout=5)
            for handle in children:
                assert _winapi.WaitForSingleObject(handle, 5000) == _winapi.WAIT_OBJECT_0
            with pytest.raises(RuntimeError, match='取消'):
                indexing.result(timeout=5)
        finally:
            for handle in reversed(children):
                try:
                    if _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT:
                        _winapi.TerminateProcess(handle, 1)
                finally:
                    _winapi.CloseHandle(handle)


@pytest.mark.parametrize('analysis', ['overview', 'explain'])
@pytest.mark.parametrize('fail', [False, True])
def test_chat_resumes_after_general_analysis_and_reopen(repository, analysis, fail):
    turns = []

    class ThreadBackend(ModelBackend):
        thread_id = None

        def run(self, mode, question, tools, **options):
            turns.append((mode, self.thread_id))
            if not self.thread_id:
                self.thread_id = f'{mode}-{len(turns)}'
                if self.on_thread:
                    self.on_thread(self.thread_id)
            if fail and mode == analysis and len(turns) > 1:
                raise RuntimeError('General analysis failed')
            return super().run(mode, question, tools, **options)

    project, revision = prepare(repository, ThreadBackend(), backend_factory=ThreadBackend)
    with closing(project):
        nodes = project.dispatch({'action': 'index'})['project']['nodes']
        turns.clear()
        project.dispatch({'action': 'ask', 'question': 'Remember the first request'})
        if analysis == 'overview':
            request = {'action': 'index', 'refresh_overview': True}
        else:
            node = next(n['id'] for n in nodes if n['type'] == 'Symbol')
            request = {'action': 'explain', 'node': node, 'commit': revision}
        if fail:
            with pytest.raises(RuntimeError, match='General analysis failed'):
                project.dispatch(request)
        else:
            project.dispatch(request)
        assert turns == [('chat', None), (analysis, None)]
        project.dispatch({'action': 'ask', 'question': 'Continue the first request'})
        assert turns[-1] == ('chat', 'chat-1')
    with closing(WebProject(repository[0], repository[1], ThreadBackend())) as reopened:
        reopened.dispatch({'action': 'ask', 'question': 'Continue after reopen'})
        assert turns[-1] == ('chat', 'chat-1')


def test_docker_reads_during_ask_recover_and_use_saved_volume_after_stop(tmp_path, monkeypatch):
    pending = queue.Queue()
    conversation = {'id': 'current', 'messages': []}
    fail_read = False

    class DockerPipe:
        """Keep the ask pending while answering reads on the same pipe."""
        def __init__(self, command, **options):
            self.lines = queue.Queue()
            self.stdout = iter(self.lines.get, None)
            self.stdin = self
            self.returncode = None

        def reply(self, request, **payload):
            self.lines.put(json.dumps({'id': request['id'], 'ok': True, **payload}) + '\n')

        def write(self, line):
            request = json.loads(line)
            action = request['action']
            if action == 'version':
                self.reply(request, version=source_fingerprint(ROOT))
            elif action == 'ask':
                pending.put((self, request))
            elif action == 'conversation':
                if fail_read:
                    self.reply(request, ok=False, error='讀取失敗，可重試')
                else:
                    self.reply(request, conversation=conversation)
            elif action == 'source':
                self.reply(request, commit=request['commit'], path=request['path'], text='return 42')
            else:
                pytest.fail(f'Unexpected action: {action}')

        def flush(self):
            pass

        def poll(self):
            return self.returncode

        def close(self):
            self.returncode = 0
            self.lines.put(None)

        kill = close

        def wait(self, timeout):
            assert self.returncode is not None
            return self.returncode

    def read_saved(command, **options):
        assert '--read-only' in command and command.count('--mount') == 1
        assert command[command.index('--mount') + 1] == 'type=volume,source=saved,target=/data,readonly'
        return subprocess.CompletedProcess(command, 0, stdout='{"ok":true,"conversation":{"id":"saved"}}')

    monkeypatch.setattr(subprocess, 'Popen', DockerPipe)
    monkeypatch.setattr(subprocess, 'run', read_saved)
    worker = DockerProject(tmp_path, volume='saved')
    read = {'action': 'conversation'}
    with closing(worker), ThreadPoolExecutor() as pool:
        question = pool.submit(worker.dispatch, {'action': 'ask', 'question': 'What changed?'})
        channel, ask = pending.get(timeout=5)
        try:
            source = pool.submit(worker.read_source, {
                'action': 'source', 'commit': 'fixed', 'path': 'service.py',
            }).result(timeout=5)
            assert (source['commit'], source['path'], source['text']) == ('fixed', 'service.py', 'return 42')
            first = pool.submit(worker.read_conversation, read).result(timeout=5)
            assert first['conversation'] == conversation
            conversation['messages'].append({'id': 'new', 'status': 'pending'})
            latest = pool.submit(worker.read_conversation, read).result(timeout=5)
            assert latest['conversation'] == conversation
            assert not question.done()
            fail_read = True
            with pytest.raises(RuntimeError, match='重試'):
                worker.read_conversation(read)
            fail_read = False
            assert worker.read_conversation(read)['conversation'] == conversation
            assert not question.done()
        finally:
            channel.reply(ask, status='complete')
        assert question.result(timeout=5)['status'] == 'complete'
        conversation['messages'][0]['status'] = 'complete'
        assert worker.read_conversation(read)['conversation'] == conversation
    assert worker.read_conversation(read)['conversation'] == {'id': 'saved'}
