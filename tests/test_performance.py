"""Foreground preemption preserves validated work and remains serialized."""
import threading
import uuid
import io
import queue
from types import SimpleNamespace
from time import monotonic
import pytest
import subprocess
import sys

from app.workspace.control import marker
from tests.test_web import prepare
from tests.test_explanation_batches import PreparationBackend
from tests.test_workspace_cancel import workspace_fixture
from app.web_bridge import DockerProject


def test_question_yields_background_before_taking_the_operation_lock(repository):
    workspace, workers = workspace_fixture(repository)
    worker = workers[0]
    started, released = threading.Event(), threading.Event()
    order, outcomes = [], []
    def dispatch(request):
        if request['action'] == 'prepare':
            started.set()
            assert released.wait(3)
            order.append('background published')
            return {'interrupted': True}
        order.append('question')
        return {'answer': 'done'}
    worker.dispatch = dispatch
    worker.yield_preparation = lambda token: (order.append('yield'), released.set())
    thread = threading.Thread(target=lambda: outcomes.append(workspace.execute({'action':'prepare'})))
    thread.start()
    assert started.wait(2)
    try:
        result = workspace.execute({'action':'ask','question':'Explain the source'})
        thread.join(2)
        assert result['waiting_seconds'] < 2
        assert order == ['yield', 'background published', 'question']
        assert outcomes == [{'interrupted': True}]
    finally:
        released.set(); thread.join(2); workspace.close()


def test_slow_yield_channel_does_not_block_project_navigation(repository):
    workspace, workers = workspace_fixture(repository)
    worker = workers[0]
    signalling, signal_release = threading.Event(), threading.Event()
    outcomes = []
    def dispatch(request):
        worker.entered.set()
        worker.release.wait(3)
        return {'interrupted':True}
    def signal(token):
        signalling.set(); signal_release.wait(3)
    worker.dispatch, worker.yield_preparation = dispatch, signal
    def execute(request):
        try:
            workspace.execute(request)
        except RuntimeError as error:
            outcomes.append(str(error))
    background = threading.Thread(target=execute,args=({'action':'prepare'},))
    question = threading.Thread(target=execute,args=({'action':'ask','question':'Explain current source'},))
    background.start(); assert worker.entered.wait(2)
    question.start(); assert signalling.wait(2)
    try:
        start = monotonic()
        assert workspace.execute({'action':'leave'}) == {'project':None}
        assert monotonic()-start < 1
        background.join(2); question.join(2)
        assert len(outcomes)==2 and all('取消' in value for value in outcomes)
    finally:
        signal_release.set(); worker.release.set()
        background.join(2); question.join(2); workspace.close()


def test_cancelled_preparation_keeps_cache_and_can_resume(repository):
    started, released = threading.Event(), threading.Event()
    class Backend(PreparationBackend):
        blocking = True
        def close(self):
            released.set()
        def run(self, mode, question, tools, **options):
            if mode == 'prepare' and self.blocking:
                started.set()
                assert released.wait(3)
                raise RuntimeError('interrupted SDK')
            return super().run(mode, question, tools, **options)
    backend = Backend()
    project, revision = prepare(repository, backend)
    current = project.dispatch({'action':'index'})['project']
    feature = next(n for n in current['nodes'] if n['type']=='Feature')
    cached = project.dispatch({'action':'explain','node':feature['id'],'commit':revision})['answer']
    released.clear()
    token, outcomes = uuid.uuid4().hex, []
    thread = threading.Thread(target=lambda: outcomes.append(project.dispatch({'action':'prepare','commit':revision,'_prepare_token':token})))
    thread.start()
    assert started.wait(2)
    marker(token).touch()
    thread.join(3)
    try:
        assert not thread.is_alive()
        assert outcomes[0]['interrupted'] and outcomes[0]['errors'] == []
        assert project.explanations[(revision,feature['id'])] == cached
        assert not marker(token).exists()
        backend.blocking = False
        for _ in range(10):
            result = project.dispatch({'action':'prepare','commit':revision})
            assert not result['errors']
            if not result['pending']:
                break
        assert len(project.cached_answers(revision)) == len(current['nodes'])
    finally:
        released.set(); project.close()


