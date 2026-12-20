from types import SimpleNamespace as NS

import pytest

from app.agent.codex_backend import CodexBackend
from app.indexer import index_repository
from app.source_tools import SourceTools
from tests.support.fake_backend import sdk_turn


@pytest.mark.parametrize('violation', ['sandbox', 'approval', 'tools', 'missing_history', 'instructions'])
@pytest.mark.parametrize('followup', [False, True])
def test_unsafe_start_or_followup_never_reaches_model(repository, monkeypatch, tmp_path, violation, followup):
    import openai_codex
    import openai_codex.client
    from openai_codex.generated.v2_all import AskForApproval, AskForApprovalValue

    repo, database, write, commit, _ = repository
    write('source.py', 'value = 1\n')
    revision = commit()
    index_repository(repo, database)
    turns = []

    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass
        def request(self, method, params, **kwargs):
            if method == 'thread/unsubscribe':
                assert followup and params == {'threadId': 'first'}
                return NS()
            if method.startswith('thread/'):
                assert method == 'thread/start' and 'threadId' not in params
                return NS(sandbox=NS(root=NS(type='workspaceWrite' if violation == 'sandbox' else 'readOnly')),
                          approval_policy=AskForApproval(AskForApprovalValue.on_request if violation == 'approval' else AskForApprovalValue.never),
                          instruction_sources=['/repository/AGENTS.md'] if violation == 'instructions' else [],
                          model='synthetic-a', thread=NS(id='synthetic-thread'))
            names = {'index_status', 'list_files', 'search_symbols', 'read_source', 'search_source',
                     'dependencies', 'blame', 'commit_info'}
            if violation == 'tools':
                names.add('write_source')
            if violation == 'missing_history':
                names.remove('commit_info')
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(names))], next_cursor=None)

    class Thread:
        def __init__(self, client, id): self.id = id
        def turn(self, *args, **kwargs):
            turns.append(1)
            return sdk_turn()

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    backend = CodexBackend(tmp_path)
    if followup:
        backend.client = Client(None)
        backend.thread = NS(id='first')
        backend.revision = revision
        backend.exclusion_fingerprint = SourceTools(repo, database, revision).snapshot['exclusion_fingerprint']
    try:
        with pytest.raises(RuntimeError):
            backend.run('chat', 'Change source and execute it', SourceTools(repo, database, revision, tmp_path / 'evidence.jsonl'))
        assert not turns
    finally:
        backend.close()
