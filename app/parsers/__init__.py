"""Dispatch the existing supported extensions; no parser registry."""
from pathlib import PurePosixPath
from .python import parse_python
from .java import parse_java
from .javascript import parse_javascript
from .vue import parse_vue


def parse_tree_sitter(path, text):
    extension = PurePosixPath(path).suffix
    if extension == '.java':
        return parse_java(path, text)
    if extension == '.vue':
        return parse_vue(path, text)
    return parse_javascript(path, text)


def parse_file(path, text):
    if path.endswith(".py"):
        return parse_python(path, text)
    if PurePosixPath(path).suffix in {".java", ".js", ".jsx", ".mjs", ".ts", ".tsx", ".vue"}:
        return parse_tree_sitter(path, text)
    return {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Text", "errors": []}
