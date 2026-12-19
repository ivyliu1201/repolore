"""Reasoning selection across SDK calls, persistence, and cached answers."""
import json
import sqlite3
from types import SimpleNamespace as NS

import pytest

from app.agent.codex_backend import CodexBackend
from app.agent.models import read_models
from app.storage import Storage
from app.workspace.project import WebProject
from tests.test_models import ModelBackend
from tests.test_web import prepare


class EffortBackend(ModelBackend):
    def __init__(self):
        super().__init__()
        self.used_efforts = []

    def list_models(self):
        return [{**item, 'supported_reasoning_efforts': ['low', 'high'],
                 'default_reasoning_effort': 'low'} for item in super().list_models()]

    def run(self, mode, question, tools, model=None, reasoning_effort=None):
        self.reasoning_effort = reasoning_effort
        self.used_efforts.append(reasoning_effort)
        return super().run(mode, question, tools, model)


def test_catalog_preserves_supported_and_default_efforts():
    client = NS(request=lambda *args, **kwargs: NS(data=[NS(model='a', display_name='A',
        is_default=True, hidden=False, default_reasoning_effort='low',
        supported_reasoning_efforts=[NS(reasoning_effort='low'), NS(reasoning_effort='high')])], next_cursor=None))
    model = read_models(client)[0]
    assert model['supported_reasoning_efforts'] == ['low', 'high']
    assert model['default_reasoning_effort'] == 'low'


def test_effort_reaches_all_entries_and_survives_restart_without_relabeling_cache(repository):
    backend = EffortBackend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map', 'model': 'synthetic-b', 'reasoning_effort': 'high'})['project']
        assert indexed['overview']['model'] == 'synthetic-b'
        assert indexed['overview']['reasoning_effort'] == 'high'
        answer = project.dispatch({'action': 'ask', 'question': 'Explain', 'message_id': 'effort',
                                   'model': 'synthetic-a', 'reasoning_effort': 'low'})
        assert answer['reasoning_effort'] == 'low'
        node = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Symbol')
        request = {'action': 'explain', 'node': node, 'commit': sha, 'model': 'synthetic-b', 'reasoning_effort': 'high'}
        project.dispatch(request)
        assert backend.used_efforts == ['high', 'low', 'high']
        assert project.dispatch({**request, 'reasoning_effort': 'low'})['reasoning_effort'] == 'high'
    finally:
        project.close()
    reopened = WebProject(repository[0], repository[1], EffortBackend())
    try:
        conversation = reopened.conversation()
        assert reopened.project()['overview']['reasoning_effort'] == 'high'
        # Reusable node analysis must not relabel the saved chat selection.
        assert conversation['reasoning_effort'] == 'low'
        assert conversation['messages'][0]['reasoning_effort'] == 'low'
        assert reopened.dispatch({**request, 'reasoning_effort': None})['reasoning_effort'] == 'high'
        assert not reopened.session.backend.used_efforts
        result = reopened.dispatch({'action': 'ask', 'question': 'Explain default'})
        assert result['reasoning_effort'] is None
        assert reopened.conversation()['reasoning_effort'] is None
    finally:
        reopened.close()


@pytest.mark.parametrize('effort', ['ultra', '', {}, 3])
def test_invalid_effort_never_reaches_backend(repository, effort):
    backend = EffortBackend()
    project, _ = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        with pytest.raises(ValueError, match='推理程度'):
            project.dispatch({'action': 'ask', 'question': 'Explain', 'model': 'synthetic-a', 'reasoning_effort': effort})
        assert backend.used_efforts == [None]
    finally:
        project.close()


