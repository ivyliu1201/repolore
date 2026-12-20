import json
import subprocess
import sys

import pytest

import app.agent.session as agent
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
                "candidates": [], "additions": [], "layers": [], "unread": [], "impact": [], "recommendations": [], "risks": [], "verification": [],
                "features": [{"name": "Greeting", "description": "Produce a greeting", "evidence": evidence}]}


@pytest.fixture
def cli(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    revision = commit()
    backend = Backend()
    monkeypatch.setattr(agent, "CodexBackend", lambda _: backend)

    def invoke(command, *args):
        assert main([command, str(repo), *args, "--database", str(database)]) == 0
        return json.loads(capsys.readouterr().out)

    return invoke, revision, backend


def test_cli_local_index_and_explicit_confirmation(repository, cli, capsys):
    repo, database, *_ = repository
    invoke, sha, backend = cli
    summary = invoke("index")
    assert summary["commit"] == sha and summary["semantic_state"] == "pending"
    assert summary["map"] == {"status": "missing", "commit": None, "changed_features": []}
    assert "understanding" not in summary
    assert invoke("status")["map"] == summary["map"]
    for command, args in (("ask", ["Question"]), ("map", []), ("chat", [])):
        assert main([command, str(repo), *args, "--database", str(database)]) == 1
        assert str(agent.SendingNotConfirmed()) in capsys.readouterr().err
    assert not backend.calls
    assert invoke("ask", "Question", "--accept-sending")["sent"]["items"][0]["path"] == "hello.py"
    assert invoke("map")["map"]["status"] == "current"
    assert [mode for mode, _ in backend.calls] == ["chat", "overview"]


def test_index_and_status_cli(repository, cli):
    repo, database, write, commit, git = repository
    invoke, sha, backend = cli
    indexed = invoke("index", "--accept-sending")
    assert not backend.calls
    assert indexed["semantic_state"] == "pending" and indexed["parsed_files"] == 1
    result = subprocess.run([sys.executable, "-m", "app.main", "status", str(repo),
                             "--database", str(database)], capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 0, result.stderr
    status = json.loads(result.stdout)
    assert status["needs_update"] is False
    for output in (indexed, status):
        assert output["commit"] == sha and output["map"]["status"] == "missing"
        assert output["files"] == 1 and output["nodes"] >= 2
        assert output["state"] == "complete"
    assert invoke("index")["parsed_files"] == 0
    write("hello.py", "def hello():\n    return 'new'\n")
    commit()
    assert invoke("index")["parsed_files"] == 1
    git("switch", "--detach", sha)
    assert invoke("index")["parsed_files"] == 0
    assert not backend.calls


def test_map_uses_snapshot_implementations_and_rebuilds_on_request(repository, cli):
    repo, database, *_ = repository
    invoke, sha, backend = cli
    result = invoke("map", "--accept-sending")
    assert result["unread"] == []
    assert result["commit"] == sha and result["summary"] == "Greeting module."
    assert result["map"] == invoke("status")["map"] == {"status": "current", "commit": sha, "changed_features": []}
    assert result["sent"]["items"][0]["path"] == "hello.py"
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()))
    assert snapshot["semantic_state"] == "complete"
    nodes = {node["id"]: node for node in snapshot["nodes"]}
    symbols = [nodes[edge["source"]] for edge in snapshot["edges"]
               if edge["type"] == "IMPLEMENTS" and nodes[edge["target"]]["name"] == "Greeting"]
    assert symbols
    assert result["features"] == [dict(name="Greeting", description="Produce a greeting",
                                       evidence=[dict(path="hello.py", start=1, end=2)],
                                       implements=[dict(qualified=s["qualified"], location=f"{s['path']}:{s['line']}",
                                                        layer=None, side="後端")
                                                   for s in symbols])]
    assert invoke("index")["map"] == result["map"]
    assert invoke("map") == {**result, "sent": dict(items=[], chars=0, limit_reached=False)}
    assert len(backend.calls) == 1
    assert invoke("map", "--rebuild") == result
    assert [mode for mode, _ in backend.calls] == ["overview", "overview"]
    assert backend.calls[0][1] == backend.calls[1][1]


def test_map_only_requests_changed_feature(repository, cli, monkeypatch):
    _, _, write, commit, _ = repository
    invoke, _, backend = cli
    write("other.py", "def other():\n    return 2\n")
    first = commit()
    run = backend.run

    def two_features(mode, question, tools):
        answer = run(mode, question, tools)
        answer["layers"] = [dict(path="hello.py", symbol="", layer="流程", side="後端", reason="組合問候"),
                            dict(path="hello.py", symbol="hello", layer="規則", side="後端", reason="決定問候語")]
        if tools.revision == first:
            tools.read_source("other.py", 1, 2)
            answer["features"].append(dict(name="Other", description="Other result",
                                           evidence=[dict(path="other.py", start=1, end=2)]))
        return answer

    monkeypatch.setattr(backend, "run", two_features)
    original = invoke("map", "--accept-sending")
    implementation = original["features"][0]["implements"][0]
    assert (implementation["layer"], implementation["side"]) == ("規則", "後端")
    write("hello.py", "def hello():\n    return 'hi'\n")
    second = commit()
    assert invoke("status")["needs_update"] is True
    assert invoke("index")["map"] == dict(status="outdated", commit=first, changed_features=["Greeting"])
    updated = invoke("map")
    assert len(backend.calls) == 2
    changes = json.loads(backend.calls[-1][1].splitlines()[-1])
    assert [f["name"] for f in changes["affected_features"]] == ["Greeting"]
    assert changes["retained_names"] == ["Other"] and "other.py" not in backend.calls[-1][1]
    assert updated["commit"] == second and updated["map"]["status"] == "current"
    assert updated["features"] == original["features"]
    assert [item["path"] for item in updated["sent"]["items"]] == ["hello.py"]


