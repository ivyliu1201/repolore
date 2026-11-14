"""Batch calls reduce turns without weakening individual evidence or cache isolation."""
from copy import deepcopy
import json
import threading
from urllib.request import Request, urlopen

import pytest

from app.storage import Storage
from app.web import Workspace, create_server
from app.web_worker import WebProject
from tests.support.fake_backend import Backend
from tests.test_web import prepare


class BatchBackend(Backend):
    model = 'batch-model'
    reasoning_effort = None

    def __init__(self):
        super().__init__()
        self.batches = []
        self.damage = None

    def run(self, mode, question, tools, **options):
        if mode != 'explain_batch':
            return super().run(mode, question, tools)
        self.calls.append((mode, question, tools.revision))
        targets = json.loads(question)['nodes']
        self.batches.append([target['node'] for target in targets])
        items = []
        for target in targets:
            node = next(n for n in tools.snapshot['nodes'] if n['id'] == target['node'])
            start, end = node['line'], node['end_line']
            tools.read_source(node['path'], start, end)
            answer = {'commit': tools.revision, 'summary': '獨立說明：' + node['id'],
                      'claims': [{'text': node['name'], 'status': 'Verified',
                                  'evidence': [{'path': node['path'], 'start': start, 'end': end}]}],
                      'candidates': [], 'impact': [], 'recommendations': [], 'risks': [],
                      'verification': [], 'features': []}
            items.append({'node': node['id'], 'answer': answer})
        if self.damage:
            self.damage(items)
        return {'answers': items}


def test_batch_reduces_model_calls_and_preserves_independent_answers(repository, monkeypatch):
    backend = BatchBackend()
    project, sha = prepare(repository, backend)
    try:
        nodes = project.dispatch({'action': 'index'})['project']['nodes']
        before = len(backend.calls)
        def no_graph_rewrite(*args, **kwargs):
            pytest.fail('Explanations must not rewrite the graph or FTS index')
        monkeypatch.setattr(Storage, 'save', no_graph_rewrite)
        result = project.dispatch({'action': 'explain', 'commit': sha, 'nodes': [n['id'] for n in nodes]})
        assert len(backend.calls) - before == 1 < len(nodes)
        assert not result['errors']
        assert {item['node'] for item in result['answers']} == {n['id'] for n in nodes}
        for item in result['answers']:
            assert item['answer']['commit'] == sha
            assert item['node'] in item['answer']['summary']
            assert item['answer']['evidence']
            assert project.dispatch({'action': 'explain', 'node': item['node'], 'commit': sha}) == {
                key: item[key] for key in ('answer', 'model', 'reasoning_effort')}
    finally:
        project.close()


@pytest.mark.parametrize('damage', ['missing', 'bad_commit', 'unread', 'duplicate', 'wrong_node'])
def test_partial_batch_saves_valid_nodes_and_retries_only_failures(repository, damage):
    backend = BatchBackend()
    project, sha = prepare(repository, backend)
    nodes = project.dispatch({'action': 'index'})['project']['nodes']
    ids = [n['id'] for n in nodes]
    def corrupt(items):
        if damage == 'missing':
            items.pop()
        elif damage == 'duplicate':
            items.append(deepcopy(items[-1]))
        elif damage == 'bad_commit':
            items[-1]['answer']['commit'] = '0' * 40
        elif damage == 'wrong_node':
            items[-1]['node'] = 'not-requested'
        else:
            items[-1]['answer']['claims'][0]['evidence'][0]['end'] = 999
    backend.damage = corrupt
    result = project.dispatch({'action': 'explain', 'commit': sha, 'nodes': ids})
    assert {item['node'] for item in result['answers']} == set(ids[:-1])
    assert [item['node'] for item in result['errors']] == ids[-1:]
    saved = deepcopy(result['answers'])
    project.close()
    backend.damage = None
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        result = reopened.dispatch({'action': 'explain', 'commit': sha, 'nodes': ids})
        assert backend.batches[-1] == ids[-1:]
        assert not result['errors']
        assert [item for item in result['answers'] if item['node'] in ids[:-1]] == saved
    finally:
        reopened.close()


