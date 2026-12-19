"""Infer file and symbol responsibilities and reuse blob-verified map labels."""
from collections import defaultdict
from pathlib import PurePosixPath
from posixpath import splitext
import re

LAYERS = ("入口", "流程", "規則", "資料", "測試")
SIDES = ("前端", "後端", "無")

# 片段比對只是推論，模型查證優先。
FRONT_EXTENSIONS = {".vue", ".jsx", ".tsx", ".html", ".css", ".scss"}
BACK_EXTENSIONS = {".py", ".java", ".go", ".cs", ".rb", ".php", ".kt", ".scala", ".rs"}
SCRIPT_EXTENSIONS = {".js", ".ts", ".mjs", ".cjs"}
CODE_EXTENSIONS = FRONT_EXTENSIONS | BACK_EXTENSIONS | SCRIPT_EXTENSIONS | {
    ".c", ".h", ".cpp", ".hpp", ".cc", ".swift", ".dart", ".sql", ".sh", ".ps1", ".lua",
    ".ex", ".exs", ".fs", ".r", ".svelte", ".sass", ".less", ".htm", ".m", ".pl",
}
FRONT_DIRS = {"web", "frontend", "client", "ui", "public", "static"}
BACK_DIRS = {"server", "api", "backend"}
TEST_DIRS = {"test", "tests", "__tests__", "spec"}
TEST_NAME = re.compile(r"^test[-_]|tests?$|\.spec$|^conftest$")
ENTRY_NAMES = {"main", "__main__", "server", "cli"}
ENTRY_EXTENSIONS = {".vue", ".html"}
FUNCTION_DECLARATIONS = {"function_definition", "method_definition", "method_declaration",
                         "function_declaration", "generator_function_declaration", "variable_declarator"}
SYMBOL_PREFIXES = {
    "規則": {"validate", "check", "verify", "parse", "normalize", "sanitize", "format", "calculate",
             "compute", "resolve", "is", "has", "can"},
    "資料": {"select", "insert", "update", "delete", "upsert", "query", "load", "save", "persist", "list"},
}
FRONT_RULES = {
    "資料": {"api", "services", "client", "http"},
    "入口": {"components", "pages", "views", "layouts"},
    "規則": {"utils", "formatters", "validators", "lib"},
    "流程": {"store", "stores", "composables", "hooks", "state"},
}
RULES = {
    "資料": {"repository", "repositories", "repo", "dao", "storage", "store", "db", "database",
             "migrations", "entity", "entities", "persistence", "mapper", "schema", "schemas", "orm"},
    "入口": {"routes", "router", "controllers", "controller", "handlers", "views", "pages", "cli",
             "commands", "endpoints", "http", "components"},
    "規則": {"domain", "rules", "rule", "policy", "policies", "validators", "validator", "validation", "calculator"},
    "流程": {"services", "service", "usecases", "usecase", "application", "workflows", "workflow",
             "jobs", "coordinator", "orchestrator", "session", "manager"},
}


def is_implementation(path):
    return splitext(path)[1].lower() in CODE_EXTENSIONS


def _side(path, directories):
    if (path.suffix in FRONT_EXTENSIONS or directories & FRONT_DIRS
            or "/src/components/" in "/" + path.as_posix()):
        return "前端"
    if path.suffix in BACK_EXTENSIONS:
        return "後端"
    if path.suffix in SCRIPT_EXTENSIONS and (directories & BACK_DIRS or path.stem == "server"
                                           or _worker_entry(path)):
        return "後端"
    return None


def _worker_entry(path):
    return path.suffix in SCRIPT_EXTENSIONS and path.with_suffix("").as_posix() in {"worker/src/index", "worker/index"}


def _test_path(path):
    return TEST_NAME.search(path.stem) or not TEST_DIRS.isdisjoint(path.parts[:-1])


def _layer(path, directories, side, kinds):
    if "Test" in kinds or _test_path(path):
        return "測試"
    if "DataModel" in kinds:
        return "資料"
    fragments = {word for part in (*directories, path.stem) for word in re.split("[-_]", part)}
    entry = "API" in kinds or path.suffix in ENTRY_EXTENSIONS or _worker_entry(path)
    if side == "前端":
        for layer, names in FRONT_RULES.items():
            if fragments & names or (layer == "入口" and entry):
                return layer
    if fragments & RULES["資料"]:
        return "資料"
    if (entry or fragments & RULES["入口"] or path.stem in ENTRY_NAMES
            or (side == "前端" and path.stem == "app")):
        return "入口"
    for layer in ("規則", "流程"):
        if fragments & RULES[layer]:
            return layer
    return None


