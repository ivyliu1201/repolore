"""Read bounded evidence from one committed Git snapshot for chat, tools and the UI."""
from functools import cached_property
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
from threading import Lock

from app.agent.disclosure import current_turn, read_receipts, sent_chars
from app.graph import related
from app.indexer import status_summary
from app.repository import Repository, validate_database
from app.settings import DEFAULT_SEND_LIMIT
from app.source_policy import ExclusionPolicy, sensitive
from app.storage import Storage


class SendLimitReached(ValueError):
    def __init__(self, limit):
        super().__init__(f"已達本輪送出上限（{limit} 字元），不能再讀取來源。請依已讀證據完成回答；"
                         "仍需查證的來源列入 unread，不要在 summary、claims 或 risks 提到送出上限。")


class SideReserved(ValueError):
    """This request would crowd out the other side. The round remains open."""


def _reserve_side(sides, limit, previous, receipts):
    used = {"前端": 0, "後端": 0}
    read = set()
    for item in previous:
        if item["kind"] in ("read", "search"):
            side = sides.get(item["path"])
            if side in used:
                used[side] += item["chars"]
            if item["kind"] == "read":
                read.add(item["path"])
    for side, other in (("後端", "前端"), ("前端", "後端")):
        added = sum(r["chars"] for r in receipts if sides.get(r["path"]) == side)
        if not added or (used[side] + added) * 100 <= limit * 65 or used[other] * 100 >= limit * 15:
            continue
        pending = [path for path, label in sides.items() if label == other and path not in read]
        if pending:
            raise SideReserved(f"{side} 已用本輪 65% 額度，請先讀 {other} 的入口：" + "、".join(pending[:3]))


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
    def __init__(self, repository, database, revision, evidence_log=None, *, send_limit=None, sides=None):
        self.repository = Repository(repository)
        validate_database(self.repository.root, database)
        self.database = database
        self.revision = revision
        self.evidence_log = Path(evidence_log) if evidence_log else None
        self.send_limit = DEFAULT_SEND_LIMIT if send_limit is None else send_limit
        self.sides = sides
        self._evidence_lock = Lock()
        self.carried = None
        self.read_ranges = []
        self.history_commits = set()
        with Storage(database) as store:
            root = str(self.repository.root)
            self.snapshot = store.snapshot(root, revision)
            self.policy = ExclusionPolicy(store.exclusions(root))
        if self.snapshot is None:
            raise ValueError("指定 commit 尚未建立索引")
        if not self.policy.matches_snapshot(self.snapshot):
            raise ValueError("排除規則已變更，請重新建立索引")

    def status(self):
        result = status_summary(self.snapshot)
        self._log_evidence("metadata", "index_status", [{"results": 1}])
        return result

    def files(self, offset=0, limit=100):
        paths = sorted(self.snapshot["files"])
        offset, limit = max(offset, 0), min(max(limit, 1), 100)
        result = {"commit": self.revision, "files": paths[offset:offset + limit], "total": len(paths),
                  "next_offset": offset + limit if offset + limit < len(paths) else None}
        self._log_evidence("metadata", "list_files", [{"results": len(result["files"])}])
        return result

    def search(self, query, limit=20):
        with Storage(self.database) as store:
            nodes = store.search(str(self.repository.root), self.revision, query, limit)
        result = {"commit": self.revision, "results": nodes, "scope": "indexed names, paths and descriptions"}
        self._log_evidence("metadata", "search_symbols", [{"results": len(nodes)}])
        return result

    def _source_entry(self, path):
        if (path not in self.snapshot["files"] or PurePosixPath(path).is_absolute()
                or any(part in {".", ".."} for part in path.split("/")) or "\\" in path or ":" in path):
            raise ValueError("路徑不在允許的 commit 內容範圍內")
        return self.snapshot["files"][path]

    def _excerpt(self, path, start, end, *, model):
        entry = self._source_entry(path)
        if start < 1 or end < start:
            raise ValueError("Invalid line range")
        text = self.repository.read_entry(path, {"blob": entry["blob"], "size": entry["size"]})
        lines = text.splitlines()
        end = min(end, start + 199, len(lines))
        if start > len(lines):
            raise ValueError("Line range exceeds file")
        selected, chars = [], 0
        for number, line in enumerate(lines[start - 1:end], start):
            if model:
                line = f"{number}: {line}"
                chars += int(number > start)  # newline between numbered lines
            if chars + len(line) > 16000:
                break
            selected.append(line)
            chars += len(line)
        if not selected:
            raise ValueError("Line exceeds tool output limit")
        return {"commit": self.revision, "path": path, "start": start, "end": start + len(selected) - 1,
                "text": "\n".join(selected), "status": "Verified"}

    def local_excerpt(self, path, start, end):
        return self._excerpt(path, start, end, model=False)

    def read_source(self, path, start=1, end=100, *, numbered=False):
        """The legacy numbered option is accepted but no longer changes the output."""
        result = self._excerpt(path, start, end, model=True)
        receipt = {k: result[k] for k in ("commit", "path", "start", "end")}
        self._log_evidence("read", "read_source", [dict(receipt, chars=len(result["text"]))], result)
        self.read_ranges.append(receipt)
        return result

    def begin_turn(self, carried=None):
        turn = {"kind": "turn", "limit": self.send_limit}
        if carried is not None:
            if any(item["commit"] != self.revision or item["path"] not in self.snapshot["files"]
                   or self.policy.path_category(item["path"]) for item in carried):
                raise ValueError("先前讀取的來源已排除或不在目前版本")
            turn["carried"] = carried
        with self.evidence_log.open("a", encoding="utf-8") as log:
            log.write(json.dumps(turn) + "\n")
        self.carried = carried
        return self.evidence_log.stat().st_size

    def _log_evidence(self, kind, tool, receipts, result=None):
        if not self.evidence_log:
            return
        with self._evidence_lock:
            if kind != "metadata":
                limit, previous = current_turn(read_receipts(self.evidence_log))
                if limit is not None:
                    if self.sides and kind in ("read", "search"):
                        _reserve_side(self.sides, limit, previous, receipts)
                    remaining = limit - sent_chars(previous) - sum(r["chars"] for r in receipts)
                    if remaining < 0:
                        self._append_receipts("limit", tool, [{}])
                        raise SendLimitReached(limit)
                    result["remaining_chars"] = remaining
            self._append_receipts(kind, tool, receipts)

    def _append_receipts(self, kind, tool, receipts):
        with self.evidence_log.open("a", encoding="utf-8") as log:
            for item in receipts:
                log.write(json.dumps({"kind": kind, "tool": tool, "commit": self.revision, **item}) + "\n")

    def session_evidence(self):
        """Include receipts from the separate stdio MCP process."""
        reads, commits = list(self.read_ranges), self.history_commits.copy()
        if self.evidence_log:
            for item in read_receipts(self.evidence_log):
                if item.get("kind") == "history":
                    commits.add(item.get("target", item["commit"]))
                elif item.get("kind", "read") == "read":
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
        result = {"commit": self.revision, "path": path, "start": start, "end": end, "segments": segments}
        self._log_evidence("history", "blame", [
            {"path": path, "target": s["commit"], "start": s["start"], "end": s["end"],
             "chars": len(s["summary"])} for s in segments], result)
        self.history_commits.update(s["commit"] for s in segments)
        return result

    @cached_property
    def _tree_paths(self):
        return self.repository.tree_paths(self.revision)

    def history_path_allowed(self, path):
        return self.policy.path_category(path) is None and (path in self.snapshot["files"] or path not in self._tree_paths)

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
        result = {"commit": self.revision, "target": target, "date": details["date"], "message": message[:4000],
                  "paths": allowed[:200], "excluded_paths": len(excluded), "diff": diff[:16000], "truncated": truncated}
        receipts = [{"target": target, "path": name, "chars": 0} for name in sorted(diff_paths) or [None]]
        receipts[0]["chars"] = len(result["message"]) + len(result["diff"])
        self._log_evidence("history", "commit_info", receipts, result)
        self.history_commits.add(target)
        return result

    def dependencies(self, symbol_id, direction="both", depth=1):
        result = {"commit": self.revision, **related(self.snapshot, symbol_id, direction, depth)}
        self._log_evidence("metadata", "dependencies", [{"results": len(result["nodes"])}])
        return result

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
                    return self._search_result(matches, True)
        return self._search_result(matches, False)

    def _search_result(self, matches, truncated):
        result = {"commit": self.revision, "matches": matches, "truncated": truncated}
        self._log_evidence("search", "search_source", [
            {"path": hit["path"], "start": hit["line"], "end": hit["line"],
             "chars": len(hit["text"])} for hit in matches], result)
        return result