def test_batch_cache_keeps_original_model_and_commit(repository):
    backend = BatchBackend()
    project, first = prepare(repository, backend)
    ids = [n['id'] for n in project.dispatch({'action': 'index'})['project']['nodes']]
    request = {'action': 'explain', 'commit': first, 'nodes': ids}
    saved = project.dispatch(request)
    count = len(backend.calls)
    backend.model = 'changed-model'
    assert project.dispatch(request) == saved
    assert len(backend.calls) == count
    repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
    second = repository[3]()
    project.dispatch({'action': 'index'})
    try:
        updated = project.dispatch({**request, 'commit': second})
        assert len(backend.calls) == count + 2
        assert all(item['answer']['commit'] == second and item['model'] == 'changed-model' for item in updated['answers'])
        assert project.dispatch(request) == saved
        assert project.project()['commit'] == second
    finally:
        project.close()


@pytest.mark.parametrize('nodes', [[], ['absent'], ['same', 'same'], ['x'] * 6, 'bad', [None]])
def test_invalid_batch_input_never_calls_model(repository, nodes):
    backend = BatchBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    count = len(backend.calls)
    try:
        with pytest.raises(ValueError):
            project.dispatch({'action': 'explain', 'commit': sha, 'nodes': nodes})
        assert len(backend.calls) == count
    finally:
        project.close()


def test_batch_http_entry_and_reopen_reuse(repository):
    backend = BatchBackend()
    project, sha = prepare(repository, backend)
    workspace = Workspace(lambda: str(repository[0]), lambda path: WebProject(path, repository[1], backend))
    project.close()
    server = create_server(0, workspace)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f'http://127.0.0.1:{server.server_port}'
    def post(path, body):
        request = Request(base + path, data=json.dumps(body).encode(), headers={
            'Content-Type': 'application/json', 'X-PUA-Request': '1'})
        with urlopen(request) as response:
            return json.load(response)
    try:
        post('/api/select-folder', {})
        nodes = post('/api/index', {})['project']['nodes']
        request = {'commit': sha, 'nodes': [n['id'] for n in nodes]}
        saved = post('/api/explain', request)
        assert len(saved['answers']) == len(nodes) and not saved['errors']
        count = len(backend.calls)
        post('/api/leave', {})
        post('/api/select-folder', {})
        assert post('/api/explain', request) == saved
        assert len(backend.calls) == count
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
        workspace.close()


def test_large_source_splits_without_more_than_one_turn_per_request(repository):
    backend = BatchBackend()
    project, _ = prepare(repository, backend)
    repository[2]('service.py', "def batch_status():\n    return 'ready'\n" + '# explanatory line\n' * 450)
    sha = repository[3]()
    current = project.dispatch({'action': 'index'})['project']
    pending = [n['id'] for n in current['nodes']]
    completed = set()
    try:
        while pending:
            before = len(backend.calls)
            result = project.dispatch({'action': 'explain', 'commit': sha, 'nodes': pending})
            assert len(backend.calls) - before == 1
            assert not result['errors']
            assert len(result['pending']) < len(pending)
            completed.update(item['node'] for item in result['answers'])
            pending = result['pending']
        assert completed == {node['id'] for node in current['nodes']}
        assert len(backend.batches) == 3
    finally:
        project.close()


def test_batch_write_failure_does_not_publish_or_destroy_saved_answers(repository, monkeypatch):
    backend = BatchBackend()
    project, sha = prepare(repository, backend)
    ids = [n['id'] for n in project.dispatch({'action': 'index'})['project']['nodes']]
    saved = project.dispatch({'action': 'explain', 'commit': sha, 'nodes': ids[:1]})
    previous_bytes = project.explanations_path.read_bytes()
    from pathlib import Path
    replace = Path.replace
    def fail_cache_replace(path, target):
        if target == project.explanations_path:
            raise OSError('Synthetic disk failure')
        return replace(path, target)
    monkeypatch.setattr(Path, 'replace', fail_cache_replace)
    try:
        with pytest.raises(OSError):
            project.dispatch({'action': 'explain', 'commit': sha, 'nodes': ids[1:]})
        assert project.explanations_path.read_bytes() == previous_bytes
        assert set(project.explanations) == {(sha, ids[0])}
        assert project.dispatch({'action': 'explain', 'commit': sha, 'nodes': ids[:1]}) == saved
    finally:
        project.close()