def local_layers(snapshot):
    handlers = {edge["source"] for edge in snapshot.get("edges", []) if edge["type"] == "HANDLES"}
    kinds = defaultdict(set)
    for node in snapshot.get("nodes", []):
        kinds[node["path"]].add(node["type"])
        if node.get("id") in handlers:
            kinds[node["path"]].add("API")
    result = {}
    for name in snapshot["files"]:
        if not is_implementation(name):
            result[name] = {"layer": None, "side": None}
            continue
        path = PurePosixPath(name.lower())
        directories = set(path.parts[:-1])
        side = _side(path, directories)
        result[name] = {"layer": _layer(path, directories, side, kinds[name]), "side": side}
    _inherit_import_side(snapshot, result)
    return result


def _inherit_import_side(snapshot, result):
    """A file without a side signal (often a test) runs where most of the code it imports runs."""
    paths = {node["id"]: node["path"] for node in snapshot.get("nodes", []) if node["type"] == "File"}
    imported = defaultdict(list)
    for edge in snapshot.get("edges", []):
        if edge["type"] == "IMPORTS" and edge["source"] in paths and edge["target"] in paths:
            imported[paths[edge["source"]]].append(paths[edge["target"]])
    for name, targets in imported.items():
        label = result.get(name)
        if not label or label["side"] is not None or label["layer"] is None:
            continue
        sides = [result[target]["side"] for target in targets if target in result and result[target]["side"]]
        if sides:
            label["side"] = max(sorted(set(sides)), key=sides.count)


def entry_paths(layers):
    paths = defaultdict(list)
    for name, label in layers.items():
        if label["layer"] == "入口" and label["side"]:
            paths[label["side"]].append(name)
    return {side: sorted(names) for side, names in paths.items()}


def reading_hints(snapshot):
    return {side: names[:15] for side, names in entry_paths(local_layers(snapshot)).items()}


def _name_layer(name, file_layer):
    prefix = re.split(r"_|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", name, maxsplit=1)[0].lower()
    for layer, words in SYMBOL_PREFIXES.items():
        # Handlers such as updateFilter in pages or route files are entries, not storage access.
        if prefix in words and not (layer == "資料" and file_layer == "入口"):
            return layer
    return None


def symbol_layers(snapshot, layers):
    # A saved file label may override the local test classification.
    tests = {node["path"] for node in snapshot["nodes"] if node["type"] == "Test"}
    tests.update(path for path, label in layers.items()
                 if label.get("source") == "model" and _test_path(PurePosixPath(path.lower())))
    result, target_layers = {}, {}
    candidates = set()
    for node in snapshot["nodes"]:
        if node["type"] not in {"Symbol", "DataModel"}:
            continue
        file_layer = layers[node["path"]]["layer"]
        if file_layer == "測試" or node["path"] in tests:
            continue
        node_id = node["id"]
        target_layers[node_id] = file_layer
        if node["type"] != "Symbol" or node.get("declaration") not in FUNCTION_DECLARATIONS:
            continue
        named = _name_layer(node["name"], file_layer)
        if named and named != file_layer:
            result[node_id] = named
            target_layers[node_id] = named
        elif not named and file_layer not in {"入口", "流程"}:
            candidates.add(node_id)

    # Only name and file labels contribute to a caller, regardless of traversal order.
    called = defaultdict(set)
    for edge in snapshot.get("edges", []):
        if edge["type"] == "CALLS" and edge["source"] in candidates:
            called[edge["source"]].add(target_layers.get(edge["target"]))
    for caller, targets in called.items():
        if {"規則", "資料"} <= targets:
            result[caller] = "流程"
    return result


def matching_layers(snapshot, saved):
    files = snapshot["files"]
    return {path: item for path, item in (saved or {}).items()
            if path in files and item.get("blob") and item["blob"] == files[path].get("blob")}


def resolve_layers(snapshot, saved):
    result = {path: {**item, "source": "local"} for path, item in local_layers(snapshot).items()}
    for path, item in matching_layers(snapshot, saved).items():
        result[path] = {"layer": item["layer"], "side": item["side"], "source": "model", "reason": item["reason"]}
    return result
