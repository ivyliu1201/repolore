from contextlib import closing
from pathlib import Path
import sqlite3
import threading

import pytest

from app.storage import Storage
from app.workspace.project import WebProject
from tests.test_models import ModelBackend
from tests.test_web import prepare


@pytest.mark.parametrize('action', ['explain', 'overview'])
@pytest.mark.parametrize('fail', [False, True])
def test_reusable_analysis_does_not_inherit_or_replace_chat(repository, action, fail):
    class ThreadBackend(ModelBackend):
        def __init__(self):
            super().__init__()
            self.thread_id = None
            self.incoming = []
            self.fail_analysis = False

        def run(self, mode, question, tools, model=None):
            self.incoming.append((mode, self.thread_id))
            if not self.thread_id:
                self.thread_id = 'thread-' + str(len(self.incoming))
            if self.on_thread:
                self.on_thread(self.thread_id)
            if self.fail_analysis and mode != 'chat':
                raise RuntimeError('analysis failed')
            return super().run(mode, question, tools, model)

    def general_backend():
        general = ThreadBackend()
        general.incoming = backend.incoming
        general.fail_analysis = backend.fail_analysis
        return general

    backend = ThreadBackend()
    project, sha = prepare(repository, backend, backend_factory=general_backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        project.dispatch({'action': 'ask', 'question': '刪除審核功能'})
        chat_thread = backend.thread_id
        original_log = project.session._temporary.name
        with Storage(repository[1]) as store:
            saved = store.current_conversation(str(repository[0].resolve()))
        node = next(n for n in project.project()['nodes'] if n['type'] == 'Symbol')
        request = {'action': 'map', 'rebuild': True} if action == 'overview' else {
            'action': 'explain', 'commit': sha, 'node': node['id'], 'refresh': True}
        backend.fail_analysis = fail
        if fail:
            with pytest.raises(RuntimeError, match='analysis failed'):
                project.dispatch(request)
        else:
            project.dispatch(request)
        assert backend.incoming[-1][1] is None
        assert backend.thread_id == chat_thread
        assert project.session._temporary.name == original_log
        with Storage(repository[1]) as store:
            assert store.current_conversation(str(repository[0].resolve()))['thread_id'] == saved['thread_id']
        backend.fail_analysis = False
        project.dispatch({'action': 'ask', 'question': '延續剛才的需求'})
        assert backend.incoming[-1] == ('chat', chat_thread)
    finally:
        project.close()


@pytest.mark.parametrize('outcome', ['success', 'model_error', 'validation_error'])
def test_general_sessions_release_resources_and_preserve_chat(repository, outcome):
    class TrackedBackend(ModelBackend):
        thread_id = None
        close_count = 0

        def run(self, mode, question, tools, model=None):
            self.log = tools.evidence_log
            if mode == 'chat':
                self.thread_id = self.thread_id or 'chat-thread'
                self.on_thread(self.thread_id)
                self.reasoning_effort = 'low'
                return super().run(mode, question, tools, 'synthetic-a')
            assert self.thread_id is self.on_thread is self.on_model is None
            self.thread_id = 'general-thread'
            self.reasoning_effort = 'high'
            self.fail = mode == 'explain' and outcome == 'model_error'
            self.invalid = mode == 'explain' and outcome == 'validation_error'
            return super().run(mode, question, tools, 'synthetic-b')

        def close(self):
            self.close_count += 1

    general = []

    def factory():
        general.append(TrackedBackend())
        return general[-1]

    repo, database, _, _, _ = repository
    first, revision = prepare(repository, TrackedBackend(), backend_factory=factory)
    with closing(first):
        first.dispatch({'action': 'index'})
        indexed = first.dispatch({'action': 'map'})['project']
        first.dispatch({'action': 'ask', 'question': 'Start a conversation'})

    chat = TrackedBackend()
    with closing(WebProject(repo, database, chat, backend_factory=factory)) as project:
        project.dispatch({'action': 'ask', 'question': 'Continue after reopening'})
        assert project.session.thread_id == chat.thread_id == 'chat-thread'
        directory = project.session._temporary.name
        evidence = chat.log.read_bytes()
        with Storage(database) as store:
            saved = store.current_conversation(str(repo.resolve()))
        assert (saved['thread_id'], saved['model']) == ('chat-thread', 'synthetic-a')

        node = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Symbol')
        request = {'action': 'explain', 'commit': revision, 'node': node}
        if outcome == 'model_error':
            with pytest.raises(RuntimeError, match='Synthetic model failure'):
                project.dispatch(request)
        elif outcome == 'validation_error':
            with pytest.raises(ValueError, match='不存在的來源'):
                project.dispatch(request)
        else:
            project.dispatch(request)
        assert chat.close_count == 0
        if outcome == 'success':
            cached = project.cache.records[revision, node]
            assert (cached['model'], cached['reasoning_effort']) == ('synthetic-b', 'high')
        else:
            assert (revision, node) not in project.cache.records
        explanation = general[-1]
        assert explanation.calls[0][0] == 'explain'
        assert explanation.log.parent != Path(directory)
        assert explanation.close_count == 1 and not explanation.log.parent.exists()

        project.dispatch({'action': 'index'})
        overview = project.dispatch({'action': 'map', 'rebuild': True})['project']['overview']
        assert (overview['model'], overview['reasoning_effort']) == ('synthetic-b', 'high')
        assert general[-1] is not explanation and general[-1].close_count == 1
        assert not general[-1].log.parent.exists()
        assert project.session.backend is chat and chat.close_count == 0
        assert project.session.thread_id == chat.thread_id == 'chat-thread'
        assert project.session._temporary.name == directory
        assert chat.log.parent == Path(directory) and chat.log.read_bytes() == evidence
        with Storage(database) as store:
            assert store.current_conversation(str(repo.resolve())) == saved


def test_question_progress_counts_only_current_reads_and_hides_completed(repository):
    entered, release = threading.Event(), threading.Event()
    class ReadingBackend(ModelBackend):
        def run(self, mode, question, tools, model=None):
            # The model prompt also carries same-commit saved knowledge.
            if mode == 'chat' and question.splitlines()[-1] == 'Progress':
                tools.read_source('service.py', 1, 2)
                tools.search_source('ready')
                tools.status()
                entered.set()
                assert release.wait(10)
            return super().run(mode, question, tools, model)
    project, sha = prepare(repository, ReadingBackend())
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'map'})
    project.dispatch({'action': 'ask', 'question': 'Earlier', 'message_id': 'earlier'})
    results = []
    thread = threading.Thread(target=lambda: results.append(project.ask({'question': 'Progress', 'message_id': 'progress'})))
    thread.start()
    try:
        assert entered.wait(3)
        from app.workspace.readers import read_conversation
        conversation = read_conversation(repository[0], repository[1])['conversation']
        progress = conversation['messages'][-1]['progress']
        source = "1: def batch_status():\n2:     return 'ready'"
        assert progress == dict(stage='model', files_read=1, ranges_read=1,
                                chars=len(source) + len("    return 'ready'"), limit=120000,
                                latest=dict(kind='search', path='service.py', start=2, end=2))
        assert 'progress' not in conversation['messages'][0]
        from app.agent.progress import question_progress
        message = conversation['messages'][-1]
        assert question_progress(repository[1], {**message, 'updated_at': 'new-attempt'}) is None
        assert question_progress(repository[1], {**message, 'commit': 'different'}) is None
    finally:
        release.set()
        thread.join(10)
    try:
        assert len(results) == 1
        assert 'progress' not in project.conversation()['messages'][-1]
    finally:
        project.close()


