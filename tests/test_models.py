from contextlib import closing

import pytest

from app.workspace.project import WebProject
from tests.test_web import prepare
from tests.support.fake_backend import Backend


class ModelBackend(Backend):
    def __init__(self):
        super().__init__()
        self.used_models = []
        self.model = None

    def list_models(self):
        return [{'id': 'synthetic-a', 'name': 'Model A', 'default': True},
                {'id': 'synthetic-b', 'name': 'Model B', 'default': False}]

    def run(self, mode, question, tools, model=None):
        if model not in {None, 'synthetic-a', 'synthetic-b'}:
            raise ValueError('所選模型不可用')
        self.model = model or 'synthetic-a'
        self.used_models.append(self.model)
        return super().run(mode, question, tools)


def test_model_catalog_and_selection_reach_each_request(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    try:
        catalog = project.dispatch({'action': 'models'})
        assert [model['id'] for model in catalog['models']] == ['synthetic-a', 'synthetic-b']
        project.dispatch({'action': 'index'})
        indexed = project.dispatch({'action': 'map', 'model': 'synthetic-b'})['project']
        assert backend.used_models == ['synthetic-b']
        project.dispatch({'action': 'ask', 'question': 'Explain', 'model': 'synthetic-a'})
        node = next(n['id'] for n in indexed['nodes'] if n['type'] == 'Symbol')
        project.dispatch({'action': 'explain', 'node': node, 'commit': sha, 'model': 'synthetic-b'})
        assert backend.used_models == ['synthetic-b', 'synthetic-a', 'synthetic-b']
        cached = project.dispatch({'action': 'explain', 'node': node, 'commit': sha, 'model': 'synthetic-a'})
        assert len(backend.used_models) == 3
        assert cached['model'] == 'synthetic-b'
    finally:
        project.close()


def test_unavailable_model_keeps_index_without_fallback(repository):
    backend = ModelBackend()
    project, sha = prepare(repository, backend)
    try:
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        with pytest.raises(ValueError, match='模型'):
            project.dispatch({'action': 'ask', 'question': 'Explain', 'model': 'missing-model'})
        assert project.project()['commit'] == sha
        assert backend.used_models == ['synthetic-a']
    finally:
        project.close()


def test_sdk_model_catalog_reads_all_visible_pages():
    from types import SimpleNamespace as NS
    from app.agent.models import read_models
    requests = []
    class Client:
        def request(self, method, params, **kwargs):
            requests.append((method, params))
            if params.get('cursor') == 'page-two':
                return NS(data=[NS(model='b', display_name='B', is_default=False, hidden=False)], next_cursor=None)
            return NS(data=[NS(model='a', display_name='A', is_default=True, hidden=False),
                            NS(model='hidden', display_name='Hidden', is_default=False, hidden=True)], next_cursor='page-two')
    assert read_models(Client()) == [
        {'id': 'a', 'name': 'A', 'default': True, 'supported_reasoning_efforts': [], 'default_reasoning_effort': None},
        {'id': 'b', 'name': 'B', 'default': False, 'supported_reasoning_efforts': [], 'default_reasoning_effort': None}]
    assert requests == [('model/list', {'includeHidden': False}), ('model/list', {'includeHidden': False, 'cursor': 'page-two'})]


@pytest.mark.parametrize('early', [True, False])
def test_sdk_stop_closes_client_and_rejects_late_response(tmp_path, monkeypatch, early):
    from app.agent.codex_backend import CodexBackend, ModelStopped
    from unittest.mock import Mock

    backend = CodexBackend(tmp_path)
    client = backend.client = Mock()

    def run(*args):
        backend.stop()
        return {'summary': 'late response'}

    turn = Mock(side_effect=run)
    monkeypatch.setattr(backend, '_run', turn)
    if early:
        backend.stop()
    with pytest.raises(ModelStopped, match='已停止，可重試'):
        backend.run('chat', 'Status?', None)
    assert turn.call_count == (0 if early else 1)
    client.close.assert_called_once()


def test_sdk_switch_resumes_thread_and_saves_id_before_turn(repository, tmp_path, monkeypatch):
    import json
    from types import SimpleNamespace as NS
    import openai_codex
    import openai_codex.client
    from app.agent.codex_backend import CodexBackend
    from app.indexer import index_repository
    from app.source_tools import SourceTools
    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\n")
    revision = commit()
    index_repository(repo, database)
    events = []
    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            if method == 'thread/unsubscribe':
                return NS()
            if method.startswith('thread/'):
                events.append((method, params.get('threadId'), params['model']))
                assert params['sandbox'] == 'read-only' and params['approvalPolicy'] == 'never'
                from app.agent.prompt_loader import INSTRUCTIONS
                assert params['baseInstructions'] == INSTRUCTIONS
                assert params['developerInstructions'] == ''
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'), instruction_sources=[],
                          thread=NS(id='probe-thread' if params.get('ephemeral') else 'same-thread'),
                          model=params['model'], reasoning_effort='low')
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(['index_status', 'list_files', 'search_symbols',
                'read_source', 'search_source', 'dependencies', 'blame', 'commit_info']))], next_cursor=None)
    class Thread:
        def __init__(self, client, id): self.id = id
        def run(self, *args, **kwargs):
            events.append(('turn', self.id, kwargs['model']))
            return NS(final_response=json.dumps({}), items=[])
    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    backend = CodexBackend(tmp_path)
    backend.catalog = [{'id': 'a'}, {'id': 'b'}]
    backend.on_thread = lambda identifier: events.append(('save', identifier))
    source = SourceTools(repo, database, revision, tmp_path / 'evidence.jsonl')
    try:
        backend.run('chat', 'First', source, model='a')
        backend.run('chat', 'Next', source, model='b')
        assert events == [('thread/start', None, 'a'), ('save', 'same-thread'), ('turn', 'same-thread', 'a'),
                          ('thread/resume', 'same-thread', 'b'), ('thread/start', None, 'b'),
                          ('save', 'same-thread'), ('turn', 'same-thread', 'b')]
        # Changing policy must replace the MCP process even at the same commit and model.
        with closing(WebProject(repo, database)) as project:
            project.dispatch({'action': 'exclusions', 'patterns': ['service.py']})
        filtered = SourceTools(repo, database, revision, tmp_path / 'filtered.jsonl')
        events.clear()
        backend.run('chat', 'Filtered', filtered, model='b')
        assert events == [('thread/resume', 'same-thread', 'b'), ('save', 'same-thread'),
                          ('turn', 'same-thread', 'b')]
    finally:
        backend.close()
