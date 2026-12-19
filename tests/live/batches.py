"""Explicit real SDK single-node acceptance over HTTP, isolated from user projects."""
from contextlib import contextmanager
import json
import threading
import time
from urllib.request import Request, urlopen

from app.agent.codex_backend import CodexBackend
from app.indexer import index_repository
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.project import WebProject
from tests.conftest import repository


def main():
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('service.py', 'def batch_status(job_id):\n    """Return the requested job ID and a fixed ready status."""\n    return {"id": job_id, "status": "ready"}\n\ndef status_label(job_id):\n    return batch_status(job_id)["status"]\n')
        revision = commit()
        index_repository(repo, database, revision)
        calls = []
        def observed_backend():
            backend = CodexBackend(database.parent)
            run = backend.run
            def observed(mode, question, tools, **options):
                event = {'mode': mode}
                calls.append(event)
                started = time.monotonic()
                try:
                    return run(mode, question, tools, **options)
                finally:
                    event['seconds'] = round(time.monotonic() - started, 3)
            backend.run = observed
            return backend
        workspace = Workspace(lambda: str(repo), lambda path: WebProject(
            path, database, backend_factory=observed_backend))
        server = create_server(0, workspace)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f'http://127.0.0.1:{server.server_port}'
        def post(path, body):
            request = Request(base + path, data=json.dumps(body).encode(), headers={
                'Content-Type': 'application/json', 'X-RepoLore-Request': '1'})
            with urlopen(request, timeout=240) as response:
                return json.load(response)
        try:
            current = post('/api/select-folder', {})['project']
            ids = [node['id'] for node in current['nodes']]
            assert 1 < len(ids) <= 5
            request = {'commit': revision}
            cached = post('/api/explanations', request)
            assert not calls
            methods = [n['id'] for n in current['nodes'] if n['type'] == 'Symbol']
            assert methods and set(methods) <= set(cached['pending'])
            for node in methods:
                post('/api/explain', {**request, 'node': node})
            result = post('/api/explanations', request)
            assert not result['pending']
            assert {item['node'] for item in result['answers']} == set(ids)
            for item in result['answers']:
                assert item['answer']['commit'] == revision and item['answer']['evidence']
                assert item['answer']['summary'].strip()
                if ':Symbol:' in item['node']:
                    assert all(title in item['answer']['summary'] for title in ('這個方法是什麼', '資料輸入', '資料輸出', '處理流程'))
            assert [call['mode'] for call in calls] == ['explain'] * len(methods)
            post('/api/leave', {})
            post('/api/select-folder', {})
            assert post('/api/explanations', request) == result
            assert [call['mode'] for call in calls] == ['explain'] * len(methods)
            assert git('status', '--porcelain', '--untracked-files=all') == ''
            assert git('rev-parse', 'HEAD') == revision
            print(json.dumps({'nodes': len(ids), 'model_calls': len(calls), 'calls': calls,
                              'reopen_added_model_calls': 0, 'source_unchanged': True,
                              'answers': result['answers']}, ensure_ascii=False), flush=True)
            print('PASS: single explanations, per-node evidence, HTTP and reopen cache', flush=True)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
            workspace.close()


if __name__ == '__main__':
    main()
