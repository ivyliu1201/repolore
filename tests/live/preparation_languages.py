"""Explicit node explanations, warm cache and incremental evidence on existing language fixtures."""
from contextlib import contextmanager
import json
from pathlib import Path
from time import monotonic

from app.workspace.project import WebProject
from app.storage import Storage
from tests.conftest import repository
from tests.live.languages import JAVA, VUE


def run():
    output = Path('/data/preparation-languages')
    output.mkdir(parents=True, exist_ok=True)
    for language in ('python', 'spring-vue'):
        with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
            if language == 'python':
                write('README.md', '# Batch status service\napi.get_batch calls service.batch_status and returns a ready status.\n')
                write('service.py', 'def batch_status(job_id):\n    return {"id": job_id, "status": "ready"}\n')
                write('api.py', 'from service import batch_status\ndef get_batch(job_id):\n    return batch_status(job_id)\n')
                write('test_service.py', 'from service import batch_status\ndef test_status():\n    assert batch_status(1)["status"] == "ready"\n')
                changed = 'service.py'
                change = 'def batch_status(job_id):\n    return {"id": job_id, "status": "finished"}\n'
            else:
                write('README.md', '# Batch status demo\nSpring provides GET /batches/status. Vue 3 displays status using a TypeScript client.\n')
                write('src/BatchController.java', JAVA)
                write('src/BatchStatus.java', 'package example;\npublic record BatchStatus(String status) {}\n')
                write('src/Batch.vue', VUE)
                write('src/api.ts', 'export async function fetchStatus() { return (await fetch("/batches/status")).json(); }\n')
                write('src/types.ts', 'export interface Status { status: string; }\n')
                changed = 'src/BatchController.java'
                change = JAVA.replace('"ready"', '"finished"')
            first = commit()
            results = []
            for phase in ('cold', 'warm', 'new-commit'):
                if phase == 'new-commit':
                    write(changed, change)
                    commit()
                started = monotonic()
                project = WebProject(repo, database)
                before = sum(1 for line in project.session.timings.path.read_text().splitlines() if json.loads(line)['stage'] == 'model') if project.session.timings.path.exists() else 0
                try:
                    project.dispatch({'action': 'consent', 'accepted': True})
                    current = project.dispatch({'action': 'map'})['project']
                    revision = current['commit']
                    with Storage(database) as store:
                        source_bytes = sum(item['size'] for item in store.snapshot(str(repo.resolve()), revision)['files'].values())
                    request = {'action': 'explanations', 'commit': revision}
                    cached = project.dispatch(request)
                    if phase != 'warm':
                        for node in current['nodes']:
                            if node['type'] != 'File' and node['id'] in cached['pending']:
                                project.dispatch({'action': 'explain', 'node': node['id'], 'commit': revision})
                        # Load derived files before requesting files without member explanations.
                        for node_id in project.dispatch(request)['pending']:
                            project.dispatch({'action': 'explain', 'node': node_id, 'commit': revision})
                    loaded = project.dispatch(request)
                    complete = {item['node']: item for item in loaded['answers']}
                    seconds = monotonic() - started
                    timing = [json.loads(line) for line in project.session.timings.path.read_text().splitlines()]
                    calls = sum(item['stage'] == 'model' for item in timing) - before
                    record = {'language': language, 'phase': phase, 'commit': revision, 'seconds': seconds,
                              'nodes': len(current['nodes']), 'files': len(current['files']), 'bytes': source_bytes, 'completed': len(complete),
                              'model_calls': calls, 'reused': len(cached['answers']), 'pending': loaded['pending'],
                              'source_clean': git('status', '--porcelain') == '',
                              'answers': list(complete.values())}
                    results.append(record)
                    (output / (language + '.json')).write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
                    print(json.dumps({k: v for k, v in record.items() if k != 'answers'}), flush=True)
                    assert not loaded['pending'] and set(complete) == {n['id'] for n in current['nodes']}
                    assert all(item['answer']['commit'] == revision and item['answer']['summary'] for item in complete.values())
                    assert record['source_clean']
                    if phase == 'warm':
                        assert calls == 0 and seconds <= 10
                finally:
                    project.close()
            (output / (language + '-timings.jsonl')).write_text(project.session.timings.path.read_text(), encoding='utf-8')


if __name__ == '__main__':
    run()
