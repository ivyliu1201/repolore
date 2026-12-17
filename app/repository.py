"""Read committed Git objects and locate external index storage."""
from datetime import datetime
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
from app.source_policy import MAX_FILE_BYTES, excluded_path, sensitive

SHOW_OPTIONS = ("--no-ext-diff", "--no-textconv", "--no-color", "--no-notes", "--no-decorate",
                "--root", "--diff-merges=first-parent", "--submodule=short", "-M", "--encoding=UTF-8")
GIT_READ_ERROR = "Git 讀取失敗：需要可讀取且具有有效 commit 的本機 Repository"


class Repository:
    def __init__(self, path):
        self.root = Path(path).expanduser().resolve()
        if not self.root.is_dir():
            raise ValueError("Repository 路徑不存在或不是目錄")
        top = self.git("rev-parse", "--show-toplevel").decode("utf-8").strip()
        self.root = Path(top).resolve()

    def git(self, *args, negative_status=None):
        env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1",
               "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}
        # Inheriting the worker's busy stdin can block Git startup on Windows.
        command = ["git", "--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false",
                   "-c", "log.showSignature=false", "-c", "color.ui=false", "-C", str(self.root), *args]
        try:
            result = subprocess.run(command, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            # Timeout errors include the command line, which can contain excluded paths.
            raise RuntimeError(GIT_READ_ERROR) from None
        if result.returncode == negative_status:
            return None
        if result.returncode:
            # Do not forward Git error text that may contain repository-controlled content.
            raise RuntimeError(GIT_READ_ERROR)
        return result.stdout

    def head(self):
        return self.git("rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()

    def blame_lines(self, revision, path, start, end):
        # blame has no unambiguous --no-color flag. color.ui is disabled in git().
        output = self.git("blame", "--no-ext-diff", "--no-textconv", "--line-porcelain",
                          "--encoding=UTF-8", "-L", f"{start},{end}", revision, "--", path)
        lines = []
        fields = {}
        for line in output.decode("utf-8", errors="replace").split("\n"):
            if not line:
                continue
            if not fields:
                commit, _, number, *_ = line.split()
                fields = {"commit": commit, "line": int(number)}
            elif line.startswith("\t"):
                zone = datetime.strptime(fields["committer-tz"], "%z").tzinfo
                date = datetime.fromtimestamp(int(fields["committer-time"]), zone)
                lines.append({"line": fields["line"], "commit": fields["commit"],
                              "date": date.isoformat(), "summary": fields.get("summary", "")})
                fields = {}
            else:
                key, _, value = line.partition(" ")
                if key in {"committer-time", "committer-tz", "summary"}:
                    fields[key] = value
        return lines

    def is_ancestor(self, target, revision):
        # merge-base also accepts annotated tags, whose display would include tagger metadata.
        if self.git("cat-file", "-t", target, negative_status=128) != b"commit\n":
            return False
        return self.git("merge-base", "--is-ancestor", target, revision, negative_status=1) is not None

    def tree_paths(self, revision):
        data = self.git("ls-tree", "-r", "-z", "--name-only", revision)
        return set(data.decode("utf-8", errors="replace").split("\0")[:-1])

    def commit_details(self, target):
        output = self.git("show", *SHOW_OPTIONS, "--format=%cI%x00%B", "--name-status", "-z", target, "--")
        date, message, changes = output.decode("utf-8", errors="replace").split("\0", 2)
        fields = iter(changes.lstrip("\n").split("\0")[:-1])
        paths = []
        for status in fields:
            change = {"status": status[0]}
            if status[0] in {"R", "C"}:
                change["old_path"] = next(fields)
            change["path"] = next(fields)
            paths.append(change)
        return {"date": date, "message": message.removesuffix("\n"), "paths": paths}

    def commit_diff(self, target, paths, changes):
        if not paths:
            return ""
        # Even a literal Git pathspec matches descendants when a file becomes a directory.
        specs = [":(literal)" + path for path in paths]
        for change in changes:
            for key in ("path", "old_path"):
                name = change.get(key)
                if name and name not in paths and any(str(parent) in paths for parent in PurePosixPath(name).parents):
                    specs.append(":(exclude,literal)" + name)
        output = self.git("show", *SHOW_OPTIONS, "--format=", "--patch", target, "--", *specs)
        return output.decode("utf-8", errors="replace")

    def tree(self, revision):
        if not re.fullmatch(r"[0-9a-f]{40,64}", revision):
            raise ValueError("Invalid commit identifier")
        entries = {}
        for record in self.git("ls-tree", "-r", "-z", "-l", revision).split(b"\0"):
            if not record:
                continue
            metadata, raw_path = record.split(b"\t", 1)
            mode, kind, blob, size = metadata.split()
            path = raw_path.decode("utf-8", errors="replace")
            if kind == b"blob" and mode in (b"100644", b"100755"):
                entries[path] = {"blob": blob.decode("ascii"), "size": int(size)}
        return entries

    def read_entry(self, path, entry):
        if excluded_path(path):
            raise ValueError("Excluded path")
        if entry["size"] > MAX_FILE_BYTES:
            raise ValueError("File exceeds 1 MB analysis limit")
        data = self.git("cat-file", "blob", entry["blob"])
        if b"\0" in data:
            raise ValueError("Binary file excluded")
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise ValueError("Non-UTF-8 file excluded") from None
        if sensitive(text):
            raise ValueError("Suspected sensitive content excluded")
        return text



def database_path(repo):
    base = Path(os.environ.get("PUA_DATA_DIR") or Path.home() / ".project-understanding-agent")
    key = hashlib.sha256(str(Path(repo).resolve()).encode("utf-8")).hexdigest()[:24]
    path = (base / (key + ".sqlite3")).resolve()
    validate_database(repo, path)
    return path



def validate_database(repo, database):
    if Path(database).resolve().is_relative_to(Path(repo).resolve()):
        raise ValueError("索引資料庫必須位於目標 Repository 外")
