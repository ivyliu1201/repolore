"""Vue component and script extraction with original line offsets."""
from pathlib import PurePosixPath
import re
from app.graph import node
from .tree_sitter import value, visit_all, tree_for, error_records


from .javascript import parse_chunks


def template_source(path, raw):
    """Mask interpolation bytes for HTML only; validate expressions separately.

    JS parsing identifies closing braces inside strings, comments and nested
    objects. Byte-for-byte masking keeps script positions and Unicode offsets.
    """
    masked = bytearray(raw)
    errors = []
    protected = re.compile(rb'<!--.*?-->|<(script|style)\b[^>]*>.*?</\1\s*>', re.S | re.I)
    excluded = [(m.start(), m.end()) for m in protected.finditer(raw)]
    position = 0
    while (start := raw.find(b'{{', position)) >= 0:
        if any(a <= start < b for a, b in excluded):
            position = start + 2
            continue
        end = start + 2
        # Skip a candidate delimiter if the parser places it within a token.
        expression_tree = tree_for(raw[start + 2:], 'js')
        tokens = [(n.start_byte, n.end_byte) for n in visit_all(expression_tree.root_node)
                  if n.type in {'string', 'template_string', 'comment', 'regex'}]
        depth = 0
        while end < len(raw):
            token = next((b for a, b in tokens if a <= end - start - 2 < b), None)
            if token is not None:
                end = start + 2 + token
                continue
            if depth == 0 and raw[end:end + 2] == b'}}':
                break
            if raw[end:end + 1] == b'{':
                depth += 1
            elif raw[end:end + 1] == b'}':
                depth = max(0, depth - 1)
            end += 1
        if end >= len(raw):
            errors.append({'path': path, 'line': raw[:start].count(b'\n') + 1,
                           'reason': 'Unclosed Vue interpolation', 'kind': 'syntax'})
            break
        expression = tree_for(b'(' + raw[start + 2:end] + b')', 'js')
        errors.extend(error_records(path, expression.root_node, raw[:start].count(b'\n')))
        for index in range(start, end + 2):
            if raw[index] not in (10, 13):
                masked[index] = 32
        position = end + 2
    return bytes(masked), errors


def parse_vue(path, text):
    raw = text.encode("utf-8")
    result = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Vue 3", "errors": []}
    masked, interpolation_errors = template_source(path, raw)
    html = tree_for(masked, "html")
    result['errors'].extend(interpolation_errors)
    result["errors"].extend(error_records(path, html.root_node, 0))
    chunks = []
    result["nodes"].append(node(path, "Symbol", PurePosixPath(path).stem, 1, len(text.splitlines()), declaration="component"))
    for element in visit_all(html.root_node):
        if element.type == 'element':
            opening = next((c for c in element.named_children if c.type == 'start_tag'), None)
            closing = next((c for c in element.named_children if c.type == 'end_tag'), None)
            tag = next((value(c).lower() for c in opening.named_children if c.type == 'tag_name'), '') if opening else ''
            if opening and closing is None and tag not in {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}:
                result['errors'].append({'path': path, 'line': opening.start_point.row + 1,
                                         'reason': 'Unclosed Vue template element', 'kind': 'syntax'})
        if element.type != "script_element":
            continue
        start = next((c for c in element.named_children if c.type == "start_tag"), None)
        body = next((c for c in element.named_children if c.type == "raw_text"), None)
        if body is not None:
            kind = "ts" if re.search(r'''lang\s*=\s*["']ts["']''', value(start)) else "js"
            chunks.append((raw[body.start_byte:body.end_byte], body.start_point.row, kind))
    result = parse_chunks(path, chunks, result)
    result['errors'] = list({(e['path'], e['line'], e['reason']): e for e in result['errors']}.values())
    return result
