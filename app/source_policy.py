"""Source exclusions and sensitive-text checks."""
from pathlib import PurePosixPath
import re

MAX_FILE_BYTES = 1_000_000
EXCLUDED_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target",
                 ".idea", ".next", ".nuxt", "coverage", ".pytest_cache"}
SECRET_CONTENT = re.compile(
    r"-----BEGIN (?:[A-Z ]*PRIVATE KEY)-----|\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b|"
    r'''^[\s"']*(?:[\w.-]*(?:password|secret|api[_-]?key|access[_-]?token|auth[_-]?token))['"]?\s*[:=]\s*['"]?[^\s'"#}{,]{4,}''',
    re.IGNORECASE | re.MULTILINE,
)


def excluded_path(path):
    parts = PurePosixPath(path).parts
    name = parts[-1].lower() if parts else ""
    return (not parts or any(p.lower() in EXCLUDED_DIRS for p in parts)
            or name.startswith(".env") or any(word in name for word in ("credential", "secret", "id_rsa", "id_ed25519"))
            or PurePosixPath(name).suffix in {".pem", ".key", ".p12", ".pfx", ".crt", ".cer", ".keystore"})


def sensitive(text):
    return bool(SECRET_CONTENT.search(text))
