"""Navigation must stop active work and reject late or wrong-session results."""
import json
import shutil
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from app.workspace.coordinator import Workspace
from app.workspace.http import create_server


class BlockingWorker:
    def __init__(self, marker):
        self.marker = marker
        self.entered = threading.Event()
        self.release = threading.Event()
        self.closed = False
        self.calls = []

    def dispatch(self, request):
        self.calls.append(request['action'])
        if request['action'] == 'index':
            self.entered.set()
            assert self.release.wait(10), 'Test did not release the worker'
            return {'project': {'commit': 'late-old-result', 'nodes': []}}
        return {'project': {'commit': self.marker, 'nodes': []}}

    def is_alive(self):
        return not self.closed

    def close(self):
        self.closed = True
        self.release.set()


def workspace_fixture(repository):
    repository[2]('service.py', 'value = 1\n')
    repository[3]()
    workers = []
    def factory(path):
        worker = BlockingWorker('version-' + str(len(workers)))
        workers.append(worker)
        return worker
    workspace = Workspace(lambda: str(repository[0]), factory)
    workspace.execute({'action': 'select'})
    return workspace, workers


def start_index(workspace, worker):
    outcome = []
    def run():
        try:
            outcome.append(workspace.execute({'action': 'index'}))
        except RuntimeError as error:
            outcome.append(str(error))
    thread = threading.Thread(target=run)
    thread.start()
    assert worker.entered.wait(2)
    return thread, outcome


def test_leave_stops_active_worker_without_waiting_for_the_model(repository):
    workspace, workers = workspace_fixture(repository)
    thread, outcome = start_index(workspace, workers[0])
    try:
        assert workspace.execute({'action': 'leave'}) == {'project': None}
        thread.join(2)
        assert not thread.is_alive()
        assert workers[0].closed
        assert workspace.current is None and workspace.worker is None
        assert outcome and isinstance(outcome[0], str) and '取消' in outcome[0]
    finally:
        workers[0].release.set()
        thread.join(2)
        workspace.close()


@pytest.mark.parametrize('selection', ['same', 'other', 'cancel', 'invalid'])
def test_switch_during_index_preserves_selection_and_discards_late_response(repository, tmp_path, selection):
    workspace, workers = workspace_fixture(repository)
    before = workspace.current.copy()
    thread, outcome = start_index(workspace, workers[0])
    other = tmp_path / 'other'
    if selection == 'other':
        shutil.copytree(repository[0], other)
    workspace.picker = lambda: str(other) if selection == 'other' else str(repository[0]) if selection == 'same' else None if selection == 'cancel' else str(tmp_path)
    try:
        if selection == 'invalid':
            with pytest.raises((RuntimeError, ValueError)):
                workspace.execute({'action': 'select'})
        else:
            response = workspace.execute({'action': 'select'})
            assert response.get('cancelled', False) == (selection == 'cancel')
        thread.join(2)
        assert not thread.is_alive() and workers[0].closed
        assert workspace.worker is workers[1]
        assert workspace.current['path'] == (str(other) if selection == 'other' else before['path'])
        assert workspace.current['commit'] == 'version-1'
        assert workspace.current['session_id'] != before['session_id']
        assert '取消' in outcome[0]
        # Old tabs cannot dispatch another batch or close the newly selected worker.
        for action in ['index', 'leave']:
            with pytest.raises(RuntimeError, match='取消|切換'):
                workspace.execute({'action': action, 'expected_session': before['session_id']})
        assert not workers[1].closed and workers[1].calls == ['project']
    finally:
        workers[0].release.set()
        thread.join(2)
        workspace.close()


def test_only_one_navigation_can_run_while_the_native_picker_is_open(repository):
    workspace, workers = workspace_fixture(repository)
    entered, release = threading.Event(), threading.Event()
    def picker():
        entered.set()
        assert release.wait(5)
        return None
    workspace.picker = picker
    thread = threading.Thread(target=lambda: workspace.execute({'action': 'select'}))
    thread.start()
    assert entered.wait(2)
    try:
        for action in ['select', 'leave', 'index']:
            with pytest.raises(RuntimeError, match='切換|尚未完成'):
                workspace.execute({'action': action})
    finally:
        release.set()
        thread.join(2)
        workspace.close()


def test_stop_failure_keeps_original_worker_and_allows_retry(repository):
    workspace, workers = workspace_fixture(repository)
    before = workspace.current.copy()
    close = workers[0].close
    def fail():
        raise RuntimeError('Docker unavailable')
    workers[0].close = fail
    try:
        with pytest.raises(RuntimeError, match='Docker unavailable'):
            workspace.execute({'action': 'leave', 'expected_session': before['session_id']})
        assert workspace.worker is workers[0] and len(workers) == 1
        assert workspace.current['path'] == before['path']
        assert workspace.current['session_id'] != before['session_id']
        workers[0].close = close
        assert workspace.execute({'action': 'leave', 'expected_session': workspace.current['session_id']}) == {'project': None}
    finally:
        workers[0].close = close
        workspace.close()


