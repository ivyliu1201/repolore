"""JavaScript and TypeScript declarations and static request sites."""
from pathlib import PurePosixPath
from app.graph import node
from .tree_sitter import value, field, visit_all, tree_for, error_records


def parse_javascript(path, text):
    extension = PurePosixPath(path).suffix
    result = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "TypeScript" if extension in {".ts", ".tsx"} else "JavaScript", "errors": []}
    chunks = [(text.encode("utf-8"), 0, "tsx" if extension == ".tsx" else "ts" if extension == ".ts" else "js")]
    return parse_chunks(path, chunks, result)


def parse_chunks(path, chunks, result):
    for data, offset, kind in chunks:
        tree = tree_for(data, kind)
        result["errors"].extend(error_records(path, tree.root_node, offset))

        if kind in {"ts", "tsx"} and path.endswith((".ts", ".tsx")):
            declarations = [field(child, "declaration") or child for child in tree.root_node.named_children
                            if child.type not in {"comment", "import_statement", "empty_statement"}]
            if declarations and all(child.type in {"interface_declaration", "type_alias_declaration"}
                                    for child in declarations):
                result["types_only"] = True

        def walk_js(item, scope=(), owner=None, shadowed=frozenset()):
            current, new_scope = owner, scope
            new_shadowed = shadowed
            if item.type == "import_statement":
                source = value(field(item, "source"))[1:-1]
                clause = next((c for c in item.named_children if c.type == "import_clause"), None)
                imported = []
                if clause:
                    for child in visit_all(clause):
                        if child.type == "import_specifier":
                            name = value(field(child, "name"))
                            imported.append((name, value(field(child, "alias")) or name))
                    for child in clause.named_children:
                        if child.type == "identifier":
                            imported.append(("default", value(child)))
                        elif child.type == "namespace_import":
                            imported.append(("", value(child.named_children[-1])))
                for name, alias in imported or [("", "")]:
                    result["imports"].append({"module": source, "name": name, "alias": alias,
                                              "line": item.start_point.row + offset + 1})
            name_node = field(item, "name")
            definition = item.type in {"function_declaration", "generator_function_declaration", "class_declaration",
                                       "method_definition", "interface_declaration", "type_alias_declaration"}
            if item.type == "variable_declarator":
                val = field(item, "value")
                definition = val is not None and val.type in {"arrow_function", "function_expression"}
            if definition and name_node:
                name = value(name_node)
                new_scope = (*scope, name)
                entity = node(path, "DataModel" if item.type in {"interface_declaration", "type_alias_declaration"} else "Symbol",
                              name, item.start_point.row + offset + 1, item.end_point.row + offset + 1,
                              qualified=".".join(new_scope), declaration=item.type)
                if item.parent and item.parent.type == "export_statement" and "default" in value(item.parent).split(name, 1)[0]:
                    entity["default_export"] = True
                result["nodes"].append(entity)
                current = entity["id"]
                function_node = field(item, "value") if item.type == "variable_declarator" else item
                parameters = field(function_node, "parameters") or field(function_node, "parameter")
                if parameters:
                    new_shadowed = shadowed | {value(n) for n in visit_all(parameters) if n.type == "identifier"}
            if item.type == "call_expression":
                function = value(field(item, "function"))
                line = item.start_point.row + offset + 1
                if current:
                    result["calls"].append({"source": current, "name": function, "line": line,
                                             "shadowed": function.split(".")[0] in new_shadowed})
                arguments = field(item, "arguments")
                if function in {"fetch", "axios.get", "axios.post", "axios.put", "axios.delete", "axios.patch"} and arguments and arguments.named_children:
                    first = arguments.named_children[0]
                    if first.type == "string":
                        # This is a request site, not proof of the remote handler or HTTP method for fetch.
                        api = node(path, "API", "request " + value(first)[1:-1], line, line, direction="outbound")
                        result["nodes"].append(api)
            for child in item.named_children:
                walk_js(child, new_scope, current, new_shadowed)

        walk_js(tree.root_node)
    return result
