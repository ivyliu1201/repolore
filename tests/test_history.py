import asyncio
import json
import subprocess
import sys

import pytest

from app.agent.validation import validate_answer
from app.indexer import index_repository
from app.source_tools import SourceTools
from app.storage import Storage


def indexed_tools(repository, log=None):
    repo, database, _, _, git = repository
    revision = git("rev-parse", "HEAD")
    index_repository(repo, database, revision)
    return SourceTools(repo, database, revision, log)


def answer_for(revision):
    return {"commit": revision, "summary": "說明", "claims": [], "candidates": [], "additions": [], "layers": [], "unread": [], "followups": [], "impact": [],
            "recommendations": [], "risks": [], "verification": [], "features": []}


def test_history_receipts_separate_snapshot_and_target(repository, tmp_path):
    from app.agent.disclosure import read_receipts, sent_items

    _, _, write, commit, _ = repository
    write('service.py', 'x = 1\ny = 2\n')
    write('other.py', 'z = 3\n')
    first = commit()
    write('service.py', 'x = 1\ny = 4\n')
    second = commit()
    log = tmp_path / 'receipts.jsonl'
    tools = indexed_tools(repository, log)
    segments = tools.blame('service.py', 1, 2)['segments']
    details = [tools.commit_info(first), tools.commit_info(second, 'other.py')]
    sent = [len(item['message']) + len(item['diff']) for item in details]
    expected = [
        dict(kind='history', tool='blame', target=first, path='service.py', start=1, end=1),
        dict(kind='history', tool='blame', target=second, path='service.py', start=2, end=2),
        dict(kind='history', tool='commit_info', target=first, path='other.py'),
        dict(kind='history', tool='commit_info', target=first, path='service.py'),
        dict(kind='history', tool='commit_info', target=second, path=None)]
    receipts = read_receipts(log)
    chars = [len(segments[0]['summary']), len(segments[1]['summary']), sent[0], 0, sent[1]]
    assert receipts == [dict(item, commit=second, chars=size) for item, size in zip(expected, chars)]
    assert sent_items(receipts) == {'items': expected, 'chars': sum(chars), 'limit_reached': False}
    assert tools.session_evidence() == ([], {first, second})


def test_pinned_blame_and_ancestor_details(repository):
    _, _, write, commit, git = repository
    write("service.py", "a = 1\nb = 2\nc = 3\n")
    write("other", "other content\n")
    first = commit()
    write("service.py", "a = 1\nb = 2\nc = 4\n")
    git("commit", "-am", "Change final value", "-m", "Keep the first two defaults.")
    tools = indexed_tools(repository)
    second = tools.revision
    write("service.py", "newer = True\n")
    newer = commit()

    def date(sha):
        return git("show", "-s", "--format=%cI", sha)

    blame = tools.blame("service.py", 1, 3)
    assert blame == {"commit": second, "path": "service.py", "start": 1, "end": 3, "segments": [
        {"start": 1, "end": 2, "commit": first, "date": date(first), "summary": "Synthetic fixture"},
        {"start": 3, "end": 3, "commit": second, "date": date(second), "summary": "Change final value"}]}
    info = tools.commit_info(first.upper(), "service.py")
    assert info["commit"] == second and info["target"] == first and info["date"] == date(first)
    assert info["paths"] == [{"status": "A", "path": "other"}, {"status": "A", "path": "service.py"}]
    assert "+a = 1" in info["diff"] and "other" not in info["diff"]
    assert info["excluded_paths"] == 0 and not info["truncated"]
    assert tools.commit_info(second)["message"] == "Change final value\n\nKeep the first two defaults."
    assert "Fixture" not in str(info) and "fixture@example.invalid" not in str(info)
    for bad in [first[:12], first + "0", "x" * 40, "0" * 40, git("rev-parse", "HEAD:service.py"), "HEAD", newer]:
        with pytest.raises(ValueError):
            tools.commit_info(bad)


def test_blame_rejects_unindexed_paths_and_invalid_ranges(repository):
    _, _, write, commit, _ = repository
    write("file", "ok\n" * 201)
    write(".env", "excluded")
    write("large", "a" * 1_000_001)
    commit()
    write("untracked", "local")
    tools = indexed_tools(repository)
    for path in (".env", "large", "untracked", "/file", "../x", "./file", "x\\file", "x:file"):
        with pytest.raises(ValueError):
            tools.blame(path, 1, 1)
    for start, end in [(0, 1), (3, 2), (200, 202), (1, 201)]:
        with pytest.raises(ValueError):
            tools.blame("file", start, end)
    assert tools.blame("file", 2, 201)["segments"][0]["end"] == 201


