"""Shared tree traversal and lazy grammar loading."""


def visit_all(item):
    yield item
    for child in item.named_children:
        yield from visit_all(child)

def value(item):
    return item.text.decode("utf-8") if item is not None else ""

def field(item, name):
    return item.child_by_field_name(name)

def tree_for(data, kind):
    from tree_sitter import Language, Parser
    import tree_sitter_java
    import tree_sitter_javascript
    import tree_sitter_typescript
    import tree_sitter_html
    grammar = {"java": tree_sitter_java.language, "js": tree_sitter_javascript.language,
               "ts": tree_sitter_typescript.language_typescript, "tsx": tree_sitter_typescript.language_tsx,
               "html": tree_sitter_html.language}[kind]
    return Parser(Language(grammar())).parse(data)

def error_records(path, root, offset):
    if root.has_error:
        return [{"path": path, "line": n.start_point.row + offset + 1, "reason": "Syntax error; parsed coverage incomplete"}
                for n in visit_all(root) if n.type == "ERROR" or n.is_missing][:20]
    return []