def test_preparation_signal_before_dispatch_does_not_start_model(repository):
    backend = PreparationBackend()
    project, revision = prepare(repository, backend)
    project.dispatch({'action':'index'})
    token = uuid.uuid4().hex
    marker(token).touch()
    before = len(backend.calls)
    try:
        result = project.dispatch({'action':'prepare','commit':revision,'_prepare_token':token})
        assert result['interrupted'] and not result['errors']
        assert len(backend.calls) == before
        assert result['pending']
    finally:
        project.close()


def test_model_catalog_reuse_is_bounded_copied_and_never_hides_dead_worker(monkeypatch):
    import app.web_bridge as bridge
    monkeypatch.setattr(DockerProject, '_model_catalog', None)
    monkeypatch.setattr(bridge, 'resolve_model', lambda: 'configured')
    worker = DockerProject.__new__(DockerProject)
    worker.lock, worker.stopping = threading.Lock(), threading.Event()
    worker.process = SimpleNamespace(poll=lambda:None, stdin=io.StringIO())
    worker.responses = queue.Queue()
    worker.responses.put({'ok':True,'models':[{'id':'a'}],'default':'a'})
    first = worker.dispatch({'action':'models'})
    first['models'].clear()
    second = worker.dispatch({'action':'models'})
    assert second['models'] == [{'id':'a'}]
    assert len(worker.process.stdin.getvalue().splitlines()) == 1
    DockerProject._model_catalog = ('configured',monotonic()-301,second)
    worker.responses.put({'ok':True,'models':[{'id':'b'}],'default':'b'})
    assert worker.dispatch({'action':'models'})['default'] == 'b'
    monkeypatch.setattr(bridge, 'resolve_model', lambda:'changed')
    worker.responses.put({'ok':True,'models':[{'id':'c'}],'default':'c'})
    assert worker.dispatch({'action':'models'})['default'] == 'c'
    worker.stopping.set()
    with pytest.raises(RuntimeError,match='停止'):
        worker.dispatch({'action':'models'})


def test_reader_process_reuses_latest_conversation_and_recovers(repository, monkeypatch):
    from app.storage import Storage
    project, revision = prepare(repository, PreparationBackend())
    project.dispatch({'action':'index'})
    original = subprocess.Popen
    processes = []
    def launch(command, **options):
        assert command[-1] == '--reader'
        process = original([sys.executable,'-m','app.web_worker',str(repository[0]),'--database',str(repository[1]),'--reader'], **options)
        processes.append(process)
        return process
    monkeypatch.setattr(subprocess, 'Popen', launch)
    worker = DockerProject.__new__(DockerProject)
    worker.stopping = threading.Event()
    worker.process = SimpleNamespace(poll=lambda:None)
    worker.reader_process = None
    worker.reader_lock = threading.Lock()
    worker.name = 'owned-test-reader'
    try:
        first = worker._reader_request({'action':'conversation'})
        with Storage(repository[1]) as store:
            store.begin_message(first['conversation']['id'],'new-message','New live question',None,revision,None,None)
        second = worker._reader_request({'action':'conversation'})
        assert len(processes) == 1
        assert second['conversation']['messages'][-1]['question'] == 'New live question'
        source = worker._reader_request({'action':'source','commit':revision,'path':'service.py','start':1,'end':2})
        assert 'def' in source['text']
        processes[0].kill(); processes[0].wait(timeout=5)
        assert worker._reader_request({'action':'conversation'})['conversation'] == second['conversation']
        assert len(processes) == 2
    finally:
        for process in processes:
            if process.poll() is None:
                process.stdin.close(); process.wait(timeout=5)
        project.close()
