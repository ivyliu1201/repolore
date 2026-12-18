"""Source exclusions and sensitive-text checks."""
import hashlib
from pathlib import PurePosixPath
import re

from pathspec import GitIgnoreSpec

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


def content_category(reason):
    return {"File exceeds 1 MB analysis limit": "too_large",
            "Suspected sensitive content excluded": "sensitive"}.get(reason, "default")


def _fingerprint(lines):
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


NO_CUSTOM_RULES = _fingerprint([])


class ExclusionPolicy:
    def __init__(self, patterns):
        if not isinstance(patterns, list) or len(patterns) > 500:
            raise ValueError("排除規則必須是最多 500 條的字串陣列")
        for line in patterns:
            if not isinstance(line, str) or len(line) > 300 or re.search(r"[\0\r\n]", line):
                raise ValueError("每條排除規則須為 300 字元內的字串，且不可含 NUL 或換行")
        lines = [line for line in patterns if line.strip() and not line.startswith("#")]
        try:
            self._spec = GitIgnoreSpec.from_lines(lines)
        except (ValueError, re.PatternError) as error:
            raise ValueError("無法解析排除規則") from error
        self.fingerprint = _fingerprint(lines)

    def path_category(self, path):
        if excluded_path(path):
            return "default"
        return "custom" if self._spec.match_file(path) else None

    def matches_snapshot(self, snapshot):
        # Snapshots built before custom rules existed applied only the defaults.
        return snapshot is not None and snapshot.get("exclusion_fingerprint", NO_CUSTOM_RULES) == self.fingerprint

    def evidence_excluded(self, answer):
        if answer.get("evidence_excluded") or any(self.path_category(span["path"]) for span in answer.get("evidence", [])):
            return True
        if any(self.path_category(span["path"]) for item in answer.get("additions", []) for span in item["anchors"]):
            return True
        return any(self.evidence_excluded(item) for group in ("claims", "candidates", "features")
                   for item in answer.get(group, []))

    def mark_evidence(self, answer):
        if not self.evidence_excluded(answer):
            return answer
        marked = {**answer, "evidence_excluded": True}
        if answer.get("features"):
            marked["features"] = [self.mark_evidence(feature) for feature in answer["features"]]
        return marked