def test_history_exclusions_and_redaction(repository):
    _, _, write, commit, git = repository
    write(".env", "hidden value\n")
    write("id_rsa", "hidden key\n")
    write("visible", "public\n")
    first = commit()
    write("future", "later excluded\n")
    write("visible", 'public\napi_key = "example_value"\n')
    git("add", "--all")
    git("commit", "-m", 'api_key = "example_value"', "-m", "Safe explanation")
    middle = git("rev-parse", "HEAD")
    write("future", 'password = "example_value"\n')
    write("visible", "public\n")
    commit()
    tools = indexed_tools(repository)
    info = tools.commit_info(first)
    assert info["paths"] == [{"status": "A", "path": "visible"}] and info["excluded_paths"] == 2
    assert "hidden" not in str(info) and ".env" not in str(info) and "id_rsa" not in str(info)
    info = tools.commit_info(middle)
    assert "future" not in str(info) and "later excluded" not in str(info) and info["excluded_paths"] == 1
    assert info["message"] == "[已遮蔽]\n\nSafe explanation"
    for item in (info, tools.commit_info(tools.revision)):
        assert "[已遮蔽]" in item["diff"] and "public" in item["diff"] and "example_value" not in str(item)
    for path in (".env", "id_rsa", "future"):
        with pytest.raises(ValueError):
            tools.commit_info(first, path)


def test_merge_rename_and_deleted_paths(repository):
    _, _, write, commit, git = repository
    write("old file", "original\n")
    commit()
    branch = git("branch", "--show-current")
    git("switch", "-c", "topic")
    git("mv", "old file", "new file")
    rename = commit()
    git("switch", branch)
    write("main", "main only\n")
    commit()
    with pytest.raises(ValueError):
        indexed_tools(repository).commit_info(rename)
    git("merge", "--no-ff", "topic", "-m", "Merge change")
    merge = git("rev-parse", "HEAD")
    git("rm", "new file")
    deletion = commit()
    tools = indexed_tools(repository)
    for target in (merge, rename):
        info = tools.commit_info(target)
        assert info["paths"] == [{"status": "R", "path": "new file", "old_path": "old file"}]
        assert "rename from old file" in info["diff"] and "main only" not in info["diff"]
    assert "-original" in tools.commit_info(deletion, "new file")["diff"]


def test_rename_and_directory_do_not_expose_excluded_names(repository):
    _, _, write, commit, git = repository
    write("plain", "previous file\n")
    write(".env", "renamed content\n")
    commit()
    git("rm", "plain")
    git("mv", ".env", "renamed")
    write("plain/id_rsa", "excluded value\n")
    sha = commit()
    tools = indexed_tools(repository)
    for path in (None, "plain"):
        info = tools.commit_info(sha, path)
        assert info["excluded_paths"] == 2
        assert "previous file" in info["diff"]
        assert ".env" not in str(info) and "id_rsa" not in str(info) and "excluded value" not in str(info)


def test_limits_and_masked_blame(repository):
    _, _, write, commit, git = repository
    write("lines", "example\n" * 350)
    git("add", "--all")
    git("commit", "-m", 'api_key = "example_value"')
    first = git("rev-parse", "HEAD")
    write("wide", "w" * 17000)
    wide = commit()
    write("title", "title\n")
    git("add", "--all")
    git("commit", "-m", "t" * 4010)
    tools = indexed_tools(repository)
    assert tools.blame("lines")["segments"][0]["summary"] == "[已遮蔽]"
    assert tools.blame("title", 1, 1)["segments"][0]["summary"] == "t" * 200
    info = tools.commit_info(tools.revision)
    assert info["truncated"] and info["message"] == "t" * 4000
    info = tools.commit_info(first)
    assert info["truncated"] and len(info["diff"].splitlines()) == 300
    info = tools.commit_info(wide)
    assert info["truncated"] and len(info["diff"]) == 16000


def test_paths_limit_preserves_specific_diff(repository):
    _, _, write, commit, git = repository
    for n in range(201):
        write(f"f{n:03}", f"unique-{n}\n")
    first = commit()
    git("rm", "-q", "--", "f*")
    commit()
    tools = indexed_tools(repository)
    info = tools.commit_info(first, "f200")
    assert info["truncated"] and len(info["paths"]) == 200
    assert "+unique-200" in info["diff"] and "unique-199" not in info["diff"]


@pytest.mark.parametrize("driver", ["diff.external", "diff.probe.textconv", "diff.probe.command"])
def test_git_external_programs_are_disabled(repository, driver):
    repo, _, write, commit, git = repository
    write(".gitattributes", "*.txt diff=probe\n")
    write("file.txt", "one\n")
    commit()
    write("file.txt", "two\n")
    target = commit()
    tools = indexed_tools(repository)
    marker = repo / "called"
    write("probe.sh", "echo called > called\n")
    git("config", driver, "sh probe.sh")
    git("config", "log.showSignature", "true")
    assert tools.blame("file.txt", 1, 1)["segments"][0]["commit"] == target
    assert "+two" in tools.commit_info(target)["diff"]
    assert not marker.exists()


