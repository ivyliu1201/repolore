"""Coordinate initial and incremental commit-scoped indexing."""
from datetime import datetime, timezone
from app.graph import build_graph
from app.layers import framework_signal, manifest_signal
from app.storage import Storage
from app.repository import Repository, validate_database
from app.source_policy import ExclusionPolicy, content_category
from app.parsers import parse_file

PARSER_VERSION = 'layer-signals-2'
PARSER_BLOCKED = '解析器無法載入，可能遭 Windows 封鎖。仍可閱讀與搜尋來源，更新 RepoLore 後可重試解析'


def snapshot_current(snapshot, policy):
    return policy.matches_snapshot(snapshot) and snapshot.get('parser_version') == PARSER_VERSION


def index_repository(repo, database, revision=None, retry=False, *, select=True):
    repository = Repository(repo)
    validate_database(repository.root, database)
    revision = revision or repository.head()
    with Storage(database) as store:
        root = str(repository.root)
        policy = ExclusionPolicy(store.exclusions(root))
        cached = store.snapshot(root, revision)
        if snapshot_current(cached, policy) and not retry:
            if select:
                store.select_snapshot(root, revision)
            return status_summary({**cached, "parsed_files": 0})
        previous = cached or store.snapshot(root)
    tree = repository.tree(revision)
    files, errors, excluded = {}, [], []
    parsed = 0
    old_files = previous["files"] if previous else {}
    for path, entry in tree.items():
        category = policy.path_category(path)
        if category:
            excluded.append({"path": path, "reason": "Excluded path", "category": category})
            continue
        old = old_files.get(path)
        if (old and old["blob"] == entry["blob"] and previous.get('parser_version') == PARSER_VERSION
                and not (retry and old['errors'])):
            files[path] = old
            errors.extend(old['errors'])
            continue
        try:
            text = repository.read_entry(path, entry)
        except ValueError as error:
            excluded.append({"path": path, "reason": str(error), "category": content_category(str(error))})
            continue
        try:
            parsed += 1
            data = parse_file(path, text)
        except ImportError:
            # Keep the project usable. The existing partial-index retry parses these files again.
            data = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Text",
                    "errors": [{"path": path, "line": 1, "reason": PARSER_BLOCKED}]}
        except SyntaxError as error:
            data = {"nodes": [], "imports": [], "calls": [], "edges": [], "language": "Python",
                    "errors": [{"path": path, "line": error.lineno, "reason": "Syntax error"}]}
        if signal := framework_signal(path, text):
            data["signal"] = signal
        data.update(manifest_signal(path, text))
        data["blob"] = entry["blob"]
        data["size"] = entry["size"]
        data["line_count"] = len(text.splitlines())
        files[path] = data
        errors.extend(data["errors"])
    nodes, edges = build_graph(files, revision)
    snapshot = {"root": str(repository.root), "commit": revision, "state": "partial" if errors else "complete",
                "files": files, "nodes": nodes, "edges": edges, "errors": errors, "excluded": excluded,
                "indexed_at": datetime.now(timezone.utc).isoformat(), "parsed_files": parsed,
                "semantic_state": "pending", "parser_version": PARSER_VERSION,
                "exclusion_fingerprint": policy.fingerprint}
    with Storage(database) as store:
        store.save(snapshot, select=select)
    return status_summary(snapshot)



def status_summary(snapshot):
    return {key: snapshot[key] for key in ("root", "commit", "state", "indexed_at", "parsed_files", "semantic_state")} | {
        "files": len(snapshot["files"]), "nodes": len(snapshot["nodes"]), "edges": len(snapshot["edges"]),
        "languages": sorted({f["language"] for f in snapshot["files"].values()}),
        "errors": snapshot["errors"], "excluded": snapshot["excluded"],
        "limitations": ["Only committed UTF-8 text; files over 1 MB and sensitive content are excluded.",
                        "Only statically resolved relations are Verified; dynamic calls may be unresolved."]}
