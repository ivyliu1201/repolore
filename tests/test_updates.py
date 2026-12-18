import pytest

import app.indexer as indexer
from app.agent.session import AgentSession
from app.indexer import index_repository
from app.storage import Storage
from app.source_tools import SourceTools


def test_committed_safe_document_does_not_release_excluded_source(repository):
    from app.agent.validation import reading_context
    repo, database, write, commit, _ = repository
    write('service.py', 'def save():\n    return True\n')
    # Synthetic value deliberately matches the existing policy, never a real secret.
    write('.env', 'PASSWORD=synthetic-test-value\n')
    first = commit()
    before = index_repository(repo, database)
    write('flow.md', '使用者先確認，再保存。畫面實作尚待查證。\n')
    assert index_repository(repo, database)['excluded'] == before['excluded']
    with pytest.raises(ValueError):
        SourceTools(repo, database, first).read_source('flow.md')
    second = commit()
    after = index_repository(repo, database)
    assert after['excluded'] == before['excluded']
    tools = SourceTools(repo, database, second)
    tools.read_source('flow.md', 1, 1)
    answer = {'claims': [{'text': '流程／先確認再保存（文件記載）', 'status': 'Verified',
                          'evidence': [{'path': 'flow.md', 'start': 1, 'end': 1}]}]}
    assert reading_context(answer, tools.snapshot)['claims'][0]['kind'] == 'document'
    with pytest.raises(ValueError):
        tools.read_source('.env')


def test_unchanged_commit_does_not_reparse(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write("one.py", "def one():\n    return 1\n")
    commit()
    index_repository(repo, database)
    parsed = []
    original = indexer.parse_file
    def track(path, text):
        parsed.append(path)
        return original(path, text)
    monkeypatch.setattr(indexer, "parse_file", track)
    result = index_repository(repo, database)
    assert parsed == []
    assert result["parsed_files"] == 0


def test_incremental_change_revalidates_unchanged_callers(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write("service.py", "def get_status():\n    return 1\n")
    write("entry.py", "from service import get_status\ndef handle():\n    return get_status()\n")
    old = commit()
    index_repository(repo, database)
    write("service.py", "def renamed_status():\n    return 2\n")
    new = commit()
    parsed = []
    original = indexer.parse_file
    def track(path, text):
        parsed.append(path)
        return original(path, text)
    monkeypatch.setattr(indexer, "parse_file", track)
    index_repository(repo, database)
    assert parsed == ["service.py"]
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), new)
        assert not any(e["type"] == "CALLS" for e in snapshot["edges"])
        assert all(n["commit"] == new for n in snapshot["nodes"])
    # A running query remains able to read its pinned commit after a newer index exists.
    assert "get_status" in SourceTools(repo, database, old).read_source("service.py", 1, 2)["text"]


def test_commit_rename_and_delete_remove_old_paths(repository):
    repo, database, write, commit, git = repository
    write("old.py", "def feature():\n    return 1\n")
    write("removed.py", "def removed():\n    return 0\n")
    commit()
    index_repository(repo, database)
    git("mv", "old.py", "new.py")
    git("rm", "removed.py")
    sha = commit()
    index_repository(repo, database)
    tools = SourceTools(repo, database, sha)
    assert tools.files()["files"] == ["new.py"]
    with pytest.raises(ValueError):
        tools.read_source("old.py")


def test_failed_update_preserves_last_valid_snapshot(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write("ok.py", "x = 1\n")
    old = commit()
    index_repository(repo, database)
    write("ok.py", "x = 2\n")
    commit()
    def fail(path, text):
        raise RuntimeError("Synthetic interrupted update")
    monkeypatch.setattr(indexer, "parse_file", fail)
    with pytest.raises(RuntimeError):
        index_repository(repo, database)
    with Storage(database) as store:
        assert store.snapshot(str(repo.resolve()))["commit"] == old


def source_answer(tools):
    source = tools.read_source("service.py", 1, 2)
    return {"commit": tools.revision, "summary": source["text"],
            "claims": [{"text": source["text"], "status": "Verified", "evidence": [
                {"path": "service.py", "start": 1, "end": 2}]}],
            "candidates": [], "additions": [], "layers": [], "unread": [], "impact": [], "recommendations": [], "risks": [], "verification": [], "features": []}


def test_questions_update_and_can_return_to_an_older_commit(repository):
    from app.graph import add_features
    repo, database, write, commit, git = repository
    write("service.py", "def status():\n    return 'old'\n")
    old = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()))
        add_features(snapshot, [{"name": "Old feature", "description": "Old behavior", "evidence": [
            {"path": "service.py", "start": 1, "end": 2}]}])
        store.save(snapshot)
    write("service.py", "def status():\n    return 'new'\n")
    new = commit()
    class Backend:
        def run(self, mode, question, tools):
            if tools.revision == new:
                assert not any(n["type"] == "Feature" for n in tools.snapshot["nodes"])
            return source_answer(tools)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    session = AgentSession(repo, database, Backend())
    try:
        first = session.ask("explain", "What does status return?")
        assert first["commit"] == new and "'new'" in first["summary"]
        git("checkout", "--detach", old)
        second = session.ask("explain", "And now?")
        assert second["commit"] == old and "'old'" in second["summary"]
    finally:
        session.close()


def test_inflight_answer_does_not_replace_a_newer_index(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def status():\n    return 'old'\n")
    old = commit()
    index_repository(repo, database)
    revisions = []
    class Backend:
        def run(self, mode, question, tools):
            if not revisions:
                write("service.py", "def status():\n    return 'new'\n")
                revisions.append(commit())
                index_repository(repo, database)
            return source_answer(tools)
    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    session = AgentSession(repo, database, Backend())
    try:
        answer = session.ask("explain", "Explain")
        assert answer["commit"] == old and "'old'" in answer["summary"]
        with Storage(database) as store:
            assert store.snapshot(str(repo.resolve()))["commit"] == revisions[0]
        following = session.ask("explain", "Explain again")
        assert following["commit"] == revisions[0] and "'new'" in following["summary"]
    finally:
        session.close()


def test_partial_same_parser_reuses_errors_and_explicit_retry_rebuilds(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('broken.py', 'def broken(\n')
    commit()
    first = index_repository(repo, database)
    original = indexer.parse_file
    calls = []
    def track(path, text):
        calls.append(path)
        return original(path, text)
    monkeypatch.setattr(indexer, 'parse_file', track)
    second = index_repository(repo, database)
    assert calls == []
    assert second['errors'] == first['errors'] and second['state'] == 'partial'
    index_repository(repo, database, retry=True)
    assert calls == ['broken.py']
