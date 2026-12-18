"""Explicit real SDK acceptance for the web worker; uses an owned Python fixture."""
import json
import sys
from contextlib import contextmanager

from app.workspace.project import WebProject
from tests.conftest import repository


def main():
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('README.md', '# 批次狀態服務\n使用 Python 提供批次狀態。\n由入口 main.py 讀取 job_id，呼叫 service.batch_status，回傳 id 與 status。\n文件另規劃分類圖表，但尚未提供圖表實作。\n')
        write('service.py', 'def batch_status(job_id):\n    return {"id": job_id, "status": "ready"}\n')
        write('main.py', 'from service import batch_status\ndef show_status(job_id):\n    return batch_status(job_id)\n')
        write('test_service.py', 'from service import batch_status\ndef test_status():\n    assert batch_status("job-1") == {"id": "job-1", "status": "ready"}\n')
        revision = commit()
        project = WebProject(repo, database)
        try:
            print('Running real SDK overview', flush=True)
            project.dispatch({'action': 'consent', 'accepted': True})
            current = project.dispatch({'action': 'map'})['project']
            assert current['commit'] == revision and current['overview']['evidence']
            assert not current['needs_index']
            selected = next(n for n in current['nodes'] if n['type'] == 'Symbol' and n['name'] == 'batch_status')
            write('service.py', 'def batch_status(job_id):\n    return "UNCOMMITTED_SENTINEL"\n')
            print('Running real SDK method explanation', flush=True)
            answer = project.dispatch({'action': 'explain', 'node': selected['id'], 'commit': revision})['answer']
            print(json.dumps({'overview': current['overview']['summary'], 'features': current['overview']['features'],
                              'explanation': answer['summary'], 'evidence': answer['evidence']}, ensure_ascii=False), flush=True)
            assert answer['commit'] == revision and answer['evidence']
            assert all(word in answer['summary'] for word in ['這個方法是什麼', '資料輸入', '資料輸出', '處理流程'])
            assert 'UNCOMMITTED_SENTINEL' not in json.dumps(answer)
            assert 'service.py' in {e['path'] for e in answer['evidence']}
            for request in ['新增功能：在批次狀態回傳增加 failure_reason 欄位，請評估可行性，列出有證據的程式、測試、文件修改清單與實作順序及驗證。',
                            '刪除功能：移除批次狀態查詢功能，請查呼叫端、共用邏輯、入口與資料依賴，列程式、測試、文件影響及實作順序；不刪除歷史資料。']:
                plan = project.dispatch({'action': 'ask', 'question': request})['answer']
                print(json.dumps({'request': request, 'plan': plan}, ensure_ascii=False), flush=True)
                assert plan['commit'] == revision and plan['evidence']
                assert {'service.py', 'test_service.py', 'README.md'} <= {c['path'] for c in plan['candidates']}
                assert all(plan[key] for key in ['summary', 'impact', 'recommendations', 'verification'])
                assert 'UNCOMMITTED_SENTINEL' not in json.dumps(plan)
            print('PASS: real overview, pinned method, addition and removal plans', flush=True)
        finally:
            project.close()


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
