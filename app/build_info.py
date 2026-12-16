"""Identify the sources shared by the host and the Docker worker."""
import hashlib
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


def source_fingerprint(root):
    root = Path(root)
    names = []
    for folder in ('app', 'prompts', 'config'):
        for path in (root / folder).rglob('*'):
            relative = path.relative_to(root)
            if '__pycache__' not in relative.parts and not path.name.endswith('.pyc') and path.is_file():
                names.append(relative.as_posix())
    digest = hashlib.sha256()
    for name in sorted(names):
        # Frame both fields so moving bytes between a path and its contents changes the digest.
        for field in (name.encode('utf-8'), (root / name).read_bytes()):
            digest.update(len(field).to_bytes(8, 'big'))
            digest.update(field)
    return digest.hexdigest()
