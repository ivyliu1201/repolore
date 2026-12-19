import os
from pathlib import Path
import subprocess
import tempfile

import pytest


@pytest.fixture
def repository():
    # All mutating Git operations are restricted to this owned temporary fixture.
    with tempfile.TemporaryDirectory(prefix="repolore-test-") as directory:
        root = Path(directory)
        repo = root / "repo"
        repo.mkdir()
        env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
               "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}

        def git(*args):
            result = subprocess.run(["git", "-c", "core.hooksPath=" + os.devnull,
                                     "-C", str(repo), *args], env=env, capture_output=True,
                                    text=True, encoding="utf-8", check=True)
            return result.stdout.strip()

        def write(path, content):
            target = repo / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        def commit():
            git("add", "--all")
            git("commit", "--quiet", "-m", "Synthetic fixture")
            return git("rev-parse", "HEAD")

        git("init", "--quiet")
        yield repo, root / "index.sqlite3", write, commit, git

