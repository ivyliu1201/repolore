import json
import subprocess
import sys

import pytest

import app.agent.session as agent
from app.indexer import index_repository
from app.main import main
from app.storage import Storage


class Backend:
    def __init__(self, *args):
        self.calls = []

    def run(self, mode, question, tools):
        self.calls.append((mode, question))
        tools.read_source("hello.py", 1, 2)
        evidence = [{"path": "hello.py", "start": 1, "end": 2}]
        return {"commit": tools.revision, "summary": "Greeting module.",
                "claims": [{"text": "Returns hello.", "status": "Verified", "evidence": evidence}],
                "candidates": [], "impact": [], "recommendations": [], "risks": [], "verification": [],
                "features": [{"name": "Greeting", "description": "Produce a greeting", "evidence": evidence}]}


def test_cli_local_index_and_explicit_confirmation(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write('hello.py', "def hello():\n    return 'hello'\n")
    sha = commit()
    backend = Backend()
    monkeypatch.setattr(agent, 'CodexBackend', lambda _: backend)
    options = ['--database', str(database)]
    assert main(['index', str(repo), *options]) == 0
    output = capsys.readouterr()
    assert '--accept-sending' in output.err
    summary = json.loads(output.out)
    assert summary['commit'] == sha and summary['semantic_state'] == 'pending'
    assert 'understanding' not in summary
    for mode in ('analyze', 'explain', 'overview', 'chat'):
        question = ['Question'] if mode in ('analyze', 'explain') else []
        assert main([mode, str(repo), *question, *options]) == 1
        assert '此專案尚未確認送出告知' in capsys.readouterr().err
    assert not backend.calls
    assert main(['analyze', str(repo), 'Question', *options, '--accept-sending']) == 0
    assert json.loads(capsys.readouterr().out)['sent']['items'][0]['path'] == 'hello.py'
    assert main(['overview', str(repo), *options]) == 0
    assert [mode for mode, _ in backend.calls] == ['analyze', 'overview']


def test_index_and_status_cli(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    sha = commit()
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    monkeypatch.setattr(agent, "CodexBackend", Backend)
    assert main(["index", str(repo), "--database", str(database)]) == 0
    indexed = json.loads(capsys.readouterr().out)
    assert indexed["semantic_state"] == "complete"
    assert indexed["understanding"]["features"][0]["name"] == "Greeting"
    result = subprocess.run([sys.executable, "-m", "app.main", "status", str(repo),
                             "--database", str(database)], capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 0, result.stderr
    for output in (indexed, json.loads(result.stdout)):
        assert output["commit"] == sha
        assert output["files"] == 1 and output["nodes"] >= 2
        assert output["state"] == "complete"


@pytest.mark.parametrize("mode", ["overview", "explain", "analyze"])
def test_question_cli_uses_evidence(repository, monkeypatch, capsys, mode):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    backend = Backend()
    monkeypatch.setattr(agent, "CodexBackend", lambda _: backend)
    arguments = [mode, str(repo), "--database", str(database)]
    if mode != "overview":
        arguments.insert(2, "Explain the greeting")
    assert main(arguments) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["commit"] == sha
    assert result["evidence"][0]["path"] == "hello.py"
    assert result["coverage"]["semantic_state"] == ("complete" if mode == 'overview' else 'pending')
    assert backend.calls[0][0] == mode


def test_chat_reuses_backend_for_followup(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    commit()
    index_repository(repo, database)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    backend = Backend()
    created = []
    def create(_):
        created.append(backend)
        return backend
    questions = iter(["Introduce", "How does that function work?", "/exit"])
    monkeypatch.setattr(agent, "CodexBackend", create)
    monkeypatch.setattr("builtins.input", lambda: next(questions))
    assert main(["chat", str(repo), "--database", str(database)]) == 0
    outputs = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len(outputs) == 2 and len(created) == 1
    assert len(backend.calls) == 2


def test_cli_model_failure_reports_preserved_index(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    sha = commit()
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    class FailedBackend(Backend):
        def run(self, *args):
            raise RuntimeError("Synthetic failure")
    monkeypatch.setattr(agent, "CodexBackend", FailedBackend)
    assert main(["index", str(repo), "--database", str(database)]) == 1
    assert capsys.readouterr().err
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()))
        assert snapshot["commit"] == sha
        assert snapshot["state"] == "complete" and snapshot["semantic_state"] == "failed"