def test_worker_readonly_cli_preserves_pending_and_fixed_source(repository):
    """The saved conversation CLI and live source query preserve persisted state."""
    import json
    import os
    import subprocess
    import sys

    project, sha = prepare(repository, ModelBackend())
    repo, database, write, _, _ = repository
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'ask', 'question': 'History', 'message_id': 'history'})
        with Storage(database) as store:
            conversation = store.current_conversation(str(repo.resolve()))
            store.begin_message(conversation['id'], 'pending', 'Still working', None, sha, None)
            expected = store.messages(conversation['id'])
        before = database.read_bytes()
        command = [sys.executable, '-B', '-m', 'app.web_worker', str(repo), '--database', str(database)]
        env = {**os.environ, 'PYTHONIOENCODING': 'utf-8'}
        result = subprocess.run([*command, '--conversation'], capture_output=True, text=True, encoding='utf-8', env=env, timeout=30)
        assert result.returncode == 0, result.stderr
        payload = json.loads(result.stdout)
        assert payload['ok'] is True
        assert payload['conversation']['messages'] == expected
        assert payload['conversation']['messages'][-1]['status'] == 'pending'
        assert 'thread_id' not in payload['conversation']
        write('service.py', 'UNCOMMITTED_SENTINEL\n')
        source = subprocess.run(command, input=json.dumps({'id': 'excerpt', 'action': 'source', 'commit': sha, 'path': 'service.py', 'start': 1, 'end': 2}),
                                capture_output=True, text=True, encoding='utf-8', env=env, timeout=30)
        assert source.returncode == 0, source.stderr
        payload = json.loads(source.stdout)
        assert payload['id'] == 'excerpt'
        assert payload['ok'] is True and payload['commit'] == sha
        assert "return 'ready'" in payload['text'] and 'UNCOMMITTED_SENTINEL' not in payload['text']
        assert database.read_bytes() == before
    finally:
        project.close()


