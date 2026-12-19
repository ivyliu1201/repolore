"""Build and query source-backed relationships; no LLM explanations."""
from pathlib import PurePosixPath
import posixpath


def node(path, kind, name, line=1, end_line=1, **attributes):
    qualified = attributes.pop("qualified", name)
    return {"id": f"{path}:{kind}:{qualified}:{line}", "type": kind, "name": name,
            "qualified": qualified, "path": path, "line": line, "end_line": end_line,
            "status": "Verified", **attributes}


def build_graph(files, revision):
    nodes, edges = [], []
    by_path = {}
    modules = {}
    module_nodes = {}
    for path, data in files.items():
        file_node = node(path, "File", path)
        file_node["language"] = data["language"]
        by_path[path] = file_node
        nodes.append(file_node)
        folder = str(PurePosixPath(path).parent)
        if folder not in module_nodes:
            module_nodes[folder] = node(path, "Module", folder, qualified="directory:" + folder)
            nodes.append(module_nodes[folder])
        edges.append({"source": module_nodes[folder]["id"], "target": file_node["id"], "type": "CONTAINS",
                      "path": path, "line": 1, "status": "Verified"})
        if path.endswith(".py"):
            module = path[:-3].replace("/", ".")
            if module.endswith(".__init__"):
                module = module[:-9]
            modules[module] = path
        if data.get("language") == "Java":
            for item in data["nodes"]:
                if item.get("declaration") in {"class_declaration", "interface_declaration", "record_declaration"}:
                    modules[".".join(filter(None, [data.get("package"), item["qualified"]]))] = path
        for item in data["nodes"]:
            nodes.append(dict(item))
            edges.append({"source": file_node["id"], "target": item["id"], "type": "CONTAINS",
                          "path": path, "line": item["line"], "status": "Verified"})
        edges.extend(dict(edge) for edge in data.get("edges", []))
    symbols = [n for n in nodes if n["type"] in ("Symbol", "Test", "DataModel")]
    # Keep all candidates: an ambiguous name must never become a verified call.
    by_symbol, by_default, by_id = {}, {}, {}
    for symbol in symbols:
        by_symbol.setdefault((symbol['path'], symbol['qualified']), []).append(symbol)
        if symbol.get('default_export'):
            by_default.setdefault(symbol['path'], []).append(symbol)
        by_id.setdefault(symbol['id'], symbol)

    for path, data in files.items():
        imports = {}
        for imp in data.get("imports", []):
            target_path = modules.get(imp["module"])
            if imp["module"].startswith(".") and data["language"] in {"Vue 3", "JavaScript", "TypeScript"}:
                candidate = posixpath.normpath(posixpath.join(posixpath.dirname(path), imp["module"]))
                target_path = next((p for p in [candidate, *[candidate + ext for ext in (".ts", ".js", ".tsx", ".jsx", ".vue")],
                                                 candidate + "/index.ts", candidate + "/index.js"] if p in files), None)
            if target_path:
                imports.setdefault(imp["alias"], []).append((imp, target_path))
                edges.append({"source": by_path[path]["id"], "target": by_path[target_path]["id"],
                              "type": "IMPORTS", "path": path, "line": imp["line"], "status": "Verified",
                              "symbol": imp.get('name', ''), "alias": imp.get('alias', '')})
        for call in data.get("calls", []):
            parts = call["name"].split(".")
            target_path, qualified = path, call["name"]
            if parts[0] in imports:
                scope = call.get("scope", "")
                visible = [(imp, target) for imp, target in imports[parts[0]]
                           if not imp.get("scope") or
                           ((scope == imp["scope"] or scope.startswith(imp["scope"] + "."))
                            and imp["line"] <= call["line"])]
                if visible:
                    depth = max(len(imp.get("scope", "")) for imp, _ in visible)
                    targets = {(target, imp.get("name", "")) for imp, target in visible
                               if len(imp.get("scope", "")) == depth}
                    if len(targets) != 1:
                        continue
                    target_path, imported = targets.pop()
                    qualified = ".".join(filter(None, [imported, *parts[1:]]))
            candidates = by_symbol.get((target_path, qualified), ())
            if qualified == "default":
                candidates = by_default.get(target_path, ())
            if len(candidates) == 1 and not call.get("shadowed"):
                edges.append({"source": call["source"], "target": candidates[0]["id"], "type": "CALLS",
                              "path": path, "line": call["line"], "status": "Verified"})
                caller = by_id.get(call['source'])
                if caller and caller["type"] == "Test":
                    edges.append({**edges[-1], "type": "TESTS"})
    for item in nodes + edges:
        item["commit"] = revision
    return nodes, edges


