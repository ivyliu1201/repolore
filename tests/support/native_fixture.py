"""Keep an owned synthetic Git repository alive for native browser acceptance."""
from contextlib import contextmanager
import json
from pathlib import Path

from app.settings import env
from tests.conftest import repository


def main():
    output = Path('artifacts/frontend') / env('UI_RUN', 'clean-native')
    output.mkdir(parents=True, exist_ok=True)
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('README.md', '# 批次查詢驗收專案\nPython 合成測試服務，api.get_batch 呼叫 service.batch_status，回傳 id 與 ready 狀態。\n')
        write('service.py', 'def batch_status(job_id):\n    return {"id": job_id, "status": "ready"}\n')
        write('api.py', 'from service import batch_status\ndef get_batch(job_id):\n    return batch_status(job_id)\n')
        write('test_service.py', 'from service import batch_status\ndef test_status():\n    assert batch_status("fixture") == {"id": "fixture", "status": "ready"}\n')
        revision = commit()
        info = {'repository': str(repo), 'commit': revision}
        (output / 'fixture.json').write_text(json.dumps(info), encoding='utf-8')
        print(json.dumps(info), flush=True)
        input('Send Enter only after native acceptance finishes: ')


if __name__ == '__main__':
    main()
