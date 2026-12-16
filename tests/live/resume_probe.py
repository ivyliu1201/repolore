"""Explicit real-SDK cross-process probe; operates only on its own fixture/thread."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys

from app.agent.codex_backend import CodexBackend
from app.indexer import index_repository
from app.source_tools import SourceTools
from tests.conftest import repository


def main():
    if len(sys.argv) > 1:
        repo, database, revision, work, phase, thread_id = sys.argv[1:]
        backend = CodexBackend(work)
        backend.thread_id = thread_id or None
        tools = SourceTools(repo, database, revision, Path(work) / 'evidence.jsonl')
        try:
            question = ('讀取 service.py，記住這段對話的測試代號為 amber-heron-47。簡短說明來源。' if phase == 'first'
                        else '上一輪指定的測試代號是什麼？在 summary 回答，並重新讀取 service.py 提供來源事實。')
            answer = backend.run('chat', question, tools)
            print(json.dumps({'thread_id': backend.thread_id, 'summary': answer['summary']}, ensure_ascii=False))
        finally:
            backend.close()
        return
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('service.py', "def batch_status():\n    return 'ready'\n")
        revision = commit()
        index_repository(repo, database)
        thread_id = ''
        for phase in ('first', 'second'):
            work = database.parent / phase
            work.mkdir()
            result = subprocess.run([sys.executable, '-m', 'tests.live.resume_probe', str(repo), str(database), revision,
                                     str(work), phase, thread_id], env={**os.environ, 'PYTHONUTF8': '1'},
                                    capture_output=True, text=True, encoding='utf-8', timeout=210)
            if result.returncode:
                raise RuntimeError('SDK ' + phase + ' probe failed: ' + result.stderr[-1500:])
            answer = json.loads(result.stdout)
            thread_id = answer['thread_id']
            if phase == 'second':
                assert 'amber-heron-47' in answer['summary']
            print('PASS: ' + phase + ' process; current read-only tool configuration accepted', flush=True)


if __name__ == '__main__':
    main()