def related(snapshot, node_id, direction="both", depth=1):
    if direction not in {"incoming", "outgoing", "both"}:
        raise ValueError("direction must be incoming, outgoing or both")
    known = {n["id"]: n for n in snapshot["nodes"]}
    if node_id not in known:
        return {"nodes": [], "edges": [], "truncated": False}
    visited, frontier, selected = {node_id}, {node_id}, []
    for _ in range(min(max(depth, 1), 3)):
        next_frontier = set()
        for edge in snapshot["edges"]:
            if ((direction != "incoming" and edge["source"] in frontier)
                    or (direction != "outgoing" and edge["target"] in frontier)):
                if edge not in selected:
                    selected.append(edge)
                next_frontier.update((edge["source"], edge["target"]))
                if len(selected) >= 100:
                    return {"nodes": [known[n] for n in visited if n in known], "edges": selected,
                            "truncated": True}
        frontier = next_frontier - visited
        visited.update(next_frontier)
    return {"nodes": [known[n] for n in sorted(visited) if n in known], "edges": selected, "truncated": False}


def overlaps_evidence(node, evidence):
    return any(node['path'] == span['path'] and node['line'] <= span['end']
               and node['end_line'] >= span['start'] for span in evidence)


def add_features(snapshot, features, *, changed=(), evidence_commit=None):
    """Replace the overview catalog; responsibility plus source identifies duplicates."""
    old_ids = {n['id'] for n in snapshot['nodes'] if n['type'] == 'Feature'}
    snapshot['nodes'] = [n for n in snapshot['nodes'] if n['id'] not in old_ids]
    snapshot['edges'] = [e for e in snapshot['edges'] if e['source'] not in old_ids and e['target'] not in old_ids]
    seen = set()
    for feature in features[:20]:
        if not feature["evidence"]:
            continue
        identity = (' '.join(feature['description'].casefold().split()),
                    tuple(sorted((e['path'], e['start'], e['end']) for e in feature['evidence'])))
        if identity in seen:
            continue
        seen.add(identity)
        evidence = feature["evidence"][0]
        entity = node(evidence["path"], "Feature", feature["name"], evidence["start"], evidence["end"],
                      description=feature["description"], evidence=feature["evidence"], commit=snapshot["commit"])
        if feature.get("entry"):
            entity["entry"] = feature["entry"]
        entity["status"] = "Inferred"
        snapshot["nodes"] = [n for n in snapshot["nodes"] if n["id"] != entity["id"]]
        snapshot["edges"] = [e for e in snapshot["edges"] if e["target"] != entity["id"]]
        snapshot["nodes"].append(entity)
        if feature['name'] in changed:
            entity.update(implementation_changed=True, evidence_commit=feature.get('verified_commit', evidence_commit))
            continue
        targets = [n for n in snapshot["nodes"] if n["type"] in {"Symbol", "API", "DataModel", "Test"}
                   and overlaps_evidence(n, feature["evidence"])]
        for target in targets:
            snapshot["edges"].append({"source": target["id"], "target": entity["id"], "type": "IMPLEMENTS",
                                      "path": target["path"], "line": target["line"], "status": "Inferred",
                                      "commit": snapshot["commit"]})