def test_map_omitted_change_has_no_stale_implementations(repository, cli, monkeypatch):
    _, _, write, commit, _ = repository
    invoke, _, backend = cli
    original = invoke("map", "--accept-sending")
    write("hello.py", "def replacement():\n    return 'new'\n")
    commit()
    run = backend.run

    def omit_feature(mode, question, tools):
        return {**run(mode, question, tools), "features": []}

    monkeypatch.setattr(backend, "run", omit_feature)
    updated = invoke("map")
    assert updated["map"]["changed_features"] == ["Greeting"]
    assert updated["features"] == [{**original["features"][0], "implementation_changed": True, "implements": []}]


def test_question_cli_uses_evidence(repository, cli):
    _, _, write, commit, _ = repository
    invoke, first, backend = cli
    assert invoke("ask", "Explain the greeting", "--accept-sending")["commit"] == first
    write("hello.py", "def hello():\n    return 'hi'\n")
    second = commit()
    result = invoke("ask", "What changed?")
    assert result["commit"] == invoke("status")["commit"] == second
    assert result["evidence"][0]["path"] == "hello.py"
    assert result["coverage"]["semantic_state"] == "pending"
    assert result["sent"]["chars"] == len("1: def hello():\n2:     return 'hi'")
    assert [mode for mode, _ in backend.calls] == ["chat", "chat"]
    assert 'Explain the greeting' in backend.calls[-1][1] and first in backend.calls[-1][1]


def test_ask_outputs_proposed_file_and_read_anchor(cli, monkeypatch):
    invoke, _, backend = cli
    run = backend.run

    def propose(mode, question, tools):
        answer = run(mode, question, tools)
        answer["additions"] = [dict(path="test_hello.py", symbol="", reason="測試問候語",
                                    anchors=answer["claims"][0]["evidence"])]
        return answer

    monkeypatch.setattr(backend, "run", propose)
    result = invoke("ask", "新增問候語測試", "--accept-sending")
    assert result["additions"] == [dict(path="test_hello.py", symbol="", reason="測試問候語",
                                        anchors=[dict(path="hello.py", start=1, end=2)])]
    assert result["recommendations"] == []


def test_ask_repairs_invalid_candidate_once(cli, monkeypatch):
    invoke, sha, _ = cli

    class Repair(Backend):
        def run(self, mode, question, tools, **options):
            answer = super().run(mode, question, tools)
            assert mode == "chat"
            if len(self.calls) == 2:
                assert "missing.py" in question and "修改問候語" in question
            path = "missing.py" if len(self.calls) == 1 else "hello.py"
            answer["candidates"] = [dict(classification="必須修改", path=path, symbol="hello",
                                         reason="修改問候語", evidence=answer["claims"][0]["evidence"])]
            return answer

    monkeypatch.setattr(agent, "CodexBackend", Repair)
    result = invoke("ask", "修改問候語", "--accept-sending")
    assert result["commit"] == sha and result["candidates"][0]["path"] == "hello.py"
    assert [item["path"] for item in result["sent"]["items"]] == ["hello.py", "hello.py"]


def test_chat_reuses_backend_for_followup(repository, monkeypatch, capsys):
    repo, database, write, commit, _ = repository
    write("hello.py", "def hello():\n    return 'hello'\n")
    revisions = [commit()]
    created = []

    def create(_):
        created.append(Backend())
        return created[-1]

    def questions():
        yield "Introduce"
        write("hello.py", "def hello():\n    return 'new'\n")
        revisions.append(commit())
        yield "How does that function work?"
        yield "/exit"

    monkeypatch.setattr(agent, "CodexBackend", create)
    monkeypatch.setattr("builtins.input", questions().__next__)
    assert main(["chat", str(repo), "--database", str(database), "--accept-sending"]) == 0
    outputs = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [output["commit"] for output in outputs] == revisions
    assert len(created) == 1 and len(created[0].calls) == 2
    prompt = created[0].calls[1][1]
    assert 'Introduce' in prompt and 'Greeting module.' in prompt and revisions[0] in prompt
    assert 'hello.py:1-2' in prompt and outputs[1]['request'] == 'How does that function work?'


def test_cli_model_failure_reports_preserved_index(repository, cli, monkeypatch, capsys):
    repo, database, *_ = repository
    _, sha, _ = cli

    class FailedBackend(Backend):
        def run(self, *args):
            raise RuntimeError("Synthetic failure")

    monkeypatch.setattr(agent, "CodexBackend", FailedBackend)
    assert main(["map", str(repo), "--database", str(database), "--accept-sending"]) == 1
    assert "Synthetic failure" in capsys.readouterr().err
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()))
        assert snapshot["commit"] == sha
        assert snapshot["state"] == "complete" and snapshot["semantic_state"] == "failed"


@pytest.mark.parametrize("args", [
    ["overview"], ["explain", "question"], ["analyze", "question"], ["ask"], ["ask", " "],
    ["index", "question"], ["map", "question"], ["chat", "question"], ["status", "question"],
    ["index", "--rebuild"], ["ask", "question", "--rebuild"], ["chat", "--rebuild"], ["status", "--rebuild"],
])
def test_cli_rejects_invalid_arguments(args):
    with pytest.raises(SystemExit) as error:
        main([args[0], "repo", *args[1:]])
    assert error.value.code == 2