def test_existing_database_keeps_history_when_effort_columns_are_added(tmp_path):
    database = tmp_path / 'old.sqlite3'
    with sqlite3.connect(database) as db:
        db.executescript("""
            CREATE TABLE conversations (id TEXT PRIMARY KEY, root TEXT NOT NULL, current INTEGER NOT NULL,
                thread_id TEXT, model TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE messages (conversation_id TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL,
                context TEXT, status TEXT NOT NULL, answer TEXT, revision TEXT NOT NULL, model TEXT,
                error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(conversation_id,id));
            INSERT INTO conversations VALUES('saved','project',1,'thread','a','now','now');
            INSERT INTO messages VALUES('saved','message','old question',NULL,'complete','{}','commit','a',NULL,'now','now');
        """)
    with Storage(database) as store:
        assert store.current_conversation('project')['reasoning_effort'] is None
        message = store.messages('saved')[0]
        assert message['question'] == 'old question' and message['reasoning_effort'] is None
        store.save_model('saved', 'a', reasoning_effort='high')
    with Storage(database) as store:
        assert store.current_conversation('project')['reasoning_effort'] == 'high'


def test_sdk_default_reloads_thread_configuration_after_explicit_effort(tmp_path, monkeypatch):
    import openai_codex
    import openai_codex.client
    events = []

    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            if method.startswith('thread/'):
                events.append(method)
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'),
                          instruction_sources=[], thread=NS(id='same-thread'), model='a',
                          reasoning_effort='high' if method == 'thread/resume' else 'low')
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(['index_status', 'list_files',
                'search_symbols', 'read_source', 'search_source', 'dependencies', 'blame', 'commit_info']))], next_cursor=None)

    class Thread:
        def __init__(self, client, id): self.id = id
        def run(self, *args, **kwargs):
            events.append(kwargs['effort'])
            return NS(final_response=json.dumps({}), items=[])

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    monkeypatch.setattr('app.agent.codex_backend.runtime_config', lambda *args: {'mcp_servers': {}})
    backend = CodexBackend(tmp_path)
    backend.catalog = [{'id': 'a', 'supported_reasoning_efforts': ['low', 'high']}]
    try:
        backend.run('chat', 'one', NS(revision='commit', send_limit=120000), model='a', reasoning_effort='high')
        backend.run('chat', 'two', NS(revision='commit', send_limit=120000), model='a', reasoning_effort=None)
        assert events == ['thread/start', 'high', 'thread/resume', 'low']
        assert backend.thread_id == 'same-thread'
        assert backend.reasoning_effort is None
    finally:
        backend.close()


@pytest.mark.parametrize('environment,expected', [(None, 'low'), ('medium', 'medium')])
def test_resumed_thread_default_uses_fresh_environment_not_persisted_effort(tmp_path, monkeypatch, environment, expected):
    import openai_codex
    import openai_codex.client
    events = []

    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            if method == 'thread/unsubscribe':
                assert params['threadId'] == 'baseline'
                events.append('unloaded')
                return NS()
            if method in {'thread/start', 'thread/resume'}:
                probe = method == 'thread/start'
                if probe:
                    assert params['ephemeral'] is True and 'threadId' not in params
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'), instruction_sources=[],
                          thread=NS(id='baseline' if probe else 'saved-thread'), model='a',
                          reasoning_effort=environment if probe else 'high')
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(['index_status', 'list_files',
                'search_symbols', 'read_source', 'search_source', 'dependencies', 'blame', 'commit_info']))], next_cursor=None)

    class Thread:
        def __init__(self, client, id): self.id = id
        def run(self, *args, **kwargs):
            assert self.id == 'saved-thread'
            events.append(kwargs['effort'])
            return NS(final_response='{}', items=[])

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    monkeypatch.setattr('app.agent.codex_backend.runtime_config', lambda *args: {'mcp_servers': {}})
    backend = CodexBackend(tmp_path)
    backend.thread_id = 'saved-thread'
    backend.catalog = [{'id': 'a', 'default_reasoning_effort': 'low', 'supported_reasoning_efforts': ['low', 'medium', 'high']}]
    try:
        backend.run('chat', 'default', NS(revision='commit', send_limit=120000), model='a')
        assert events == ['unloaded', expected]
        assert backend.reasoning_effort is None and backend.thread_id == 'saved-thread'
    finally:
        backend.close()
