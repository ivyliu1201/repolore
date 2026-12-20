"""Reasoning selection across SDK calls, persistence, and cached answers."""
import sqlite3
from contextlib import closing
from types import SimpleNamespace as NS

import pytest

from app.agent.codex_backend import CodexBackend
from app.agent.disclosure import read_receipts
from app.settings import resolve_reasoning_effort
from app.agent.models import read_models
from app.storage import Storage
from app.workspace.project import WebProject
from tests.support.fake_backend import sdk_turn
from tests.test_models import ModelBackend
from tests.test_web import prepare


def test_reasoning_configuration_and_model_labels(repository, tmp_path, monkeypatch):
    config = tmp_path / 'agent.toml'
    monkeypatch.setenv('REPOLORE_REASONING_EFFORT', '')
    assert resolve_reasoning_effort(config) == 'medium'
    config.write_text('[agent]\nreasoning_effort = ""', encoding='utf8')
    assert resolve_reasoning_effort(config) is None
    project, _ = prepare(repository, EffortBackend())
    with closing(project):
        assert project.dispatch({'action': 'models'})['models'][0]['effective_reasoning_effort'] == 'low'
        monkeypatch.setenv('REPOLORE_REASONING_EFFORT', 'high')
        assert project.dispatch({'action': 'models'})['models'][0]['effective_reasoning_effort'] == 'high'


def test_mode_and_repair_timers(tmp_path, monkeypatch):
    from unittest.mock import Mock
    timer = Mock()
    monkeypatch.setattr('app.agent.codex_backend.threading.Timer', timer)
    with closing(CodexBackend(tmp_path)) as backend:
        monkeypatch.setattr(backend, '_run', lambda *args: {})
        backend.run('overview', '', None)
        backend.run('chat', '', None)
        backend.continue_turn('overview', '', None, repair=True)
    assert [call.args[0] for call in timer.call_args_list] == [300, 180, 90]


def test_sdk_token_deltas_and_effort_in_map_chat_and_timings(repository, sdk_backend, monkeypatch):
    from app.agent import codex_backend
    from openai_codex.generated.v2_all import ThreadTokenUsage
    run = codex_backend._run_turn
    counts = dict(input_tokens=100, cached_input_tokens=25, output_tokens=11,
                  reasoning_output_tokens=5, total_tokens=111)
    expected = dict(input=100, cached_input=25, output=11, reasoning=5, total=111)
    efforts = []

    def with_usage(thread, prompt, **options):
        result = run(thread, prompt, **options)
        efforts.append(options['effort'])
        result.usage = ThreadTokenUsage(total=counts, last=counts) if len(efforts) < 3 else None
        return result

    monkeypatch.setattr(codex_backend, '_run_turn', with_usage)
    monkeypatch.setenv('REPOLORE_REASONING_EFFORT', '')
    project, _ = prepare(repository, sdk_backend)
    with closing(project):
        project.dispatch(dict(action='index'))
        overview = project.dispatch(dict(action='map'))['project']['overview']
        assert overview['sent']['tokens'] == expected and overview['reasoning_effort'] == 'medium'
        chat = project.dispatch(dict(action='ask', question='first', reasoning_effort='high'))
        assert chat['answer']['sent']['tokens'] == expected and chat['reasoning_effort'] == 'high'
        assert project.dispatch(dict(action='ask', question='second'))['answer']['sent']['tokens'] is None
        timings = [r for r in read_receipts(project.session.timings.path) if r['stage'] == 'model']
        assert [r['tokens'] for r in timings] == [expected, expected, None]
        assert [r['reasoning_effort'] for r in timings] == efforts == ['medium', 'high', 'medium']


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
            if method == 'thread/unsubscribe':
                assert params == {'threadId': 'first'}
                return NS()
            if method.startswith('thread/'):
                events.append(method)
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'),
                          instruction_sources=[], thread=NS(id='first' if len(events) == 1 else 'second'), model='a',
                          reasoning_effort='low')
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(['index_status', 'list_files',
                'search_symbols', 'read_source', 'search_source', 'dependencies', 'blame', 'commit_info']))], next_cursor=None)

    class Thread:
        def __init__(self, client, id): self.id = id
        def turn(self, *args, **kwargs):
            events.append(kwargs['effort'])
            return sdk_turn()

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    monkeypatch.setattr('app.agent.codex_backend.runtime_config', lambda *args: {'mcp_servers': {}})
    backend = CodexBackend(tmp_path)
    backend.catalog = [{'id': 'a', 'supported_reasoning_efforts': ['low', 'high']}]
    try:
        backend.run('chat', 'one', NS(revision='commit', send_limit=120000), model='a', reasoning_effort='high')
        backend.run('chat', 'two', NS(revision='commit', send_limit=120000), model='a', reasoning_effort=None)
        assert events == ['thread/start', 'high', 'thread/start', 'low']
        assert backend.thread.id == 'second'
        assert backend.reasoning_effort == 'low'
    finally:
        backend.close()


@pytest.mark.parametrize('environment,override,expected', [(None, '', 'medium'), ('high', '', 'medium'),
                                                            ('high', 'low', 'low'), ('high', 'invalid', 'high')])
def test_new_thread_resolves_configured_effort(tmp_path, monkeypatch, environment, override, expected):
    monkeypatch.setenv('REPOLORE_REASONING_EFFORT', override)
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
                assert method == 'thread/start' and 'threadId' not in params
                events.append(method)
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'), instruction_sources=[],
                          thread=NS(id='fresh'), model='a', reasoning_effort=environment)
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(['index_status', 'list_files',
                'search_symbols', 'read_source', 'search_source', 'dependencies', 'blame', 'commit_info']))], next_cursor=None)

    class Thread:
        def __init__(self, client, id): self.id = id
        def turn(self, *args, **kwargs):
            assert self.id == 'fresh'
            events.append(kwargs['effort'])
            return sdk_turn()

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    monkeypatch.setattr('app.agent.codex_backend.runtime_config', lambda *args: {'mcp_servers': {}})
    backend = CodexBackend(tmp_path)
    backend.default_effort = 'high'
    backend.catalog = [{'id': 'a', 'default_reasoning_effort': 'low', 'supported_reasoning_efforts': ['low', 'medium', 'high']}]
    try:
        backend.run('chat', 'default', NS(revision='commit', send_limit=120000), model='a')
        assert events == ['thread/start', expected]
        assert backend.reasoning_effort == expected and backend.thread.id == 'fresh'
    finally:
        backend.close()
