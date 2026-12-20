"""Model catalog reuse and live conversation reads."""
from time import monotonic
import pytest
import subprocess
import sys

from tests.test_build_info import FakeProcess
from tests.test_web import prepare
from app.web_bridge import DockerProject


def test_model_catalog_reuse_is_bounded_copied_and_never_hides_dead_worker(monkeypatch):
    import app.web_bridge as bridge
    monkeypatch.setattr(DockerProject, '_model_catalog', None)
    monkeypatch.setattr(bridge, 'resolve_model', lambda: 'configured')
    monkeypatch.setattr(bridge, 'resolve_reasoning_effort', lambda: 'medium')
    worker = DockerProject.__new__(DockerProject)
    process = FakeProcess(*({'ok': True, 'models': [{'id': name}], 'default': name} for name in 'abcd'))
    monkeypatch.setattr(subprocess, 'Popen', lambda *args, **kwargs: process)
    worker._start(['docker'])
    first = worker.dispatch({'action':'models'})
    first['models'].clear()
    second = worker.dispatch({'action':'models'})
    assert second['models'] == [{'id':'a'}]
    assert len(worker.process.stdin.getvalue().splitlines()) == 1
    DockerProject._model_catalog = (('configured', 'medium'), monotonic()-301, second)
    assert worker.dispatch({'action':'models'})['default'] == 'b'
    monkeypatch.setattr(bridge, 'resolve_model', lambda:'changed')
    assert worker.dispatch({'action':'models'})['default'] == 'c'
    monkeypatch.setattr(bridge, 'resolve_reasoning_effort', lambda: 'low')
    assert worker.dispatch({'action':'models'})['default'] == 'd'
    worker.stopping.set()
    with pytest.raises(RuntimeError,match='停止'):
        worker.dispatch({'action':'models'})
    worker.close()


def test_worker_reads_latest_conversation_and_recovers(repository):
    from app.storage import Storage
    project, revision = prepare(repository)
    project.dispatch({'action':'index'})
    worker = DockerProject.__new__(DockerProject)
    worker._start([sys.executable, '-X', 'utf8', '-m', 'app.web_worker', str(repository[0]),
                   '--database', str(repository[1])])
    try:
        for action in ('prepare', 'yield_preparation'):
            result = worker.dispatch({'action': action, 'commit': revision})
            assert not result['ok'] and result['error'] == '不支援的操作'
        cached = worker.dispatch({'action': 'explanations', 'commit': revision})
        assert cached['ok'] and cached['pending']
        first = worker.read_conversation({})
        with Storage(repository[1]) as store:
            store.begin_message(first['conversation']['id'],'new-message','New live question',None,revision,None,None)
        second = worker.read_conversation({})
        assert second['conversation']['messages'][-1]['question'] == 'New live question'
        source = worker.read_source({'commit':revision,'path':'service.py','start':1,'end':2})
        assert 'def' in source['text']
        with pytest.raises(RuntimeError, match='讀取失敗，可重試'):
            worker.read_source({})
        assert worker.read_conversation({})['conversation'] == second['conversation']
    finally:
        worker.close()
        project.close()
