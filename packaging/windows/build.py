"""Build the Windows x64 portable ZIP from pinned redistributable inputs."""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import tomllib
import zipfile

from install_command import write_install_command


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CACHE = ROOT / "artifacts/portable-inputs"
OUTPUT = ROOT / "artifacts/release"
PROJECT = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
ARTIFACT = OUTPUT / f"RepoLore-{PROJECT['version']}-windows-x64.zip"
ARCHIVES = {
    "runtime": (
        "https://www.python.org/ftp/python/3.13.13/python-3.13.13-embed-amd64.zip",
        "8766a8775746235e23cf5aee5027ab1060bb981d93110577adcf3508aa0cbd55",
    ),
    "tools/git": (
        "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip",
        "4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd",
    ),
    "tools/rg": (
        "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-x86_64-pc-windows-msvc.zip",
        "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5",
    ),
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def add_tools(root):
    for directory, (url, expected) in ARCHIVES.items():
        archive = CACHE / url.rsplit("/", 1)[1]
        if not archive.exists() or sha256(archive) != expected:
            subprocess.run(["curl.exe", "--fail", "--location", "--retry", "3", "--output", archive, url], check=True)
        if sha256(archive) != expected:
            raise ValueError(f"Unexpected SHA-256 for {archive.name}")
        target = root / directory
        with zipfile.ZipFile(archive) as source:
            if directory == "tools/rg":
                target.mkdir(parents=True, exist_ok=True)
                for entry in source.namelist():
                    if Path(entry).name in {"rg.exe", "COPYING", "LICENSE-MIT", "UNLICENSE"}:
                        (target / Path(entry).name).write_bytes(source.read(entry))
            else:
                source.extractall(target)
    # Embedded Python ignores host site packages and resolves these paths against its own DLL.
    (root / "runtime/python313._pth").write_text(
        "python313.zip\n.\n..\nLib/site-packages\nimport site\n", encoding="ascii")


def add_wheels(root):
    lock = HERE / "requirements.lock"
    locked = {line.split()[0].lower() for line in lock.read_text().splitlines() if line and line[0] != "#"}
    if not set(item.lower() for item in PROJECT["dependencies"]) <= locked:
        raise ValueError("Update the Windows wheel lock to match pyproject.toml")
    wheels = CACHE / "wheels"
    subprocess.run([sys.executable, "-m", "pip", "download", "--disable-pip-version-check",
                    "--only-binary=:all:", "--no-deps", "--require-hashes", "-r", lock,
                    "--dest", wheels], check=True)
    # Only install the wheels in the lock, even when the download cache contains older versions.
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                    "--only-binary=:all:", "--no-deps", "--require-hashes", "--no-compile",
                    "--no-index", "--find-links", wheels, "-r", lock,
                    "--target", root / "runtime/Lib/site-packages"], check=True)
    # pip's command-line wrappers reference the builder's interpreter. No wrappers ship.
    for name in ("Scripts", "bin"):
        wrappers = root / "runtime/Lib/site-packages" / name
        if wrappers.is_dir():
            shutil.rmtree(wrappers)


def add_application(root):
    sources = {
        "app/**/*": {".py"},
        "app/prompts/**/*": {".md"},
        "app/config/*": {".toml"},
        "web/**/*": {".html", ".js", ".css", ".svg", ".png", ".ico", ".woff2"},
    }
    for pattern, extensions in sources.items():
        for source in ROOT.glob(pattern):
            if source.is_file() and source.suffix in extensions:
                target = root / source.relative_to(ROOT)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
    for required in ("app/desktop.py", "web/index.html", "app/prompts/system.md", "app/config/agent.toml"):
        if not (root / required).is_file():
            raise FileNotFoundError(f"Required application resource missing from release: {required}")
    for filename in ("Quickstart.txt", "THIRD-PARTY.txt", "LICENSE-codex.txt", "NOTICE-codex.txt"):
        shutil.copyfile(HERE / filename, root / filename)


def main():
    if (sys.platform != "win32" or platform.machine().upper() != "AMD64"
            or sys.maxsize <= 2**32 or sys.version_info[:2] != (3, 13)):
        raise SystemExit("Use Windows x64 and a 64-bit Python 3.13 interpreter to build this release.")
    version = PROJECT["version"]
    if os.getenv("GITHUB_REF_TYPE") == "tag" and os.getenv("GITHUB_REF_NAME") != f"v{version}":
        raise SystemExit("The release tag must match the version in pyproject.toml.")
    CACHE.mkdir(parents=True, exist_ok=True)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    artifact = ARTIFACT
    with tempfile.TemporaryDirectory(prefix="build-", dir=OUTPUT) as temporary:
        root = Path(temporary) / "RepoLore"
        add_tools(root)
        add_wheels(root)
        add_application(root)
        staging = Path(temporary) / artifact.name
        with zipfile.ZipFile(staging, "w", zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
            for path in sorted(root.rglob("*")):
                if path.is_file():
                    archive.write(path, path.relative_to(root.parent))
        staging.replace(artifact)
    checksum = sha256(artifact)
    artifact.with_suffix(".zip.sha256").write_text(f"{checksum}  {artifact.name}\n", encoding="ascii")
    # A manual CI artifact can be tried from its download folder before a tag is published.
    preview = os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch"
    command = write_install_command(artifact, checksum, version, os.getenv("GITHUB_REPOSITORY"),
                                    from_current_directory=preview)
    print(f"{artifact}\nSHA256 {checksum}\nPowerShell: {artifact.with_name('install.ps1')}\n{command}")


if __name__ == "__main__":
    main()
