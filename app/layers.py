"""Infer file and symbol responsibilities and reuse blob-verified map labels."""
from collections import defaultdict
from pathlib import PurePosixPath
from posixpath import splitext
import re

LAYERS = ("入口", "流程", "規則", "資料", "測試")
SIDES = ("前端", "後端", "無")

FRONT_EXTENSIONS = {".svelte", ".vue", ".jsx", ".tsx", ".html", ".css", ".scss"}
BACK_EXTENSIONS = {".py", ".java", ".go", ".cs", ".rb", ".php", ".kt", ".scala", ".rs"}
SCRIPT_EXTENSIONS = {".js", ".ts", ".mjs", ".cjs"}
CODE_EXTENSIONS = FRONT_EXTENSIONS | BACK_EXTENSIONS | SCRIPT_EXTENSIONS | {
    ".c", ".h", ".cpp", ".hpp", ".cc", ".swift", ".dart", ".sql", ".sh", ".ps1", ".lua",
    ".ex", ".exs", ".fs", ".r", ".sass", ".less", ".htm", ".m", ".pl",
}
FRONT_DIRS = {"web", "frontend", "client", "ui", "public", "static", "components", "screens", "hooks",
              "composables", "redux", "slices", "stores", "pages"}
TEST_DIRS = {"test", "tests", "__tests__", "spec", "e2e", "cypress", "playwright"}
TEST_NAME = re.compile(r"^test[-_]|tests?$|[._-]spec$|^conftest$")
ENTRY_NAMES = {"main", "__main__", "server", "cli", "urls", "routes"}
ENTRY_EXTENSIONS = {".vue", ".html", ".svelte"}
OTHER_NAMES = {"__init__", "settings", "config", "constants", "types", "configuration"}
FUNCTION_DECLARATIONS = {"function_definition", "method_definition", "method_declaration",
                         "function_declaration", "generator_function_declaration", "variable_declarator"}
SYMBOL_PREFIXES = {
    "規則": {"validate", "check", "verify", "parse", "normalize", "sanitize", "format", "calculate",
             "compute", "resolve", "is", "has", "can"},
    "資料": {"select", "insert", "update", "delete", "upsert", "query", "load", "save", "persist", "list"},
}
FRONT_RULES = {
    "資料": {"api", "services", "client", "http", "graphql"},
    "入口": {"components", "component", "pages", "page", "views", "screens", "layouts"},
    "規則": {"utils", "formatters", "validators", "lib", "helpers", "guard", "guards"},
    "流程": {"store", "stores", "composables", "hooks", "state", "slice", "slices", "redux", "handlers",
             "context", "provider", "reducers", "effects"},
}
RULES = {
    "資料": {"repository", "repositories", "repo", "dao", "storage", "store", "db", "database",
             "migrations", "entity", "entities", "persistence", "mapper", "schema", "schemas", "orm",
             "infra", "infrastructure", "adapters", "adapter", "gateways", "gateway", "clients", "client",
             "dto", "serializers", "serializer", "managers", "models", "model"},
    "入口": {"routes", "route", "router", "controllers", "controller", "views", "pages", "cli", "cmd",
             "commands", "endpoints", "http", "components", "entry"},
    "規則": {"domain", "rules", "rule", "policy", "policies", "validators", "validator", "validation",
             "calculator", "specifications", "specification", "valueobjects", "valueobject", "requests"},
    "流程": {"service", "usecases", "usecase", "application", "workflows", "workflow", "interactors",
             "interactor", "jobs", "coordinator", "orchestrator", "session", "manager"},
}

