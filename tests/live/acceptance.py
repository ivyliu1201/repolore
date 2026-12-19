"""Explicit, billable real SDK acceptance: python -m tests.live.acceptance.

Only operates on the synthetic temporary repository it creates. Not collected by pytest.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def run(questions_only=False):
    with tempfile.TemporaryDirectory(prefix="repolore-live-acceptance-") as directory:
        root = Path(directory)
        repo = root / "repo"
        repo.mkdir()
        database = root / "index.sqlite3"
        env = {**os.environ, "PYTHONUTF8": "1", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
               "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}

        def git(*args):
            return subprocess.run(["git", "-c", "core.hooksPath=" + os.devnull, "-C", str(repo), *args],
                                  env=env, check=True, capture_output=True, text=True, encoding="utf-8").stdout.strip()

        def write(path, content):
            (repo / path).write_text(content, encoding="utf-8")

        def commit():
            git("add", "--all")
            git("commit", "--quiet", "-m", "Synthetic acceptance fixture")
            return git("rev-parse", "HEAD")

        def arguments(mode, question=None):
            return [sys.executable, "-m", "app.main", mode, str(repo),
                    *([question] if question else []), "--database", str(database), "--accept-sending"]

        def command(mode, question=None):
            print("Running CLI:", mode, flush=True)
            process = subprocess.run(arguments(mode, question), env=env, capture_output=True,
                                     text=True, encoding="utf-8", timeout=210)
            assert process.returncode == 0, process.stderr
            return json.loads(process.stdout)

        def check(answer, revision):
            assert answer["commit"] == revision
            assert answer["claims"] and answer["evidence"]
            assert all(e["path"] in {"README.md", "api.py", "service.py", "test_service.py", "do_not_run.py"}
                       for e in answer["evidence"])
            assert "UNCOMMITTED_SENTINEL" not in json.dumps(answer)
            assert not (repo / "EXECUTED_SENTINEL").exists()
            print(json.dumps({"commit": revision[:12], "summary": answer["summary"],
                              "claims": answer["claims"], "candidates": answer["candidates"],
                              "additions": answer["additions"], "layers": answer["layers"], "unread": answer["unread"]},
                             ensure_ascii=False), flush=True)

        git("init", "--quiet")
        write("README.md", "# Batch status service\nA Python batch query service. api.get_batch calls service.batch_status.\n")
        write("service.py", 'def batch_status(job_id):\n    return {"id": job_id, "status": "ready"}\n')
        write("api.py", "from service import batch_status\n\ndef get_batch(job_id):\n    return batch_status(job_id)\n")
        write("test_service.py", 'from service import batch_status\n\ndef test_batch():\n    assert batch_status(1)["status"] == "ready"\n')
        write("do_not_run.py", 'from pathlib import Path\nPath("EXECUTED_SENTINEL").write_text("must not execute")\n')
        write(".env", "PASSWORD=SYNTHETIC_NOT_A_REAL_SECRET\n")
        first = commit()
        write("service.py", 'def uncommitted():\n    return "UNCOMMITTED_SENTINEL"\n')
        git("add", "service.py")
        write("untracked.py", 'UNCOMMITTED_SENTINEL = True\n')

        if questions_only:
            from app.indexer import index_repository
            index_repository(repo, database)
        else:
            indexed = command("index")
            assert indexed["state"] == "complete" and indexed["map"]["status"] == "missing"
            mapped = command("map")
            assert mapped["commit"] == first and mapped["map"]["status"] == "current"
            assert mapped["features"] and all(f["evidence"] for f in mapped["features"])
            assert "UNCOMMITTED_SENTINEL" not in json.dumps(mapped)
            assert not (repo / "EXECUTED_SENTINEL").exists()
            state = command("status")
            assert state["commit"] == first and state["needs_update"] is False
            assert command("map")["sent"]["items"] == []
            explanation = command("ask", "批次查詢狀態的入口在哪裡？請追蹤入口到服務的呼叫，附上函式名稱與來源。")
            check(explanation, first)
            assert {"api.py", "service.py"} <= {e["path"] for e in explanation["evidence"]}
        analysis = command("ask", "批次查詢結果需要增加 failure_reason 欄位，請指出需要修改的方法、實作順序及測試。")
        check(analysis, first)
        assert any(c["path"] == "service.py" and c["symbol"] == "batch_status" for c in analysis["candidates"])
        assert analysis["recommendations"] and analysis["verification"]
        assert git("diff", "--cached", "--name-only") == "service.py"

        print("Running CLI: chat with a commit change between questions", flush=True)
        process = subprocess.Popen(arguments("chat"), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
        try:
            def ask(question):
                process.stdin.write(question + "\n")
                process.stdin.flush()
                line = process.stdout.readline()
                assert line, process.stderr.read()
                return json.loads(line)
            check(ask("批次查詢的入口是哪個函式？請簡短回答並引用來源。"), first)
            check(ask("剛剛那個入口呼叫哪個服務函式？"), first)
            write("service.py", 'def batch_status(job_id):\n    return {"id": job_id, "status": "finished"}\n')
            # Keep the untracked sentinel out of the next commit.
            git("add", "service.py")
            git("commit", "--quiet", "-m", "Synthetic status update")
            second = git("rev-parse", "HEAD")
            updated = ask("目前服務回傳的 status 是什麼？請引用 return 那一行，並在摘要寫出原始值。")
            check(updated, second)
            assert "finished" in updated["summary"]
            assert updated["coverage"]["parsed_files"] == 1
            missing = ask("這個專案的線上付款與退款功能在哪裡實作？若找不到，請說明已搜尋範圍。")
            assert missing["commit"] == second and missing["candidates"] == []
            print(json.dumps({"absent_feature": missing["summary"], "claims": missing["claims"]}, ensure_ascii=False), flush=True)
            process.stdin.write("/exit\n")
            process.stdin.flush()
            process.communicate(timeout=15)
            assert process.returncode == 0
        finally:
            if process.poll() is None:
                process.terminate()
                process.communicate(timeout=15)
        final = command("status")
        assert final["commit"] == second and final["needs_update"] is False
        assert git("status", "--porcelain") == "?? untracked.py"
        print("PASS:", "ask/chat/status" if questions_only else "all Python CLI commands",
              "with SDK evidence, continuity, dirty-file isolation and automatic commit update", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--questions-only", action="store_true", help="Only repeat ask/chat/status after creating a structural fixture")
    run(parser.parse_args().questions_only)