def test_live_conversation_read_does_not_wait_or_repeat_running_message(repository):
    from app.workspace.coordinator import Workspace
    entered, release = threading.Event(), threading.Event()
    class SlowBackend(ModelBackend):
        def run(self, mode, question, tools, model=None):
            if mode == 'chat' and question.splitlines()[-1] == 'Slow question':
                entered.set()
                assert release.wait(10)
            return super().run(mode, question, tools, model)
    backend = SlowBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'ask', 'question': 'History', 'message_id': 'history'})
    workspace = Workspace(factory=lambda _: project)
    workspace.open_project(repository[0])
    request = {'action': 'ask', 'question': 'Slow question', 'message_id': 'live'}
    results = []
    thread = threading.Thread(target=lambda: results.append(workspace.execute(request)))
    thread.start()
    try:
        assert entered.wait(3)
        result = workspace.execute({'action': 'conversation'})
        assert [m['status'] for m in result['conversation']['messages']] == ['complete', 'pending']
        assert result['work']['message_id'] == 'live'
        assert result['work']['alive'] is True
        repeated = workspace.execute(request)
        assert repeated['status'] == 'pending'
        assert repeated['message_id'] == 'live'
        with pytest.raises(ValueError, match='訊息'):
            workspace.execute({**request, 'question': 'Different question'})
    finally:
        release.set()
        thread.join(5)
        workspace.close()
    assert len(results) == 1
    assert len([c for c in backend.calls if c[0] == 'chat']) == 2