SIGNAL_BYTES = 200 * 1024
JS = SCRIPT_EXTENSIONS | {".tsx", ".jsx", ".vue", ".svelte"}
# Ordered by responsibility. A neutral side leaves the execution environment to the project context.
SIGNALS = (
    ("入口", "後端", {".java", ".kt", ".scala"},
     r"@(?:\w+\.)*(?:RestController|Controller|(?:Request|Get|Post|Put|Patch|Delete)Mapping|Scheduled|KafkaListener)\b"),
    ("入口", "後端", JS,
     r"@(?:Controller|Cron|OnEvent|MessagePattern|EventPattern)\b|"
     r"\b(?:app|router|fastify|server)\.(?:get|post|put|delete|patch|all|route|use)\s*\(|"
     r"\bexport\s+default\s*\{\s*(?:async\s+)?fetch\b|\baddEventListener\s*\(\s*['\"]fetch['\"]|"
     r"\b(?:export\s+(?:const|(?:async\s+)?function)\s+handler|exports\.handler)\b|"
     r"\b(?:from\s*|require\(\s*)['\"]commander['\"]|"
     r"\bexport\s+(?:const|(?:async\s+)?function)\s+(?:GET|POST|PUT|PATCH|DELETE)\b"),
    ("入口", "前端", JS, r"@Component\b"),
    ("入口", "後端", {".py"},
     r"@(?:\w+\.)*(?:route|get|post|put|delete|patch|api_route|task|shared_task|command|group)\b|"
     r"\bdef\s+lambda_handler\s*\(|^(?:from|import)\s+(?:argparse|click|typer)\b|"
     r"\burlpatterns\s*=|\bclass\s+\w+\((?:\w+\.)*(?:APIView|ViewSet|View)\b"),
    ("入口", "後端", {".rb"}, r"<\s*(?:ApplicationController|ActionController::Base)\b|\.routes\.draw\b"),
    ("入口", "後端", {".php"}, r"\bRoute::|\bextends\s+Controller\b"),
    ("入口", "後端", {".go"},
     r"\b(?:http\.Handle(?:Func)?|\w+\.(?:GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete))\s*\(\s*[\"']/"
     r"|github\.com/spf13/cobra\b|\bcobra\.Command\b"),
    ("入口", "後端", {".cs"}, r"\[(?:ApiController|Http(?:Get|Post|Put|Delete|Patch))\b|\.Map(?:Get|Post|Put|Delete|Patch)\s*\("),
    ("資料", "後端", {".java", ".kt", ".scala"}, r"@(?:\w+\.)*(?:Repository|Entity)\b|\bextends\s+(?:Jpa|Crud)Repository\b"),
    ("資料", "後端", {".py"},
     r"\bclass\s+\w+\(\s*(?:models\.(?:Model|Manager)|DeclarativeBase)\b|\bdeclarative_base\s*\(|"
     r"^[ \t]*(?:from|import)\s+(?:sqlite3|psycopg2?|sqlalchemy|redis|boto3|requests|httpx|supabase|pymongo)\b"),
    ("資料", "後端", {".rb"}, r"<\s*(?:ApplicationRecord|ActiveRecord::Base)\b"),
    ("資料", "後端", {".php"}, r"\bextends\s+Model\b"),
    ("資料", "後端", {".go"}, r'"(?:database/sql|gorm.io/gorm)"'),
    ("資料", "後端", JS, r"@Entity\b|\bPrismaClient\b|(?:from\s*|require\(\s*|import\s*)['\"](?:mongoose|@prisma/client|prisma|redis|typeorm)['\"]"),
    ("資料", "前端", JS, r"\b(?:localStorage|indexedDB|sessionStorage|HttpClient)\b|\buseQuery\s*\("),
    ("資料", None, JS,
     r"(?:from\s*|require\(\s*|import\s*)['\"](?:axios|@supabase/supabase-js)['\"]|\baxios\.|"
     r"(?<!function )\bfetch\s*\(\s*[^)\s]|\b(?:gql|graphql)\s*[\x60(]\s*(?:query|mutation)\b"),
    ("流程", "後端", {".java", ".kt", ".scala"}, r"@(?:\w+\.)*Service\b"),
    ("流程", "前端", JS,
     r"\b(?:defineStore|createSlice|createContext|createStore|configureStore|createReducer)\s*\(|"
     r"\b(?:from\s*|require\(\s*)['\"](?:vuex|@ngrx/[^'\"]+)['\"]|@angular/core['\"][\s\S]*@Injectable\b"),
    ("流程", "後端", JS, r"@Injectable\b"),
    ("規則", None, JS, r"(?:from\s*|require\(\s*)['\"](?:zod|yup)['\"]|\b(?:z|yup)\.object\s*\("),
)


def framework_signal(path, text):
    suffix = PurePosixPath(path).suffix.lower()
    if not is_implementation(path):
        return None
    prefix = text[:SIGNAL_BYTES].encode("utf-8")[:SIGNAL_BYTES].decode("utf-8", "ignore")
    prefix = re.sub(r"(?m)^[ \t]*(?://|#).*", "", prefix)
    for layer, side, extensions, pattern in SIGNALS:
        if suffix in extensions and re.search(pattern, prefix, re.MULTILINE):
            return {"layer": layer, "side": side}
    return None


