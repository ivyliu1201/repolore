"""Explicit real SDK acceptance for Spring and Vue: python -m tests.live.languages."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


JAVA = '''package example;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/batches")
public class BatchController {
    @GetMapping("/status")
    public BatchStatus status() { return currentStatus(); }
    private BatchStatus currentStatus() { return new BatchStatus("ready"); }
}
'''
VUE = '''<template><button @click="load">Load</button><p>{{ status }}</p></template>
<script setup lang="ts">
import { ref } from 'vue';
import { fetchStatus } from './api';
const status = ref('');
async function load() { status.value = (await fetchStatus()).status; }
</script>
'''


def run():
    with tempfile.TemporaryDirectory(prefix="repolore-live-languages-") as directory:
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
            target = repo / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        def commit():
            git("add", "--all")
            git("commit", "--quiet", "-m", "Synthetic language acceptance")
            return git("rev-parse", "HEAD")

        def command(mode, question=None):
            print("Running multilingual CLI:", mode, flush=True)
            result = subprocess.run([sys.executable, "-m", "app.main", mode, str(repo),
                                     *([question] if question else []), "--database", str(database), "--accept-sending"],
                                    env=env, capture_output=True, text=True, encoding="utf-8", timeout=210)
            assert result.returncode == 0, result.stderr
            return json.loads(result.stdout)

        def check(answer, revision):
            assert answer["commit"] == revision
            assert answer["claims"] and answer["evidence"]
            assert "UNCOMMITTED_SENTINEL" not in json.dumps(answer)
            print(json.dumps({"commit": revision[:12], "summary": answer["summary"],
                              "claims": answer["claims"], "candidates": answer["candidates"],
                              "additions": answer["additions"], "layers": answer["layers"], "unread": answer["unread"]},
                             ensure_ascii=False), flush=True)

        git("init", "--quiet")
        write("README.md", "# Batch status demo\nSpring provides GET /batches/status. Vue 3 displays its status using the TypeScript client.\n")
        write("src/BatchController.java", JAVA)
        write("src/BatchStatus.java", "package example;\npublic record BatchStatus(String status) {}\n")
        write("src/BatchControllerTest.java", '''package example;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
class BatchControllerTest {
    @Test void testStatus() { assertEquals("ready", new BatchController().status().status()); }
}
''')
        write("src/Batch.vue", VUE)
        write("src/api.ts", "import type { BatchStatus } from './types';\nexport async function fetchStatus(): Promise<BatchStatus> { return (await fetch('/batches/status')).json(); }\n")
        write("src/types.ts", "export interface BatchStatus { status: string; }\n")
        first = commit()
        write("src/BatchController.java", JAVA.replace("ready", "UNCOMMITTED_SENTINEL"))
        git("add", "src/BatchController.java")

        indexed = command("index")
        assert indexed["state"] == "complete" and indexed["map"]["status"] == "missing"
        assert {"Java", "Vue 3", "TypeScript"} <= set(indexed["languages"])
        mapped = command("map")
        assert mapped["commit"] == first and mapped["map"]["status"] == "current"
        assert mapped["features"] and all(f["evidence"] for f in mapped["features"])
        assert "UNCOMMITTED_SENTINEL" not in json.dumps(mapped)
        explanation = command("ask", "請說明 Vue 按鈕到 HTTP 請求，以及 Spring 路由到方法的流程，引用原始碼並區分靜態事實與推論。")
        check(explanation, first)
        assert {"src/Batch.vue", "src/api.ts", "src/BatchController.java"} <= {e["path"] for e in explanation["evidence"]}
        analysis = command("ask", "批次狀態回應要新增 failureReason 並在 Vue 頁面顯示，請找出 Java、TypeScript 與 Vue 的候選修改位置和測試。")
        check(analysis, first)
        assert {"src/BatchStatus.java", "src/Batch.vue", "src/types.ts"} <= {c["path"] for c in analysis["candidates"]}
        assert analysis["verification"]

        write("src/BatchController.java", JAVA.replace("ready", "finished"))
        git("mv", "src/api.ts", "src/http.ts")
        write("src/Batch.vue", VUE.replace("'./api'", "'./http'"))
        second = commit()
        updated = command("ask", "目前 Spring 回傳的狀態值與 Vue 匯入的請求檔案是什麼？請在摘要寫出原始值與路徑，並引用來源。")
        check(updated, second)
        assert "finished" in updated["summary"] and "http" in updated["summary"]
        assert updated["coverage"]["parsed_files"] == 3
        assert not any(e["path"] == "src/api.ts" for e in updated["evidence"])
        state = command("status")
        assert state["commit"] == second and not state["needs_update"]
        assert git("status", "--porcelain") == ""
        print("PASS: Spring/Vue real CLI, citations, impact analysis, changed source and renamed imports", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    run()
