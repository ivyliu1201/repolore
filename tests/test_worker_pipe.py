"""The transport must route replies independently of the long operation lock."""
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import closing
import json
import queue
import subprocess
import sys
import threading

import pytest

from app import web_worker
from app.web_bridge import WorkerProcess
from tests.test_explanation_batches import PreparationBackend
from tests.test_web import prepare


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


def test_yield_targets_the_active_prepare_request(transport):
    worker, pipe, pool = transport
    turn = pool.submit(worker.dispatch, {'action': 'prepare'})
    prepare = pipe.receive()
    signal = pool.submit(worker.yield_preparation)
    request = pipe.receive()
    assert request['action'] == 'yield_preparation'
    assert request['id'] != request['target'] == prepare['id']
    pipe.reply(request)
    signal.result(timeout=1)
    assert not turn.done()
    pipe.reply(prepare, interrupted=True)
    assert turn.result(timeout=1)['interrupted']
    assert worker.yield_preparation() is None


def test_worker_reads_and_retries_backend_close_during_preparation(repository, monkeypatch, capsys):
    started, released, interrupted = threading.Event(), threading.Event(), threading.Event()

    class Backend(PreparationBackend):
        ready = False

        def run(self, mode, question, tools, **options):
            if mode == 'prepare':
                started.set()
                assert released.wait(5)
                interrupted.set()
                raise RuntimeError('interrupted')
            return super().run(mode, question, tools, **options)

        def close(self):
            if started.is_set():
                if not self.ready:
                    self.ready = True
                    raise RuntimeError('SDK still starting')
                released.set()

    project, revision = prepare(repository, Backend())
    nodes = project.dispatch({'action': 'index'})['project']['nodes']
    symbol = next(n['id'] for n in nodes if n['type'] == 'Symbol')

    def lines():
        yield json.dumps({'id': 'turn', 'action': 'prepare', 'commit': revision,
                          'exclude': [n['id'] for n in nodes if n['id'] != symbol]})
        assert started.wait(5)
        yield json.dumps({'id': 'read', 'action': 'conversation'})
        yield json.dumps({'id': 'stop', 'action': 'yield_preparation', 'target': 'turn'})

    monkeypatch.setattr(web_worker, 'WebProject', lambda repo, database: project)
    monkeypatch.setattr(web_worker.sys, 'stdin', lines())
    web_worker.main([str(repository[0]), '--database', str(repository[1])])
    replies = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len(replies) == 3 and all(reply['ok'] for reply in replies)
    by_id = {reply['id']: reply for reply in replies}
    assert by_id['read']['conversation']['messages'] == []
    assert interrupted.is_set() and by_id['stop']['ok'] and by_id['turn']['interrupted']
    assert symbol in by_id['turn']['pending'] and not by_id['turn']['errors']


@pytest.mark.skipif(sys.platform != 'win32', reason='Windows native worker')
def test_stopped_native_worker_reads_saved_messages_without_changing_pending(repository, tmp_path, monkeypatch):
    from app.storage import Storage
    from app.workspace.native import NativeProject

    repo, _, write, commit, _ = repository
    write('service.py', 'value = 1\n')
    revision = commit()
    monkeypatch.setenv('PUA_DATA_DIR', str(tmp_path))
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