def is_implementation(path, data=None):
    return splitext(path)[1].lower() in CODE_EXTENSIONS and not _other(PurePosixPath(path.lower()), data or {})


def _test_path(path):
    return TEST_NAME.search(path.stem) or not TEST_DIRS.isdisjoint(path.parts[:-1])


def _other(path, data):
    if path.name == "routes.rb":  # Rails keeps route registrations under config/.
        return False
    return (data.get("types_only") or path.name.endswith(".d.ts") or path.stem in OTHER_NAMES
            or path.stem.endswith((".config", "_config", "-config"))
            or not {"config", "settings", "constants", "types", "scripts"}.isdisjoint(path.parts[:-1]))


def _side(path, directories):
    if path.suffix in BACK_EXTENSIONS:
        return "後端"
    if path.stem == "route" and {"app", "api"} <= directories:
        return "後端"
    if path.suffix in FRONT_EXTENSIONS or directories & FRONT_DIRS:
        return "前端"
    if path.suffix in SCRIPT_EXTENSIONS:
        if directories & {"backend", "server"} or path.stem == "server":
            return "後端"
        if path.stem.endswith((".component", ".guard")):
            return "前端"
    return None


def _layer(path, directories, side, kinds, hex_apps):
    if "API" in kinds:
        return "入口"
    if "DataModel" in kinds:
        return "資料"
    stem = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "-", path.stem).lower()
    fragments = directories | set(re.split(r"[._-]", stem))
    fragments.add(stem.replace("_", "").replace("-", ""))
    fragments.update(part.replace("_", "").replace("-", "") for part in directories)
    if side == "前端":
        if path.suffix in ENTRY_EXTENSIONS or stem == "app":
            return "入口"
        if re.match(r"use[A-Z]", path.stem):
            return "流程"
        for layer, names in FRONT_RULES.items():
            if fragments & names:
                return layer
    if path.stem.lower() in ENTRY_NAMES:
        return "入口"
    if side == "後端" and fragments & {"handlers", "handler"}:
        return "入口"
    if "domain" in directories and fragments & {"entity", "entities"}:
        return "規則"
    if path.suffix == ".php" and "requests" in directories:
        return "規則"
    for layer, names in RULES.items():
        if fragments & names:
            return layer
    if side == "後端" and ("services" in fragments or any(p in hex_apps for p in path.parents)):
        return "流程"
    return None


def local_layers(snapshot):
    handlers = {edge["source"] for edge in snapshot.get("edges", []) if edge["type"] == "HANDLES"}
    kinds = defaultdict(set)
    for node in snapshot.get("nodes", []):
        if node.get("direction") != "outbound":
            kinds[node["path"]].add(node["type"])
        if node.get("id") in handlers:
            kinds[node["path"]].add("API")

    files = snapshot["files"]
    paths = {name: PurePosixPath(name) for name in files if splitext(name)[1].lower() in CODE_EXTENSIONS}
    # An app directory alone is also common in projects with no application layer.
    hex_apps = {p.parent / "app" for path in paths.values() for p in path.parents
                if p.name.lower() in {"infra", "infrastructure", "entry", "adapters"}}
    result = {name: {"layer": None, "side": None} for name in files}
    pending = {}
    script_sides = set()
    for name, path in paths.items():
        data = files[name] if isinstance(files, dict) else {}
        lower = PurePosixPath(name.lower())
        directories = set(lower.parts[:-1])
        signal = data.get("signal") or {}
        side = signal.get("side") or _side(lower, directories)
        if "Test" in kinds[name] or _test_path(lower):
            result[name] = {"layer": "測試", "side": side}
        elif not _other(lower, data):
            pending[name] = (directories, signal.get("layer"), side)
            if lower.suffix in JS and side and not (lower.stem == "route" and "app" in directories):
                script_sides.add(side)
    sides = {name: label["side"] for name, label in result.items() if label["layer"] == "測試"}
    for name, (directories, signal, side) in pending.items():
        path = paths[name]
        if not side and path.suffix.lower() in SCRIPT_EXTENSIONS and len(script_sides) == 1:
            side = next(iter(script_sides))
        if not side and "api" in directories and path.suffix.lower() in SCRIPT_EXTENSIONS:
            side = "後端"
        sides[name] = side
    # Side decides how ambiguous words such as services or handlers are read, so settle it first.
    _inherit_import_side(snapshot, sides)
    for name, side in sides.items():
        if name in pending:
            directories, signal, _ = pending[name]
            layer = signal or _layer(paths[name], directories, side, kinds[name], hex_apps)
            result[name] = {"layer": layer, "side": side}
        else:
            result[name]["side"] = side
    return result