def test_explicit_refresh_replaces_only_one_cached_explanation_and_keeps_old_on_failure(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        nodes = project.project()['nodes'][:2]
        for node in nodes:
            project.dispatch({'action': 'explain', 'commit': sha, 'node': node['id']})
        old = dict(project.explanations)
        before = len(backend.calls)
        target = nodes[0]['id']
        # Simulate a valid same-version cache saved before reading metadata.
        project.explanations[(sha, target)].pop('reading', None)
        project.dispatch({'action': 'explain', 'commit': sha, 'node': target})
        assert len(backend.calls) == before
        result = project.dispatch({'action': 'explain', 'commit': sha, 'node': target, 'refresh': True})
        assert len(backend.calls) == before + 1
        assert result['answer']['reading']['version'] == 1
        assert project.explanations[(sha, nodes[1]['id'])] == old[(sha, nodes[1]['id'])]
        saved = project.explanations[(sha, target)]
        with pytest.raises(ValueError):
            project.dispatch({'action': 'explain', 'commit': sha, 'node': target, 'refresh': True, 'model': 'missing-model'})
        assert project.explanations[(sha, target)] == saved
        repository[2]('extra.txt', 'new version\n')
        repository[3]()
        with pytest.raises(ValueError, match='版本'):
            project.dispatch({'action': 'explain', 'commit': sha, 'node': target, 'refresh': True})
    finally:
        project.close()


def test_dead_worker_reports_interrupted_without_restarting_or_mutating_pending(repository):
    from app.workspace.coordinator import Workspace
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    workspace = Workspace(factory=lambda _: project)
    workspace.open_project(repository[0])
    conversation = project.conversation()
    with Storage(repository[1]) as store:
        store.begin_message(conversation['id'], 'stopped', 'Original question', None, sha, None)
    project.is_alive = lambda: False
    try:
        result = workspace.execute({'action': 'conversation'})
        assert result['work']['alive'] is False
        assert result['work']['action'] is None
        assert result['conversation']['messages'][0]['status'] == 'interrupted'
        assert 'thread_id' not in result['conversation']
        with Storage(repository[1]) as store:
            assert store.messages(conversation['id'])[0]['status'] == 'pending'
        assert not backend.calls
    finally:
        workspace.close()


def test_reopen_restores_messages_model_and_thread_without_repeating_answers(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    answer = project.dispatch({'action': 'ask', 'question': 'Remember this question', 'message_id': 'm1', 'model': 'synthetic-b'})
    project.close()
    reopened_backend = ModelBackend()
    reopened = WebProject(repository[0], repository[1], reopened_backend)
    try:
        restored = reopened.dispatch({'action': 'conversation'})['conversation']
        assert restored['model'] == 'synthetic-b'
        assert len(restored['messages']) == 1
        message = restored['messages'][0]
        assert (message['id'], message['question'], message['status'], message['commit']) == ('m1', 'Remember this question', 'complete', sha)
        assert message['answer'] == answer['answer']
        repeated = reopened.dispatch({'action': 'ask', 'question': 'Remember this question', 'message_id': 'm1'})
        assert repeated['answer'] == answer['answer']
        assert not reopened_backend.calls
        assert reopened.project()['needs_index'] is False
    finally:
        reopened.close()


def test_failed_message_retries_in_place_and_new_conversation_preserves_history(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        with pytest.raises(ValueError):
            project.dispatch({'action': 'ask', 'question': 'Explain', 'message_id': 'retry', 'model': 'missing-model'})
        failed = project.dispatch({'action': 'conversation'})['conversation']
        assert failed['messages'][0]['status'] == 'failed'
        assert failed['messages'][0]['answer'] is None
        project.dispatch({'action': 'ask', 'question': 'Explain', 'message_id': 'retry', 'model': 'synthetic-a'})
        restored = project.dispatch({'action': 'conversation'})['conversation']
        assert len(restored['messages']) == 1
        assert restored['messages'][0]['status'] == 'complete'
        with pytest.raises(ValueError, match='訊息'):
            project.dispatch({'action': 'ask', 'question': 'Changed question', 'message_id': 'retry'})
        new = project.dispatch({'action': 'conversation_new'})['conversation']
        assert new['id'] != restored['id'] and not new['messages']
        assert project.project()['commit'] == sha
        with Storage(repository[1]) as store:
            assert store.messages(restored['id'])[0]['status'] == 'complete'
    finally:
        project.close()


def test_interrupted_request_is_not_resent_and_old_answers_keep_commit(repository):
    project, first = prepare(repository, ModelBackend())
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'ask', 'question': 'First version', 'message_id': 'first'})
    conversation = project.dispatch({'action': 'conversation'})['conversation']
    with Storage(repository[1]) as store:
        store.begin_message(conversation['id'], 'unfinished', 'Interrupted question', None, first, 'synthetic-a')
    project.close()
    repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
    second = repository[3]()
    backend = ModelBackend()
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        messages = reopened.dispatch({'action': 'conversation'})['conversation']['messages']
        assert [m['status'] for m in messages] == ['complete', 'interrupted']
        assert messages[0]['commit'] == first and not backend.calls
        reopened.dispatch({'action': 'ask', 'message_id': 'unfinished', 'question': 'Interrupted question'})
        messages = reopened.dispatch({'action': 'conversation'})['conversation']['messages']
        assert len(messages) == 2 and messages[1]['commit'] == second
        assert messages[0]['commit'] == first
    finally:
        reopened.close()


def test_thread_is_saved_before_model_result_and_reused_after_failure(repository):
    class ThreadBackend(ModelBackend):
        def run(self, mode, question, tools, model=None):
            if mode == 'chat':
                self.thread_id = 'owned-test-thread'
                self.on_thread(self.thread_id)
                with Storage(repository[1]) as store:
                    saved = store.current_conversation(str(repository[0].resolve()))
                    assert saved['thread_id'] == self.thread_id
                    assert store.messages(saved['id'])[0]['status'] == 'pending'
                raise RuntimeError('Synthetic interruption')
            return super().run(mode, question, tools, model)
    project, _ = prepare(repository, ThreadBackend())
    project.dispatch({'action': 'index'})
    with pytest.raises(RuntimeError):
        project.dispatch({'action': 'ask', 'question': 'Explain', 'message_id': 'interrupted'})
    project.close()
    backend = ThreadBackend()
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        assert backend.thread_id == 'owned-test-thread'
        assert reopened.dispatch({'action': 'conversation'})['conversation']['messages'][0]['status'] == 'failed'
    finally:
        reopened.close()


def test_failed_message_insert_never_calls_model_or_damages_snapshot(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        with Storage(repository[1]) as store:
            store.connection.execute("CREATE TRIGGER fail_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'synthetic disk failure'); END")
        with pytest.raises(sqlite3.DatabaseError):
            project.dispatch({'action': 'ask', 'question': 'Explain'})
        assert len(backend.calls) == 1
        assert project.project()['commit'] == sha
    finally:
        project.close()


def test_legacy_database_and_project_isolation(repository):
    from contextlib import contextmanager
    from tests.conftest import repository as repository_fixture
    from app.indexer import index_repository
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    revision = commit()
    index_repository(repo, database)
    with sqlite3.connect(database) as connection:
        connection.execute('DROP TABLE messages')
        connection.execute('DROP TABLE conversations')
    connection.close()
    first = WebProject(repo, database, ModelBackend())
    first.dispatch({'action': 'consent', 'accepted': True})
    first.dispatch({'action': 'ask', 'question': 'Project A', 'model': 'synthetic-b'})
    first_id = first.conversation()['id']
    first.close()
    with contextmanager(repository_fixture.__wrapped__)() as (other, _, other_write, other_commit, _):
        other_write('service.py', "def batch_status():\n    return 'other'\n")
        other_commit()
        index_repository(other, database)
        second = WebProject(other, database, ModelBackend())
        second.dispatch({'action': 'consent', 'accepted': True})
        try:
            assert not second.conversation()['messages']
            assert second.conversation()['id'] != first_id
            second.dispatch({'action': 'ask', 'question': 'Project B', 'model': 'synthetic-a'})
        finally:
            second.close()
    reopened = WebProject(repo, database, ModelBackend())
    try:
        assert reopened.project()['commit'] == revision
        assert reopened.conversation()['model'] == 'synthetic-b'
        assert [m['question'] for m in reopened.conversation()['messages']] == ['Project A']
    finally:
        reopened.close()


def test_http_service_restart_restores_conversation_and_rejects_busy_new(repository):
    import json
    import threading
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen
    from app.workspace.coordinator import Workspace
    from app.workspace.http import create_server
    project, sha = prepare(repository, ModelBackend())
    project.dispatch({'action': 'index'})
    project.close()
    for phase in ('save', 'restore'):
        workspace = Workspace(lambda: str(repository[0]), lambda path: WebProject(path, repository[1], ModelBackend()))
        server = create_server(0, workspace)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f'http://127.0.0.1:{server.server_port}'
        def request(path, payload=None):
            data = json.dumps(payload).encode('utf-8') if payload is not None else None
            with urlopen(Request(base + path, data=data, headers={'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})) as response:
                return json.load(response)
        try:
            request('/api/select-folder', {})
            if phase == 'save':
                request('/api/ask', {'question': 'Persist through restart', 'message_id': 'http-message', 'model': 'synthetic-b'})
            else:
                restored = request('/api/conversation')['conversation']
                assert restored['messages'][0]['id'] == 'http-message'
                assert restored['messages'][0]['commit'] == sha
                assert restored['model'] == 'synthetic-b'
                workspace.lock.acquire()
                try:
                    with pytest.raises(HTTPError) as error:
                        request('/api/conversation/new', {})
                    assert error.value.code == 503
                finally:
                    workspace.lock.release()
                assert request('/api/conversation')['conversation']['id'] == restored['id']
        finally:
            server.shutdown(); server.server_close(); workspace.close(); thread.join()


def test_resume_failure_keeps_history_and_requires_explicit_new_conversation(repository, tmp_path, monkeypatch):
    import openai_codex.client
    from app.agent.codex_backend import CodexBackend
    project, sha = prepare(repository, ModelBackend())
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'ask', 'question': 'Saved answer', 'message_id': 'saved'})
    identifier = project.conversation()['id']
    with Storage(repository[1]) as store:
        store.save_thread(identifier, 'unavailable-test-thread')
    project.close()
    attempts = []
    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            attempts.append(method)
            assert method == 'thread/resume'
            raise RuntimeError('Synthetic unavailable thread')
    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    reopened = WebProject(repository[0], repository[1], CodexBackend(tmp_path))
    try:
        assert reopened.conversation()['messages'][0]['status'] == 'complete'
        assert not attempts
        with pytest.raises(RuntimeError):
            reopened.dispatch({'action': 'ask', 'question': 'Followup', 'message_id': 'followup'})
        current = reopened.conversation()
        assert current['resume_error'] and current['messages'][0]['status'] == 'complete'
        assert current['messages'][1]['status'] == 'failed' and current['messages'][1]['answer'] is None
        assert attempts == ['thread/resume']
        assert reopened.project()['commit'] == sha
        fresh = reopened.dispatch({'action': 'conversation_new'})['conversation']
        assert fresh['id'] != identifier and not fresh['messages'] and fresh['resume_error'] is None
    finally:
        reopened.close()


def test_new_conversation_requires_its_own_source_reads(repository):
    backend = ModelBackend()
    project, _ = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'ask', 'question': 'Read in first conversation'})
        project.dispatch({'action': 'conversation_new'})
        backend.read = False
        with pytest.raises(ValueError, match='尚未讀取'):
            project.dispatch({'action': 'ask', 'question': 'Guess without reading in new conversation'})
        assert project.conversation()['messages'][0]['status'] == 'failed'
    finally:
        project.close()