def test_http_leave_cancels_parallel_index_and_never_returns_old_project(repository):
    workspace, workers = workspace_fixture(repository)
    server = create_server(0, workspace)
    serving = threading.Thread(target=server.serve_forever, daemon=True)
    serving.start()
    base = f'http://127.0.0.1:{server.server_port}'
    def post(path):
        request = Request(base + path, data=b'{}', headers={'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})
        try:
            with urlopen(request, timeout=5) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)
    outcome = []
    request_thread = threading.Thread(target=lambda: outcome.append(post('/api/index')))
    request_thread.start()
    assert workers[0].entered.wait(2)
    try:
        assert post('/api/leave') == (200, {'project': None})
        request_thread.join(2)
        assert outcome[0][0] == 409 and outcome[0][1]['cancelled']
        assert 'project' not in outcome[0][1]
        with urlopen(base + '/api/project') as response:
            assert json.load(response)['project'] is None
    finally:
        workers[0].release.set()
        request_thread.join(2)
        server.shutdown()
        server.server_close()
        workspace.close()


@pytest.mark.parametrize('active', ['explain', 'index', 'map'])
def test_question_waits_for_current_analysis(repository, active):
    import time
    workspace, workers = workspace_fixture(repository)
    worker = workers[0]
    entered, release, question_entered, question_release = [threading.Event() for _ in range(4)]
    order = []
    def dispatch(request):
        action = request['action']
        order.append(action)
        if action == active and not entered.is_set():
            entered.set()
            assert release.wait(5)
        elif action == 'ask':
            question_entered.set()
            assert question_release.wait(5)
        return {'answer': action}
    worker.dispatch = dispatch
    worker.read_source = lambda request: {'text': 'fixed commit source'}
    worker.read_conversation = lambda request: {'conversation': {'id': 'current', 'messages': []}}
    outcomes = []
    def execute(action):
        outcomes.append(workspace.execute({'action': action, 'question': 'Explain current source'}))
    first = threading.Thread(target=execute, args=(active,)); first.start()
    assert entered.wait(2)
    question = threading.Thread(target=execute, args=('ask',)); question.start()
    deadline = time.monotonic() + 2
    while not workspace.waiting_question and time.monotonic() < deadline:
        time.sleep(.001)
    assert workspace.waiting_question
    queued = workspace.execute({'action': 'conversation'})
    assert queued['work']['queued'] is True
    message = queued['conversation']['messages'][0]
    assert message['question'] == 'Explain current source'
    assert workspace.execute({'action': 'ask', 'message_id': message['id'], 'question': message['question']})['status'] == 'pending'
    assert workspace.execute({'action': 'source'})['text'] == 'fixed commit source'
    with pytest.raises(RuntimeError, match='已有問題'):
        workspace.execute({'action': 'ask', 'question': 'Another question'})
    assert not question_entered.is_set()
    assert queued['work']['action'] == active
    with pytest.raises(RuntimeError, match='目前操作尚未完成'):
        workspace.execute({'action': 'explanations', 'commit': 'current'})
    release.set()
    assert question_entered.wait(2)
    assert order == [active, 'ask']
    assert not workspace.execute({'action': 'conversation'})['work']['queued']
    with pytest.raises(RuntimeError, match='目前操作尚未完成'):
        workspace.execute({'action': active})
    question_release.set()
    for thread in (first, question):
        thread.join(3)
        assert not thread.is_alive()
    assert order == [active, 'ask']
    assert len(outcomes) == 2
    workspace.close()


def test_question_timeout_releases_queue_for_retry(repository, monkeypatch):
    from app.workspace import coordinator

    workspace, workers = workspace_fixture(repository)
    worker = workers[0]
    thread, outcome = start_index(workspace, worker)
    try:
        with monkeypatch.context() as patch:
            clock = iter([0, 241])
            patch.setattr(coordinator, 'monotonic', lambda: next(clock))
            with pytest.raises(RuntimeError, match='等待目前模型回合逾時'):
                workspace.execute({'action': 'ask', 'question': 'Wait for index'})
        assert not workspace.waiting_question and workspace.question is None
        worker.release.set()
        thread.join(3)
        assert not thread.is_alive() and outcome
        workspace.execute({'action': 'ask', 'question': 'Wait for index'})
        assert worker.calls == ['project', 'index', 'ask']
    finally:
        workspace.close()
        thread.join(3)