def _inherit_import_side(snapshot, sides):
    """A file without a side signal runs where the code it imports runs, else where its importers run."""
    paths = {node["id"]: node["path"] for node in snapshot.get("nodes", []) if node["type"] == "File"}
    imports, importers = defaultdict(list), defaultdict(list)
    for edge in snapshot.get("edges", []):
        if edge["type"] == "IMPORTS" and edge["source"] in paths and edge["target"] in paths:
            source, target = paths[edge["source"]], paths[edge["target"]]
            imports[source].append(target)
            importers[target].append(source)

    def majority(names):
        found = [sides[name] for name in names if sides.get(name)]
        return max(sorted(set(found)), key=found.count) if found else None

    for _ in range(3):  # Settle chains such as test -> page -> api client.
        changed = False
        for name in sides:
            if sides[name] is not None:
                continue
            side = majority(imports[name]) or majority(importers[name])
            if side:
                sides[name], changed = side, True
        if not changed:
            break


def entry_paths(layers):
    paths = defaultdict(list)
    for name, label in layers.items():
        if label["layer"] == "入口" and label["side"]:
            paths[label["side"]].append(name)
    return {side: sorted(names) for side, names in paths.items()}


def reading_hints(snapshot):
    return {side: names[:15] for side, names in entry_paths(local_layers(snapshot)).items()}


def _name_layer(name):
    prefix = re.split(r"_|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", name, maxsplit=1)[0].lower()
    for layer, words in SYMBOL_PREFIXES.items():
        if prefix in words:
            return layer
    return None


def symbol_layers(snapshot, layers, saved=None):
    labels = matching_layers(snapshot, saved, symbols=True)
    result, target_layers = {}, {}
    candidates = set()
    for node in snapshot["nodes"]:
        if node["type"] not in {"Symbol", "DataModel"}:
            continue
        path, node_id = node["path"], node["id"]
        file_layer = layers[path]["layer"]
        if file_layer == "測試" or not is_implementation(path, snapshot["files"][path]):
            continue
        target_layers[node_id] = file_layer
        if node["type"] != "Symbol" or node.get("declaration") not in FUNCTION_DECLARATIONS:
            continue
        key = path + "#" + node.get("qualified", node["name"])
        if key in labels:
            layer = labels[key]["layer"]
        elif (file_layer == "資料" and path.endswith((".py", ".rb"))
              and node["declaration"] == "method_definition"):
            # Django and Rails models often contain business methods.
            layer = _name_layer(node["name"]) or file_layer
        elif file_layer:
            continue
        else:
            layer = _name_layer(node["name"])
            if not layer:
                candidates.add(node_id)
        if layer and layer != file_layer:
            result[node_id] = layer
            target_layers[node_id] = layer

    # Only direct callees contribute. Never propagate a computed coordinator to its caller.
    called = defaultdict(set)
    for edge in snapshot.get("edges", []):
        if edge["type"] == "CALLS" and edge["source"] in candidates:
            called[edge["source"]].add(target_layers.get(edge["target"]))
    for caller, targets in called.items():
        if {"規則", "資料"} <= targets:
            result[caller] = "流程"
    return result


def matching_layers(snapshot, saved, *, symbols=False):
    if not saved:
        return {}
    files = snapshot["files"]
    result = {}
    for key, item in saved.items():
        path = key.rsplit("#", 1)[0] if symbols else key
        if path in files and item.get("blob") and item["blob"] == files[path].get("blob"):
            result[key] = item
    return result


def resolve_layers(snapshot, saved):
    result = {path: {**item, "source": "local"} for path, item in local_layers(snapshot).items()}
    for path, item in matching_layers(snapshot, saved).items():
        data = snapshot["files"][path]
        if data.get("signal") or result[path]["layer"] == "測試" or not is_implementation(path, data):
            continue
        result[path] = {"layer": item["layer"], "side": item["side"], "source": "model", "reason": item["reason"]}
    return result
