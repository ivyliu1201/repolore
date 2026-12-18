from app.indexer import index_repository
from app.storage import Storage


def test_python_declaration_upgrade_preserves_graph_overview_and_explanation_cache(repository):
    import json
    from app.workspace.project import WebProject
    from tests.support.fake_backend import Backend

    repo, database, write, commit, _ = repository
    write('service.py', "def batch_status():\n    return 'ready'\nclass Worker:\n    def run(self):\n        return batch_status()\n")
    revision = commit()
    backend = Backend()
    project = WebProject(repo, database, backend)
    project.dispatch({'action': 'consent', 'accepted': True})
    try:
        project.dispatch({'action': 'index'})
        original = project.dispatch({'action': 'map'})['project']
        requests = [{'action': 'explain', 'node': item['id'], 'commit': revision} for item in original['nodes']
                    if item['type'] == 'Feature' or item['name'] == 'batch_status']
        explanations = [project.dispatch(request) for request in requests]
        saved_path = project.explanations_path
    finally:
        project.close()
    # Recreate a persisted Python index from before declaration metadata existed.
    with Storage(database) as store:
        legacy = store.snapshot(str(repo.resolve()), revision)
        legacy['parser_version'] = 'vue-interpolation-2'
        for item in [*legacy['nodes'], *legacy['files']['service.py']['nodes']]:
            item.pop('declaration', None)
        store.save(legacy)
    saved = json.loads(saved_path.read_text(encoding='utf-8'))
    for item in saved:
        item['metadata']['parser'] = 'vue-interpolation-2'
        item['metadata']['node'].pop('declaration', None)
    saved_path.write_text(json.dumps(saved, ensure_ascii=False), encoding='utf-8')
    calls = len(backend.calls)
    reopened = WebProject(repo, database, backend)
    try:
        assert reopened.project()['needs_index']
        upgraded = reopened.dispatch({'action': 'index'})['project']
        assert not upgraded['needs_index']
        assert upgraded['coverage']['parsed_files'] == 1
        assert upgraded['overview'] == original['overview']
        assert [item['id'] for item in upgraded['nodes']] == [item['id'] for item in original['nodes']]
        assert upgraded['edges'] == original['edges']
        assert {item['qualified']: item.get('declaration') for item in upgraded['nodes'] if item['type'] == 'Symbol'} == {
            'batch_status': 'function_definition', 'Worker': 'class_declaration', 'Worker.run': 'method_definition',
        }
        assert [reopened.dispatch(request) for request in requests] == explanations
        assert not any(item.get('needs_style_refresh') for item in
                       reopened.dispatch({'action': 'explanations', 'commit': revision})['answers'])
        assert len(backend.calls) == calls
        reopened.dispatch({'action': 'index'})
        assert len(backend.calls) == calls
    finally:
        reopened.close()


def test_python_indexes_commit_not_dirty_files_and_persists(repository):
    repo, database, write, commit, git = repository
    write("service.py", "def batch_status():\n    return 'ready'\n")
    write("entry.py", "from service import batch_status\n\ndef handle():\n    return batch_status()\n")
    write("README.md", "Batch status query service")
    write(".env", "PASSWORD=SYNTHETIC_DO_NOT_SEND")
    sha = commit()
    write("service.py", "def uncommitted():\n    pass\n")
    git("add", "service.py")
    write("untracked.py", "def also_uncommitted():\n    pass\n")

    result = index_repository(repo, database)
    assert result["commit"] == sha
    assert result["state"] == "complete"
    assert result["files"] == 3
    assert database.exists()
    from app.storage import Storage
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        names = {node["name"] for node in snapshot["nodes"]}
        assert "batch_status" in names and "handle" in names
        assert "uncommitted" not in names and "also_uncommitted" not in names
        calls = [edge for edge in snapshot["edges"] if edge["type"] == "CALLS"]
        assert len(calls) == 1 and calls[0]["status"] == "Verified"
        assert calls[0]["line"] == 4
        imports = [edge for edge in snapshot['edges'] if edge['type'] == 'IMPORTS']
        assert [(edge['symbol'], edge['alias']) for edge in imports] == [('batch_status', 'batch_status')]
    assert git("diff", "--cached", "--name-only") == "service.py"


def test_partial_python_failure_is_reported_without_losing_good_files(repository):
    repo, database, write, commit, _ = repository
    write("good.py", "def good():\n    return 1\n")
    write("bad.py", "def broken(\n")
    commit()
    result = index_repository(repo, database)
    assert result["state"] == "partial"
    assert any(error["path"] == "bad.py" for error in result["errors"])
    from app.storage import Storage
    with Storage(database) as store:
        assert any(node["name"] == "good" for node in store.snapshot(str(repo.resolve()), result["commit"])["nodes"])


def test_rebound_python_import_is_not_a_verified_call(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def status():\n    return 1\n")
    write("entry.py", "from service import status\ndef handle():\n    status = lambda: 2\n    return status()\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        assert not any(e["type"] == "CALLS" and e["status"] == "Verified" for e in snapshot["edges"])


def test_python_imports_respect_function_scope(repository):
    repo, database, write, commit, _ = repository
    write("first.py", "def status():\n    return 1\n")
    write("second.py", "def status():\n    return 2\n")
    write("entry.py", "def first():\n    from first import status\n    return status()\n"
                      "def second():\n    from second import status\n    return status()\n"
                      "def unresolved():\n    return status()\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        nodes = {n["id"]: n for n in snapshot["nodes"]}
        calls = {(nodes[e["source"]]["name"], nodes[e["target"]]["path"])
                 for e in snapshot["edges"] if e["type"] == "CALLS"}
        assert calls == {("first", "first.py"), ("second", "second.py")}


def test_keyword_parameter_shadows_import(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def status():\n    return 1\n")
    write("entry.py", "from service import status\ndef handle(*, status):\n    return status()\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        assert not any(e["type"] == "CALLS" for e in snapshot["edges"])


def test_module_reassignment_invalidates_import_target(repository):
    repo, database, write, commit, _ = repository
    write("service.py", "def status():\n    return 1\n")
    write("entry.py", "from service import status\nstatus = lambda: 2\ndef handle():\n    return status()\n")
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
        assert not any(e["type"] == "CALLS" for e in snapshot["edges"])