def test_failed_history_query_writes_no_evidence(repository, tmp_path, monkeypatch):
    _, _, write, commit, _ = repository
    write("file", "sample\n")
    target = commit()
    log = tmp_path / "evidence.jsonl"
    tools = indexed_tools(repository, log)

    run = subprocess.run

    def time_out_diff(command, **kwargs):
        if "--patch" in command:
            raise subprocess.TimeoutExpired(command + ["private-path"], 30)
        return run(command, **kwargs)

    monkeypatch.setattr(subprocess, "run", time_out_diff)
    with pytest.raises(RuntimeError, match="Git 讀取失敗") as error:
        tools.commit_info(target)
    assert "private-path" not in str(error.value)
    assert not log.exists() and not tools.history_commits


def test_explanation_and_progress_count_only_reads(repository):
    from contextlib import closing
    from app.agent.progress import QuestionProgress, question_progress
    from app.agent.session import AgentSession

    repo, database, write, _, git = repository
    write("service.py", "value = 1\n")
    write("other", "other\n")
    git("add", "--all")
    git("commit", "-m", "Initial", "-m", "Signed-off-by: Fixture <fixture@example.invalid>")
    target = git("rev-parse", "HEAD")
    index_repository(repo, database)

    class Backend:
        def run(self, mode, question, tools):
            tools.read_source("service.py", 1, 1)
            info = tools.commit_info(target)
            assert info["message"] == "Initial\n\n[已遮蔽]"
            message = {"id": "question", "updated_at": "attempt", "commit": target, "status": "pending"}
            assert question_progress(database, message) == dict(
                stage="model", files_read=1, ranges_read=1, limit=tools.send_limit,
                chars=len("1: value = 1") + len(info["message"]) + len(info["diff"]),
                latest=dict(kind="read", path="service.py", start=1, end=1))
            return answer_for(target)

    with Storage(database) as store:
        store.confirm_sending(str(repo.resolve()))
    with closing(AgentSession(repo, database, Backend())) as session:
        session.ask("explain", "Explain", progress=QuestionProgress(database, "question", "attempt"))
        assert session.analysis_paths == {"service.py"}


def test_commit_references_are_checked_in_all_answer_fields(repository):
    _, _, write, commit, _ = repository
    write("file", "value\n")
    first = commit()
    write("other", "value\n")
    second = commit()
    tools = indexed_tools(repository)
    tools.blame("file", 1, 1)
    answer = answer_for(second)
    answer["summary"] = f"參見 commit:{first[:12]}、commit:{first[:7].upper()} 和 commit:{first}"
    assert validate_answer(answer, tools) == answer
    error = "模型引用了未查證的 commit"
    for key in ("summary", "claims", "candidates", "additions", "recommendations", "risks", "impact", "verification"):
        bad = "commit:deadbeef1234"
        value = {"summary": answer["summary"] + " " + bad, "claims": [{"text": bad}],
                 "candidates": [{"reason": bad}],
                 "additions": [dict(path="new.py", symbol="", reason=bad, anchors=[])]}.get(key, [bad])
        with pytest.raises(ValueError, match=error):
            validate_answer({**answer, key: value}, tools)
    answer["summary"] = "commit:" + second[:12]
    with pytest.raises(ValueError, match=error):
        validate_answer(answer, tools)
    tools.commit_info(second)
    assert validate_answer(answer, tools) == answer


def test_mcp_history_and_legacy_read_evidence(repository, tmp_path):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    repo, database, write, commit, _ = repository
    write("file", "one\ntwo\n")
    first = commit()
    write("other", "change\n")
    second = commit()
    log = tmp_path / "evidence.jsonl"
    tools = indexed_tools(repository, log)
    evidence = {"path": "file", "start": 1, "end": 1}
    log.write_text(json.dumps({"commit": second, **evidence}) + "\n", encoding="utf-8")
    answer = answer_for(second)
    answer["claims"] = [{"text": "已讀", "status": "Verified", "evidence": [evidence]}]
    assert validate_answer(answer, tools) == answer

    async def exercise():
        params = StdioServerParameters(command=sys.executable, args=[
            "-m", "app.tools", str(repo), str(database), second, "--evidence-log", str(log)])
        async with stdio_client(params) as streams:
            async with ClientSession(*streams) as session:
                await session.initialize()
                registered = (await session.list_tools()).tools
                assert {item.name for item in registered} == {
                    "index_status", "list_files", "search_symbols", "read_source", "search_source",
                    "dependencies", "blame", "commit_info"}
                assert all(item.annotations.read_only_hint for item in registered)
                result = await session.call_tool("blame", {"path": "file", "start": 1, "end": 2})
                assert not result.is_error and first in str(result)
                result = await session.call_tool("commit_info", {"commit": second})
                assert not result.is_error and "+change" in str(result)

    asyncio.run(exercise())
    answer["summary"] = f"commit:{first[:12]} 和 commit:{second[:12]}"
    assert validate_answer(answer, tools) == answer
    evidence["end"] = 2
    with pytest.raises(ValueError, match="尚未讀取"):
        validate_answer(answer, tools)
    assert tools.session_evidence()[1] == {first, second}