def test_backend_selects_batch_schema_and_keeps_single_schema(tmp_path):
    from types import SimpleNamespace as NS
    from app.agent.codex_backend import CodexBackend
    from app.agent.schema import ANSWER_SCHEMA, BATCH_ANSWER_SCHEMA
    calls = []
    class Thread:
        id = 'same-thread'
        def run(self, prompt, **options):
            calls.append(options)
            return NS(final_response='{"answers": []}', items=[])
    backend = CodexBackend(tmp_path)
    backend.client = NS(close=lambda: None)
    backend.thread = Thread()
    backend.model = 'batch-model'
    backend.revision = 'commit'
    backend.default_effort = 'low'
    try:
        backend.run('explain_batch', 'batch', NS(revision='commit'))
        backend.run('explain', 'single', NS(revision='commit'))
        assert calls[0]['output_schema'] == BATCH_ANSWER_SCHEMA
        assert calls[1]['output_schema'] == ANSWER_SCHEMA
        assert all(call['effort'] == 'low' and call['model'] == 'batch-model' for call in calls)
        assert backend.thread_id == 'same-thread'
    finally:
        backend.close()


def test_empty_file_can_have_an_explicit_unresolved_explanation(repository):
    class EmptyBackend(BatchBackend):
        def run(self, mode, question, tools, **options):
            if mode != 'explain_batch':
                return super().run(mode, question, tools, **options)
            self.calls.append((mode, question, tools.revision))
            return {'answers': [{'node': target['node'], 'answer': {
                'commit': tools.revision, 'summary': '此檔案為空，沒有可確認的實作流程。',
                'claims': [{'text': '沒有可確認的實作。', 'status': 'Unresolved', 'evidence': []}],
                'candidates': [], 'impact': [], 'recommendations': [], 'risks': [], 'verification': [], 'features': []}}
                for target in json.loads(question)['nodes']]}
    backend = EmptyBackend()
    project, _ = prepare(repository, backend)
    repository[2]('empty.py', '')
    sha = repository[3]()
    current = project.dispatch({'action': 'index'})['project']
    selected = next(node['id'] for node in current['nodes'] if node['type'] == 'File' and node['path'] == 'empty.py')
    try:
        result = project.dispatch({'action': 'explain', 'commit': sha, 'nodes': [selected]})
        assert not result['errors']
        assert [item['node'] for item in result['answers']] == [selected]
    finally:
        project.close()


def test_batch_model_effort_are_applied_and_cached_without_relabeling(repository):
    from tests.test_reasoning import EffortBackend
    backend = EffortBackend()
    project, sha = prepare(repository, backend)
    ids = [n['id'] for n in project.dispatch({'action': 'index', 'model': 'synthetic-b', 'reasoning_effort': 'high'})['project']['nodes']]
    request = {'action': 'explain', 'commit': sha, 'nodes': ids, 'model': 'synthetic-a', 'reasoning_effort': 'low'}
    try:
        saved = project.dispatch(request)
        assert not saved['errors']
        assert backend.used_efforts == ['high', 'low']
        assert all(item['model'] == 'synthetic-a' and item['reasoning_effort'] == 'low' for item in saved['answers'])
        assert project.dispatch({**request, 'model': 'synthetic-b', 'reasoning_effort': 'high'}) == saved
        assert backend.used_efforts == ['high', 'low']
    finally:
        project.close()


def test_project_advertises_batch_support_before_and_after_indexing(repository):
    project, _ = prepare(repository, BatchBackend())
    try:
        assert project.project().get('explanation_batch_size') == 5
        assert project.dispatch({'action': 'index'})['project']['explanation_batch_size'] == 5
    finally:
        project.close()
