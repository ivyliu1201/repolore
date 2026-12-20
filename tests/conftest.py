import os
from pathlib import Path
import subprocess
import tempfile

import pytest


@pytest.fixture
def repository():
    # All mutating Git operations are restricted to this owned temporary fixture.
    with tempfile.TemporaryDirectory(prefix="repolore-test-") as directory:
        root = Path(directory)
        repo = root / "repo"
        repo.mkdir()
        env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
               "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}

        def git(*args):
            result = subprocess.run(["git", "-c", "core.hooksPath=" + os.devnull,
                                     "-C", str(repo), *args], env=env, capture_output=True,
                                    text=True, encoding="utf-8", check=True)
            return result.stdout.strip()

        def write(path, content):
            target = repo / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        def commit():
            git("add", "--all")
            git("commit", "--quiet", "-m", "Synthetic fixture")
            return git("rev-parse", "HEAD")

        git("init", "--quiet")
        yield repo, root / "index.sqlite3", write, commit, git


@pytest.fixture
def sdk_backend(monkeypatch, tmp_path):
    """Exercise the real backend and SDK result collector without a Codex process."""
    monkeypatch.setenv('REPOLORE_REASONING_EFFORT', '')
    import json
    from types import SimpleNamespace as NS
    import openai_codex
    import openai_codex.client
    from app.agent.codex_backend import CodexBackend
    from app.agent.runtime_policy import ENABLED_TOOLS
    from tests.support.fake_backend import Backend, sdk_turn

    class Client:
        def __init__(self, config): pass
        def start(self): pass
        def initialize(self): pass
        def close(self): pass

        def request(self, method, params, **kwargs):
            if method == 'thread/unsubscribe':
                assert params['threadId'] == backend.starts[-1]
                return NS()
            if method == 'thread/start':
                assert 'threadId' not in params
                backend.starts.append(f'thread-{len(backend.starts) + 1}')
                return NS(sandbox=NS(root=NS(type='readOnly')), approval_policy=NS(root='never'),
                          instruction_sources=[], model='synthetic', thread=NS(id=backend.starts[-1]))
            assert method == 'mcpServerStatus/list'
            return NS(data=[NS(name='repolore', tools=dict.fromkeys(ENABLED_TOOLS))], next_cursor=None)

    class Thread:
        def __init__(self, client, id):
            self.id = id

        def turn(self, prompt, **options):
            question = json.loads(prompt)['question']
            backend.turns.append((self.id, question))
            if isinstance(backend.failure, Exception):
                raise backend.failure
            if backend.failure:
                return sdk_turn(error=dict(message='private SDK details', codexErrorInfo=backend.failure))
            return sdk_turn(json.dumps(backend.respond('chat', question, backend.tools)))

    class RecordedBackend(CodexBackend):
        def run(self, mode, question, tools, **options):
            self.tools = tools
            return super().run(mode, question, tools, **options)

    monkeypatch.setattr(openai_codex.client, 'CodexClient', Client)
    monkeypatch.setattr(openai_codex, 'Thread', Thread)
    backend = RecordedBackend(tmp_path)
    backend.catalog = [{'id': 'synthetic', 'supported_reasoning_efforts': ['low', 'medium', 'high']}]
    backend.turns = []
    backend.starts = []
    backend.failure = None
    backend.respond = Backend().run
    return backend

