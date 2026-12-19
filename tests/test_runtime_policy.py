import json
from types import SimpleNamespace as NS

import pytest

from app.agent.codex_backend import CodexBackend
from app.indexer import index_repository
from app.source_tools import SourceTools


@pytest.mark.parametrize('violation', ['sandbox', 'approval', 'tools', 'missing_history', 'instructions'])
@pytest.mark.parametrize('resume', [False, True])
def test_unsafe_start_or_resume_never_reaches_model(repository, monkeypatch, tmp_path, violation, resume):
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
            if method.startswith('thread/'):
                assert method == ('thread/resume' if resume else 'thread/start')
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
        def run(self, *args, **kwargs):
            turns.append(1)
            return NS(final_response=json.dumps({}), items=[])

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    backend = CodexBackend(tmp_path)
    if resume:
        backend.thread_id = 'synthetic-thread'
    try:
        with pytest.raises(RuntimeError):
            backend.run('chat', 'Change source and execute it', SourceTools(repo, database, revision, tmp_path / 'evidence.jsonl'))
        assert not turns
    finally:
        backend.close()
