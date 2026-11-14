"""Java declarations, imports and Spring mappings."""
import re
from app.graph import node
from .tree_sitter import value, field, tree_for, error_records


def parse_java(path, text):
    raw = text.encode("utf-8")
    result = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Java", "errors": []}
    tree = tree_for(raw, "java")
    result["errors"] = error_records(path, tree.root_node, 0)
    package = next((value(n).removeprefix("package").rstrip(";").strip() for n in tree.root_node.named_children
                    if n.type == "package_declaration"), "")
    result["package"] = package
    spring = "org.springframework.web.bind.annotation" in text
    for item in tree.root_node.named_children:
        if item.type == "import_declaration":
            imported = value(item).removeprefix("import").strip().removeprefix("static ").rstrip(";")
            result["imports"].append({"module": imported, "name": "", "alias": imported.rsplit(".", 1)[-1],
                                      "line": item.start_point.row + 1})

    def mappings(item):
        modifiers = next((c for c in item.named_children if c.type == "modifiers"), None)
        if modifiers is None or not spring:
            return []
        found = []
        for annotation in modifiers.named_children:
            if annotation.type not in {"annotation", "marker_annotation"}:
                continue
            name = value(field(annotation, "name")).rsplit(".", 1)[-1]
            verbs = {"GetMapping": "GET", "PostMapping": "POST", "PutMapping": "PUT",
                     "DeleteMapping": "DELETE", "PatchMapping": "PATCH", "RequestMapping": "ANY"}
            if name not in verbs:
                continue
            source = value(annotation)
            # Only literal path/value attributes; dynamic expressions stay unresolved.
            arguments = field(annotation, "arguments")
            paths = []
            has_path = False
            if arguments:
                for argument in arguments.named_children:
                    target = argument
                    if argument.type == "element_value_pair":
                        if value(field(argument, "key")) not in {"value", "path"}:
                            continue
                        target = field(argument, "value")
                    has_path = True
                    if target is not None:
                        values = target.named_children if target.type == "element_value_array_initializer" else [target]
                        paths.extend(value(n)[1:-1] if n.type == "string_literal" else None for n in values)
            if not has_path:
                paths = [""]
            method = re.findall(r"RequestMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)", source)
            for route in paths:
                found.append((route, method or [verbs[name]], annotation.start_point.row + 1))
        return found

    def walk_java(item, scope=(), bases=None, owner=None):
        current = owner
        new_scope = scope
        new_bases = bases
        if item.type in {"class_declaration", "interface_declaration", "enum_declaration", "record_declaration",
                         "method_declaration", "constructor_declaration"}:
            name = value(field(item, "name"))
            new_scope = (*scope, name)
            kind = "DataModel" if item.type == "record_declaration" else "Test" if name.startswith("test") or "@Test" in value(item).split("{", 1)[0] else "Symbol"
            entity = node(path, kind, name, item.start_point.row + 1, item.end_point.row + 1,
                          qualified=".".join(new_scope), declaration=item.type, package=package)
            result["nodes"].append(entity)
            if item.type in {"class_declaration", "interface_declaration", "record_declaration", "enum_declaration"}:
                new_bases = mappings(item) or [("", ["ANY"], item.start_point.row + 1)]
            else:
                current = entity["id"]
                for base, base_verbs, _ in bases or [("", ["ANY"], 1)]:
                    for route, verbs, line in mappings(item):
                        if base is None or route is None:
                            continue
                        for verb in verbs if verbs != ["ANY"] else base_verbs:
                            endpoint = "/" + "/".join(part.strip("/") for part in (base, route) if part.strip("/"))
                            api = node(path, "API", verb + " " + endpoint, line, line)
                            result["nodes"].append(api)
                            result["edges"].append({"source": current, "target": api["id"], "type": "HANDLES",
                                                    "path": path, "line": line, "status": "Verified"})
        elif item.type == "method_invocation" and current:
            name, obj = value(field(item, "name")), value(field(item, "object"))
            qualified = ".".join([*scope[:-1], name]) if obj in {"", "this"} else obj + "." + name
            result["calls"].append({"source": current, "name": qualified, "line": item.start_point.row + 1})
        for child in item.named_children:
            walk_java(child, new_scope, new_bases, current)

    walk_java(tree.root_node)
    return result
