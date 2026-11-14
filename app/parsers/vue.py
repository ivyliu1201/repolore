"""Vue component and script extraction with original line offsets."""
from pathlib import PurePosixPath
import re
from app.graph import node
from .tree_sitter import value, visit_all, tree_for, error_records


from .javascript import parse_chunks


def parse_vue(path, text):
    raw = text.encode("utf-8")
    result = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Vue 3", "errors": []}
    html = tree_for(raw, "html")
    result["errors"].extend(error_records(path, html.root_node, 0))
    chunks = []
    result["nodes"].append(node(path, "Symbol", PurePosixPath(path).stem, 1, len(text.splitlines()), declaration="component"))
    for element in visit_all(html.root_node):
        if element.type != "script_element":
            continue
        start = next((c for c in element.named_children if c.type == "start_tag"), None)
        body = next((c for c in element.named_children if c.type == "raw_text"), None)
        if body is not None:
            kind = "ts" if re.search(r'''lang\s*=\s*["']ts["']''', value(start)) else "js"
            chunks.append((body.text, body.start_point.row, kind))
    return parse_chunks(path, chunks, result)
