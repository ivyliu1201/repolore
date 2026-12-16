"""Read committed Git objects and locate external index storage."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
from app.source_policy import MAX_FILE_BYTES, excluded_path, sensitive


class Repository:
    def __init__(self, path):
        self.root = Path(path).expanduser().resolve()
        if not self.root.is_dir():
            raise ValueError("Repository 路徑不存在或不是目錄")
        top = self.git("rev-parse", "--show-toplevel").decode("utf-8").strip()
        self.root = Path(top).resolve()

    def git(self, *args):
        env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1",
               "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}
        # Inheriting the worker's busy stdin can block Git startup on Windows.
        result = subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false",
                                 "-C", str(self.root), *args], env=env, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=30)
        if result.returncode:
            # Do not forward Git error text that may contain repository-controlled content.
            raise RuntimeError("Git 讀取失敗：需要可讀取且具有有效 commit 的本機 Repository")
        return result.stdout

    def head(self):
        return self.git("rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()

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
