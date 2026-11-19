from app.indexer import index_repository
from app.storage import Storage
import pytest


def test_python_declarations_follow_ast_scope_for_classes_functions_and_methods():
    from app.parsers.python import parse_python

    source = '''from dataclasses import dataclass
def standalone():
    def inner():
        pass
    class Local:
        def run(self):
            pass
async def asynchronous():
    pass
@dataclass
class Worker:
    def run(self):
        def nested():
            pass
        async def nested_async():
            pass
    async def run_async(self):
        pass
    @staticmethod
    def static_run():
        pass
    @classmethod
    def class_run(cls):
        pass
    def test_ready(self):
        pass
    if True:
        def conditional(self):
            pass
    class Nested:
        async def run(self):
            pass
'''
    result = parse_python('worker.py', source)
    assert {item['qualified']: item.get('declaration') for item in result['nodes']} == {
        'standalone': 'function_definition',
        'standalone.inner': 'function_definition',
        'standalone.Local': 'class_declaration',
        'standalone.Local.run': 'method_definition',
        'asynchronous': 'function_definition',
        'Worker': 'class_declaration',
        'Worker.run': 'method_definition',
        'Worker.run.nested': 'function_definition',
        'Worker.run.nested_async': 'function_definition',
        'Worker.run_async': 'method_definition',
        'Worker.static_run': 'method_definition',
        'Worker.class_run': 'method_definition',
        'Worker.test_ready': 'method_definition',
        'Worker.conditional': 'method_definition',
        'Worker.Nested': 'class_declaration',
        'Worker.Nested.run': 'method_definition',
    }
    assert next(item for item in result['nodes'] if item['qualified'] == 'Worker')['type'] == 'DataModel'
    assert next(item for item in result['nodes'] if item['qualified'] == 'Worker.test_ready')['type'] == 'Test'


def test_spring_api_and_local_call_have_source_locations(repository):
    repo, database, write, commit, _ = repository
    write("src/BatchController.java", '''package example;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/batches")
public class BatchController {
    @GetMapping("/status")
    public String status() { return format(); }
    private String format() { return "ready"; }
}
''')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert snapshot["files"]["src/BatchController.java"]["language"] == "Java"
    assert {"BatchController", "status", "format"} <= {n["name"] for n in snapshot["nodes"]}
    api = next(n for n in snapshot["nodes"] if n["type"] == "API")
    assert api["name"] == "GET /batches/status"
    assert api["line"] == 6
    handles = next(e for e in snapshot["edges"] if e["type"] == "HANDLES")
    assert handles["target"] == api["id"]
    calls = [e for e in snapshot["edges"] if e["type"] == "CALLS"]
    assert len(calls) == 1 and calls[0]["line"] == 7


@pytest.mark.parametrize("lang,extension", [("js", "js"), ("ts", "ts")])
def test_vue_setup_import_and_request_preserve_original_lines(repository, lang, extension):
    repo, database, write, commit, _ = repository
    write(f"src/api.{extension}", "export function fetchStatus() { return fetch('/api/status'); }\n")
    write("src/Batch.vue", f'''<template><button @click="load">Load</button></template>
<script setup lang="{lang}">
import {{ fetchStatus }} from './api';
function load() {{ return fetchStatus(); }}
</script>
''')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert snapshot["files"]["src/Batch.vue"]["language"] == "Vue 3"
    load = next(n for n in snapshot["nodes"] if n["name"] == "load")
    assert load["line"] == 4
    assert any(e["type"] == "IMPORTS" and e["path"] == "src/Batch.vue" for e in snapshot["edges"])
    assert any(e["type"] == "CALLS" and e["source"] == load["id"] for e in snapshot["edges"])
    assert any(n["type"] == "API" and "/api/status" in n["name"] for n in snapshot["nodes"])


@pytest.mark.parametrize("class_route,method_route", [
    ('PREFIX + "/batches"', '"/status"'),
    ('"/batches"', 'PREFIX + "/status"'),
])
def test_dynamic_spring_path_is_not_a_verified_literal(repository, class_route, method_route):
    repo, database, write, commit, _ = repository
    write("Controller.java", f'''import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping({class_route})
class Controller {{
    @GetMapping({method_route})
    public String status() {{ return "ready"; }}
}}
''')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert not any(n["type"] == "API" and n["status"] == "Verified" for n in snapshot["nodes"])


def test_spring_mapping_without_path_uses_class_path(repository):
    repo, database, write, commit, _ = repository
    write("Controller.java", '''import org.springframework.web.bind.annotation.*;
@RequestMapping("/batches")
class Controller {
    @RequestMapping(method = RequestMethod.GET)
    public String status() { return "ready"; }
}
''')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert any(n["type"] == "API" and n["name"] == "GET /batches" for n in snapshot["nodes"])


@pytest.mark.parametrize("extension", ["js", "ts"])
def test_script_parameter_does_not_resolve_to_same_named_import(repository, extension):
    repo, database, write, commit, _ = repository
    write(f"api.{extension}", "export function fetchStatus() { return 'ready'; }\n")
    write("Batch.vue", f'''<script setup lang="{extension}">
import {{ fetchStatus }} from './api';
function load(fetchStatus) {{ return fetchStatus(); }}
</script>
''')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert not any(e["type"] == "CALLS" for e in snapshot["edges"])


def test_java_and_typescript_models_and_partial_errors(repository):
    repo, database, write, commit, _ = repository
    write("Status.java", "package example;\npublic record Status(String status) {}\n")
    write("types.ts", "export interface Status { status: string; }\n")
    write("Broken.java", "public class Broken { public void missing(\n")
    sha = commit()
    result = index_repository(repo, database)
    assert result["state"] == "partial" and any(e["path"] == "Broken.java" for e in result["errors"])
    with Storage(database) as store:
        snapshot = store.snapshot(str(repo.resolve()), sha)
    assert {n["path"] for n in snapshot["nodes"] if n["type"] == "DataModel"} == {"Status.java", "types.ts"}

@pytest.mark.parametrize('expression', [
    'items.filter(x => x.active).length', 'a && b ? "yes" : "no"',
    'items.filter(x => { return x.name !== "}}" }).length',
    'items.filter(x =>\n x.active /* }} */).length',
])
def test_vue_valid_interpolations_keep_script_offsets(expression):
    from app.parsers.vue import parse_vue
    text = '<template><div>{{ ' + expression + ' }}</div></template>\n<script setup>\nfunction load() { return 1; }\n</script>'
    result = parse_vue('Valid.vue', text)
    assert result['errors'] == []
    assert next(n for n in result['nodes'] if n['name'] == 'load')['line'] == text[:text.index('function')].count('\n') + 1


@pytest.mark.parametrize('text', [
    '<template><div>{{ a && }}</div></template>',
    '<template><div></template>',
    '<template><div>{{ a }}</div></template>\n<script setup>\nfunction broken( {\n</script>',
])
def test_vue_genuine_errors_remain(text):
    from app.parsers.vue import parse_vue
    assert parse_vue('Broken.vue', text)['errors']
