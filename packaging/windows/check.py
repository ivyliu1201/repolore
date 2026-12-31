"""Verify the released ZIP with host developer tools absent from PATH."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile


def check(artifact):
    with artifact.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    if checksum != artifact.with_suffix(".zip.sha256").read_text().split()[0]:
        raise ValueError("ZIP checksum mismatch")
    installer = artifact.with_name("install.ps1").read_text(encoding="utf-8")
    if not installer.startswith("\ufeff"):
        raise ValueError("install.ps1 requires a UTF-8 BOM")
    if f"$Sha256 = '{checksum}'" not in installer.splitlines():
        raise ValueError("install.ps1 checksum mismatch")
    with tempfile.TemporaryDirectory(prefix="RepoLore ") as directory:
        temporary = Path(directory)
        root = temporary / "RepoLore"
        repo = temporary / "範例 repo"
        repo.mkdir()
        with zipfile.ZipFile(artifact) as archive:
            archive.extractall(temporary)
        system = Path(os.environ["SystemRoot"])
        env = {**os.environ, "PATH": os.pathsep.join(map(str, [system / "System32", system])),
               "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}

        def run(command):
            return subprocess.run(command, env=env, cwd=repo, check=True, timeout=60,
                                  encoding="utf-8", stdout=subprocess.PIPE).stdout

        python = root / "runtime/python.exe"
        run([python, "-B", "-X", "utf8", "-m", "app.desktop", "--help"])
        env["PATH"] = os.pathsep.join([str(root / "tools/git/cmd"), env["PATH"]])
        git = root / "tools/git/cmd/git.exe"
        run([git, "init", "--quiet"])
        examples = {"orders.py": "def total():\n    return 3\n",
                    "View.vue": "<template><p>Hello</p></template>\n",
                    "Order.java": "class Order { int total() { return 3; } }\n"}
        for name, source in examples.items():
            (repo / name).write_text(source, encoding="utf-8")
        run([git, "add", "--all"])
        run([git, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
             "-c", "commit.gpgSign=false", "commit", "-qm", "Synthetic package check"])
        run([python, "-X", "utf8", "-c",
             "import openai_codex, mcp; from app.indexer import index_repository; "
             "from app.source_tools import SourceTools; "
             "from pathlib import Path; db=Path.cwd().parent/'check.sqlite3'; r=index_repository(Path.cwd(), db); "
             "assert r['files'] == 3 and not r['errors'] and r['state']=='complete', r; "
             "assert len(SourceTools(Path.cwd(), db, r['commit']).search_source('RETURN 3')['matches']) == 2"])
        # A downloaded package marks its files. The shortcut target must lose that mark.
        desktop = temporary / "桌面"
        desktop.mkdir()
        mark = Path(f"{python}:Zone.Identifier")
        mark.write_text("[ZoneTransfer]\nZoneId=3\n", encoding="ascii")
        run([python, "-B", "-X", "utf8", "-c",
             "import sys; from pathlib import Path; from app.workspace.shortcut import install_shortcut; "
             "install_shortcut(Path(sys.argv[1]), Path(sys.argv[2]))", root, desktop])
        if mark.exists() or [path.name for path in desktop.iterdir()] != ["RepoLore.lnk"]:
            raise ValueError("The desktop shortcut would be blocked by Smart App Control")
        if run([git, "status", "--porcelain"]):
            raise ValueError("Indexing changed the synthetic repository")
    print(f"Verified extracted Python entry point, Git, shortcut, SDK imports, search and three-language indexing: {checksum}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("zip", type=Path)
    check(parser.parse_args().zip.resolve())
