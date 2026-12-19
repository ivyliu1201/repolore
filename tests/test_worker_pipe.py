"""The transport must route replies independently of the long operation lock."""
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import closing
import json
import queue
import subprocess
import sys

import pytest

from app.web_bridge import WorkerProcess


class Pipe:
    def __init__(self):
        self.requests = queue.Queue()
        self.lines = queue.Queue()
        self.stdin = self
        self.stdout = iter(self.lines.get, None)
        self.broken = False

    def poll(self):
        return None

    def write(self, line):
        if self.broken:
            raise BrokenPipeError
        self.requests.put(json.loads(line))

    def flush(self):
        pass

    def receive(self):
        return self.requests.get(timeout=2)

    def reply(self, request, **payload):
        self.lines.put(json.dumps({'id': request['id'], 'ok': True, **payload}) + '\n')


@pytest.fixture
def transport(monkeypatch):
    pipe = Pipe()
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: pipe)
    worker = WorkerProcess()
    worker._start(['worker'])
    with ThreadPoolExecutor() as pool:
        try:
            yield worker, pipe, pool
        finally:
            pipe.lines.put(None)


def test_stop_bypasses_dispatch_lock(transport):
    worker, pipe, pool = transport
    busy = pool.submit(worker.dispatch, {'action': 'ask'})
    ask = pipe.receive()
    stopping = pool.submit(worker.stop_model)
    stop = pipe.receive()
    assert stop['action'] == 'stop'
    pipe.reply(stop, stopped=True)
    assert stopping.result(timeout=1) is True and not busy.done()
    pipe.reply(ask, ok=False, error='已停止，可重試')
    assert busy.result(timeout=1)['ok'] is False


def test_reads_receive_their_own_out_of_order_replies(transport):
    worker, pipe, pool = transport
    first = pool.submit(worker.read_source, {'path': 'first'})
    one = pipe.receive()
    second = pool.submit(worker.read_source, {'path': 'second'})
    two = pipe.receive()
    assert isinstance(one['id'], str) and one['id'] != two['id']
    pipe.reply(two, text=two['path'])
    assert second.result(timeout=1) == {'ok': True, 'text': 'second'}
    assert not first.done()
    pipe.reply(one, text=one['path'])
    assert first.result(timeout=1) == {'ok': True, 'text': 'first'}


@pytest.mark.parametrize('failure', ['eof', 'broken_pipe'])
def test_pipe_failure_wakes_every_waiter_within_one_second(transport, failure):
    worker, pipe, pool = transport
    waiting = [pool.submit(worker.dispatch, {'action': 'ask'}),
               pool.submit(worker.read_source, {}), pool.submit(worker.read_conversation, {})]
    for _ in waiting:
        pipe.receive()
    if failure == 'eof':
        pipe.lines.put(None)
    else:
        pipe.broken = True
        waiting.append(pool.submit(worker.read_source, {}))
    assert not wait(waiting, timeout=1).not_done
    for future in waiting:
        with pytest.raises(RuntimeError):
            future.result()
    with pytest.raises(RuntimeError, match='專案已停止'):
        worker.read_source({})


def test_late_reply_is_discarded_after_timeout(transport):
    worker, pipe, pool = transport
    with pytest.raises(queue.Empty):
        worker.request({'action': 'source'}, timeout=0)
    expired = pipe.receive()
    current = pool.submit(worker.read_source, {})
    request = pipe.receive()
    pipe.reply(expired, text='late')
    pipe.reply(request, text='current')
    assert current.result(timeout=1)['text'] == 'current'


@pytest.mark.skipif(sys.platform != 'win32', reason='Windows native worker')
def test_stopped_native_worker_reads_saved_messages_without_changing_pending(repository, tmp_path, monkeypatch):
    from app.storage import Storage
    from app.workspace.native import NativeProject

    repo, _, write, commit, _ = repository
    write('service.py', 'value = 1\n')
    revision = commit()
    monkeypatch.setenv('REPOLORE_DATA_DIR', str(tmp_path))
    with closing(NativeProject(repo)) as worker:
        worker.dispatch({'action': 'project'})
        conversation = worker.read_conversation({})['conversation']
        with Storage(worker.database) as store:
            store.begin_message(conversation['id'], 'pending', 'Still running', None, revision, None)
    before = worker.database.read_bytes()
    assert worker.read_conversation({})['conversation']['messages'][0]['status'] == 'pending'
    assert worker.database.read_bytes() == before
    with pytest.raises(RuntimeError, match='專案已停止'):
        worker.read_source({})


def test_continuation_request_error_survives_worker_transport(transport):
    worker, pipe, pool = transport
    result = pool.submit(worker.dispatch, {'action': 'ask_continue', 'message_id': 'one'})
    request = pipe.receive()
    pipe.reply(request, ok=False, invalid_request=True, error='此回答未達送出上限')
    with pytest.raises(ValueError, match='此回答未達送出上限'):
        result.result(timeout=1)
