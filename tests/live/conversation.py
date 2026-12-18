"""Billable web-worker recovery acceptance across real processes; synthetic sources only."""
from contextlib import contextmanager
import hashlib
import json
import os
import subprocess
import sys

from tests.conftest import repository


def worker(repo, database, request):
    result = subprocess.run([sys.executable, '-m', 'app.web_worker', str(repo), '--database', str(database)],
                            input=json.dumps(request, ensure_ascii=False) + '\n', capture_output=True,
                            text=True, encoding='utf-8', env={**os.environ, 'PYTHONUTF8': '1'}, timeout=210)
    assert result.returncode == 0, result.stderr
    response = json.loads(result.stdout)
    assert response['ok'], response.get('error')
    return response


def main():
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('service.py', "def batch_status():\n    return 'ready'\n")
        first = commit()
        before_hash = hashlib.sha256((repo / 'service.py').read_bytes()).hexdigest()
        before_status = git('status', '--porcelain')
        models = worker(repo, database, {'action': 'models'})['models']
        assert models
        chosen = next((m['id'] for m in models if m['default']), models[0]['id'])
        worker(repo, database, {'action': 'consent', 'accepted': True})
        worker(repo, database, {'action': 'map', 'model': chosen})
        worker(repo, database, {'action': 'ask', 'model': chosen, 'message_id': 'remember',
                               'question': '記住本段對話的測試代號為 amber-heron-47，並讀取來源簡短說明 batch_status。'})
        restored = worker(repo, database, {'action': 'conversation'})['conversation']
        assert len(restored['messages']) == 1 and restored['messages'][0]['status'] == 'complete'
        assert restored['model'] == chosen
        followup = worker(repo, database, {'action': 'ask', 'model': chosen, 'message_id': 'followup',
                                          'question': '上一輪指定的測試代號是什麼？在 summary 回答，並重新查證來源事實。'})
        assert 'amber-heron-47' in followup['answer']['summary']
        assert followup['answer']['commit'] == first and followup['answer']['evidence']
        assert hashlib.sha256((repo / 'service.py').read_bytes()).hexdigest() == before_hash
        assert git('status', '--porcelain') == before_status
        write('service.py', "def batch_status():\n    return 'finished'\n")
        second = commit()
        changed = worker(repo, database, {'action': 'ask', 'model': chosen, 'question': '目前狀態回傳什麼？請查證最新 commit。'})
        assert changed['answer']['commit'] == second
        history = worker(repo, database, {'action': 'conversation'})['conversation']
        assert history['messages'][0]['commit'] == first
        assert history['messages'][-1]['commit'] == second
        fresh = worker(repo, database, {'action': 'conversation_new'})['conversation']
        assert fresh['id'] != history['id'] and not fresh['messages']
        if len(models) > 1:
            alternate = next(m['id'] for m in models if m['id'] != chosen)
            switched = worker(repo, database, {'action': 'ask', 'model': alternate, 'question': '簡短說明目前的來源。'})
            assert switched['model'] == alternate
        print(json.dumps({'result': 'PASS', 'models': len(models), 'restored_messages': len(history['messages']),
                          'cross_process_followup': True, 'source_unchanged': True,
                          'two_real_models': len(models) > 1}), flush=True)


if __name__ == '__main__':
    main()
