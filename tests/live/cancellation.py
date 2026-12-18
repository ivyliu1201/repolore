"""Real Docker transport cancellation; controlled stalled worker, no model usage."""
from contextlib import contextmanager
import json
import subprocess
import threading
import time

from app.workspace.coordinator import CancelledOperation, Workspace
from tests.conftest import repository


def docker(*args):
    return subprocess.run(['docker', *args], check=True, capture_output=True,
                          text=True, encoding='utf-8', timeout=30).stdout.strip()


def main():
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('service.py', "def batch_status():\n    return 'ready'\n")
        revision = commit()
        workspace = Workspace(lambda: str(repo))
        volume = None
        thread = None
        try:
            workspace.execute({'action': 'select'})
            volume = workspace.worker.volume
            # Seed validated persistent results with the existing explicit test backend.
            seed = """from app.workspace.project import WebProject
from tests.support.fake_backend import Backend
p = WebProject('/repository', '/data/project.sqlite3', Backend())
p.dispatch({'action': 'consent', 'accepted': True})
project = p.dispatch({'action': 'map'})['project']
node = next(n['id'] for n in project['nodes'] if n['type'] == 'Symbol')
p.dispatch({'action': 'explain', 'node': node, 'commit': project['commit']})
p.close()
"""
            docker('exec', workspace.worker.name, 'python', '-c', seed)
            workspace.execute({'action': 'leave'})
            before = workspace.execute({'action': 'select'})['project']
            node = next(n['id'] for n in before['nodes'] if n['type'] == 'Symbol')
            request = {'action': 'explain', 'node': node, 'commit': revision}
            answer = workspace.execute(request)
            worker = workspace.worker
            # Freeze only this owned fixture worker, simulating a non-returning model.
            docker('exec', worker.name, 'python', '-c', 'import os, signal; os.kill(1, signal.SIGSTOP)')
            outcome = []
            def blocked_request():
                try:
                    workspace.execute({'action': 'map', 'rebuild': True})
                except CancelledOperation:
                    outcome.append('cancelled')
            thread = threading.Thread(target=blocked_request)
            thread.start()
            deadline = time.monotonic() + 5
            while not worker.lock.locked():
                assert time.monotonic() < deadline
                time.sleep(.01)
            started = time.monotonic()
            assert workspace.execute({'action': 'leave'}) == {'project': None}
            seconds = round(time.monotonic() - started, 3)
            thread.join(2)
            assert outcome == ['cancelled'] and not thread.is_alive()
            assert worker.process.poll() is not None and seconds < 15
            after = workspace.execute({'action': 'select'})['project']
            assert after['commit'] == revision and after['overview'] == before['overview']
            assert workspace.execute(request) == answer
            assert git('status', '--porcelain', '--untracked-files=all') == ''
            print(json.dumps({'stop_seconds': seconds, 'late_request': outcome[0],
                              'cached_answer_identical': True, 'overview_identical': True,
                              'source_unchanged': True, 'model_calls': 0}), flush=True)
        finally:
            workspace.close()
            if thread:
                thread.join(2)
            # This volume was created exclusively for the temporary fixture above.
            if volume:
                docker('volume', 'rm', volume)


if __name__ == '__main__':
    main()
