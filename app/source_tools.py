"""Read bounded evidence from one committed Git snapshot for chat, tools and the UI."""
from functools import cached_property
import json
from pathlib import Path, PurePosixPath
import re
import subprocess

from app.graph import related
from app.indexer import status_summary
from app.repository import Repository, validate_database
from app.source_policy import excluded_path, sensitive
from app.storage import Storage


def _redact_line(line, *, diff=False):
    content = line
    if diff and line.startswith(("+", "-", " ")):
        content = line[1:]
    elif diff and line.startswith("@@ "):
        content = line.partition(" @@ ")[2]
    if sensitive(content) or re.match(r"\s*(?:co-authored-by|signed-off-by|author):", content, re.I):
        return "[已遮蔽]" + ("\n" if line.endswith("\n") else "")
    return line


class SourceTools:
    def __init__(self, repository, database, revision, evidence_log=None):
        self.repository = Repository(repository)
        validate_database(self.repository.root, database)
        self.database = database
        self.revision = revision
        self.evidence_log = Path(evidence_log) if evidence_log else None
        self.read_ranges = []
        self.history_commits = set()
        with Storage(database) as store:
            self.snapshot = store.snapshot(str(self.repository.root), revision)
        if self.snapshot is None:
            raise ValueError("指定 commit 尚未建立索引")

    def status(self):
        return status_summary(self.snapshot)

    def files(self, offset=0, limit=100):
        paths = sorted(self.snapshot["files"])
        offset, limit = max(offset, 0), min(max(limit, 1), 100)
        return {"commit": self.revision, "files": paths[offset:offset + limit], "total": len(paths),
                "next_offset": offset + limit if offset + limit < len(paths) else None}

    def search(self, query, limit=20):
        with Storage(self.database) as store:
            result = store.search(str(self.repository.root), self.revision, query, limit)
        return {"commit": self.revision, "results": result, "scope": "indexed names, paths and descriptions"}

    def _source_entry(self, path):
        if (path not in self.snapshot["files"] or PurePosixPath(path).is_absolute()
                or any(part in {".", ".."} for part in path.split("/")) or "\\" in path or ":" in path):
            raise ValueError("路徑不在允許的 commit 內容範圍內")
        return self.snapshot["files"][path]

    def read_source(self, path, start=1, end=100):
        entry = self._source_entry(path)
        if start < 1 or end < start:
            raise ValueError("Invalid line range")
        text = self.repository.read_entry(path, {"blob": entry["blob"], "size": entry["size"]})
        lines = text.splitlines()
        end = min(end, start + 199, len(lines))
        if start > len(lines):
            raise ValueError("Line range exceeds file")
        selected, chars = [], 0
        for line in lines[start - 1:end]:
            if chars + len(line) > 16000:
                break
            selected.append(line)
            chars += len(line)
        if not selected:
            raise ValueError("Line exceeds tool output limit")
        result = {"commit": self.revision, "path": path, "start": start, "end": start + len(selected) - 1,
                  "text": "\n".join(selected), "status": "Verified"}
        receipt = {k: result[k] for k in ("commit", "path", "start", "end")}
        self._log_evidence([receipt])
        self.read_ranges.append(receipt)
        return result

    def _log_evidence(self, receipts):
        if self.evidence_log:
            with self.evidence_log.open("a", encoding="utf-8") as log:
                log.writelines(json.dumps(item) + "\n" for item in receipts)

    def _record_history(self, commits):
        commits = dict.fromkeys(commits)
        self._log_evidence({"kind": "history", "commit": commit} for commit in commits)
        self.history_commits.update(commits)

    def session_evidence(self):
        """Include receipts from the separate stdio MCP process."""
        reads, commits = list(self.read_ranges), self.history_commits.copy()
        if self.evidence_log and self.evidence_log.exists():
            with self.evidence_log.open(encoding="utf-8") as log:
                for line in log:
                    if not line.strip():
                        continue
                    item = json.loads(line)
                    if item.get("kind") == "history":
                        commits.add(item["commit"])
                    else:
                        reads.append(item)
        return reads, commits

    def blame(self, path, start=1, end=100):
        entry = self._source_entry(path)
        if (type(start) is not int or type(end) is not int or not 1 <= start <= end <= entry["line_count"]
                or end - start >= 200):
            raise ValueError("Invalid line range")
        segments = []
        for line in self.repository.blame_lines(self.revision, path, start, end):
            if segments and segments[-1]["commit"] == line["commit"]:
                segments[-1]["end"] = line["line"]
            else:
                segments.append({"start": line["line"], "end": line["line"], "commit": line["commit"],
                                 "date": line["date"], "summary": _redact_line(line["summary"])[:200]})
        self._record_history(segment["commit"] for segment in segments)
        return {"commit": self.revision, "path": path, "start": start, "end": end, "segments": segments}

    @cached_property
    def _tree_paths(self):
        return self.repository.tree_paths(self.revision)

    def history_path_allowed(self, path):
        return not excluded_path(path) and (path in self.snapshot["files"] or path not in self._tree_paths)

    def commit_info(self, commit, path=None):
        if (not isinstance(commit, str) or not re.fullmatch(r"(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})", commit)
                or len(commit) != len(self.revision)):
            raise ValueError("Invalid commit identifier")
        target = commit.lower()
        if not self.repository.is_ancestor(target, self.revision):
            raise ValueError("指定 commit 不在固定版本的歷史內")
        if path is not None and not self.history_path_allowed(path):
            raise ValueError("路徑不在允許的 commit 內容範圍內")

        details = self.repository.commit_details(target)
        message = "".join(_redact_line(line) for line in details["message"].splitlines(keepends=True))
        allowed, excluded, diff_paths = [], set(), set()
        for change in details["paths"]:
            names = {change["path"]}
            if "old_path" in change:
                names.add(change["old_path"])
            blocked = {name for name in names if not self.history_path_allowed(name)}
            if blocked:
                excluded.update(blocked)
                continue
            allowed.append(change)
            if path is None and len(allowed) <= 200:
                diff_paths.update(names)
            elif path in names:
                diff_paths.add(path)

        diff = self.repository.commit_diff(target, diff_paths, details["paths"])
        lines = diff.splitlines(keepends=True)
        diff = "".join(_redact_line(line, diff=True) for line in lines[:300])
        truncated = len(message) > 4000 or len(allowed) > 200 or len(lines) > 300 or len(diff) > 16000
        self._record_history([target])
        return {"commit": self.revision, "target": target, "date": details["date"], "message": message[:4000],
                "paths": allowed[:200], "excluded_paths": len(excluded), "diff": diff[:16000], "truncated": truncated}

    def dependencies(self, symbol_id, direction="both", depth=1):
        return {"commit": self.revision, **related(self.snapshot, symbol_id, direction, depth)}

    def search_source(self, query, limit=20):
        """Use ripgrep on filtered Git blob input, never the working tree."""
        if not query.strip():
            raise ValueError("Search text is required")
        matches = []
        for path, entry in self.snapshot["files"].items():
            text = self.repository.read_entry(path, {"blob": entry["blob"], "size": entry["size"]})
            result = subprocess.run(["rg", "--no-config", "--fixed-strings", "--ignore-case", "--line-number", "--no-heading",
                                     "--color", "never", "--", query, "-"], input=text.encode("utf-8"),
                                    capture_output=True, timeout=15)
            if result.returncode not in (0, 1):
                raise RuntimeError("ripgrep search failed")
            for hit in result.stdout.decode("utf-8").splitlines():
                number, line = hit.split(":", 1)
                matches.append({"path": path, "line": int(number), "text": line[:500], "commit": self.revision})
                if len(matches) >= min(max(limit, 1), 50):
                    return {"commit": self.revision, "matches": matches, "truncated": True}
        return {"commit": self.revision, "matches": matches, "truncated": False}
