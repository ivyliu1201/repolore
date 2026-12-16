"""Batch calls reduce turns without weakening individual evidence or cache isolation."""
from copy import deepcopy
import json
import threading
from urllib.request import Request, urlopen

import pytest

from app.storage import Storage
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend
from tests.test_web import prepare


def test_core_features_are_small_turns_without_low_priority_methods():
    from app.agent.explanations import preparation_groups
    features = [{'id': f'f{i}', 'type': 'Feature', 'path': 'service.py', 'line': 1, 'end_line': 2,
                 'evidence': [{'path': 'service.py', 'start': 1, 'end': 2}]} for i in range(9)]
    methods = [{'id': f'm{i}', 'type': 'Symbol', 'path': 'service.py', 'line': 1, 'end_line': 2} for i in range(40)]
    snapshot = {'nodes': features + methods, 'files': {'service.py': {'line_count': 2, 'size': 50}}, 'edges': []}
    groups = preparation_groups(snapshot['nodes'], snapshot)
    assert len(groups) <= 2
    assert all(len(group) <= 4 and all(n['type'] == 'Feature' for n in group) for group in groups)
    selected = preparation_groups(snapshot['nodes'], snapshot, 'm39')
    assert selected[0][0]['id'] == 'm39'
    assert all(n['type'] == 'Feature' for n in selected[1])
    remaining = methods[:]
    seen = []
    while remaining:
        groups = preparation_groups(remaining, snapshot)
        assert 1 <= len(groups) <= 2 and all(1 <= len(group) <= 16 for group in groups)
        batch = [n['id'] for group in groups for n in group]
        seen.extend(batch)
        remaining = [n for n in remaining if n['id'] not in batch]
    assert sorted(seen) == sorted(n['id'] for n in methods)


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

class PreparationBackend(BatchBackend):
    def reset(self):
        self.thread_id = None

    def run(self, mode, question, tools, **options):
        if mode != 'prepare':
            return super().run(mode, question, tools, **options)
        self.calls.append((mode, question, tools.revision))
        request = json.loads(question)
        assert request['sources']
        items = []
        for target in request['nodes']:
            span = next(item for item in request['sources'] if item['path'] == target['path']
                        and item['start'] <= target['line'] <= item['end'])
            items.append({'node': target['node'], 'summary': '用途與流程：' + target['name'],
                          'details': ['無參數', '回傳固定狀態', '直接回傳'] if target['method'] else [],
                          'status': 'Verified', 'evidence': [{'source': request['source_paths'].index(span['path']),
                                                           'start': span['start'], 'end': span['end']}], 'risks': []})
        if self.damage:
            self.damage(items)
        return {'answers': items}


@pytest.mark.parametrize('invalid', [False, True])
def test_preparation_validates_summary_sources_when_explicit_claims_exist(repository, invalid):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    def pair(items):
        for item in items:
            item['claims'] = [{'text': '逐項結論', 'status': 'Verified', 'evidence': deepcopy(item['evidence'])}]
            if invalid:
                item['evidence'][0]['end'] = 999
    backend.damage = pair
    try:
        result = project.dispatch({'action': 'prepare', 'commit': sha})
        answers = [x['answer'] for x in result['answers'] if any(c['text'] == '逐項結論' for c in x['answer']['claims'])]
        if invalid:
            assert result['errors'] and not answers
        else:
            assert answers
            assert all(any(c['text'] == answer['summary'] and c['evidence'] for c in answer['claims']) for answer in answers)
    finally:
        project.close()


@pytest.mark.parametrize('invalid', [False, True])
def test_preparation_preserves_explicit_step_evidence_and_rejects_wrong_pair(repository, invalid):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    def pair(items):
        for item in items:
            item['claims'] = [{'text': '流程／讀取狀態', 'status': 'Verified', 'evidence': deepcopy(item['evidence'])}]
            if invalid:
                item['claims'][0]['evidence'][0]['end'] = 999
    backend.damage = pair
    try:
        result = project.dispatch({'action': 'prepare', 'commit': sha})
        model_answers = [x['answer'] for x in result['answers'] if '流程／讀取狀態' in str(x['answer']['claims'])]
        if invalid:
            assert result['errors'] and not model_answers
        else:
            assert model_answers and all(x['reading']['claims'][0]['flow'] for x in model_answers)
    finally:
        project.close()


def test_selected_node_is_dispatched_before_other_features_without_losing_work(repository, monkeypatch):
    import app.agent.explanations as explanations
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    repository[2]('z_selected.py', 'def selected():\n    return 42\n')
    sha = repository[3]()
    current = project.dispatch({'action': 'index'})['project']
    target = next(n for n in current['nodes'] if n['type'] == 'Symbol' and n['name'] == 'selected')
    monkeypatch.setattr(explanations, 'MAX_PREPARATION_NODES', 1)
    dispatched = []
    original = project.preparation.run
    def record(groups, *args):
        dispatched.extend(n['id'] for group in groups for n in group)
        yield from original(groups, *args)
    monkeypatch.setattr(project.preparation, 'run', record)
    try:
        assert current.get('preparation_priority') is True
        project.dispatch({'action': 'prepare', 'commit': sha, 'priority_node': target['id']})
        assert dispatched[0] == target['id']
        while len(project.cached_answers(sha)) < len(current['nodes']):
            result = project.dispatch({'action': 'prepare', 'commit': sha, 'priority_node': target['id']})
            assert result['attempted'] and not result['errors']
        assert len(dispatched) == len(set(dispatched))
        with pytest.raises(ValueError, match='優先'):
            project.prepare({'commit': sha, 'priority_node': 'foreign-node'})
    finally:
        project.close()


def test_negotiated_preparation_loads_cache_in_one_call_and_keeps_old_api(repository):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    current = project.dispatch({'action': 'index'})['project']
    assert current['preparation_version'] == 1
    result = project.dispatch({'action': 'prepare', 'commit': sha})
    first = {item['node'] for item in result['answers']}
    assert all(n['id'] in first for n in current['nodes'] if n['type'] == 'Feature')
    while result['pending']:
        assert not result['errors']
        result = project.dispatch({'action': 'prepare', 'commit': sha})
        assert result['attempted']
        assert not first.intersection(item['node'] for item in result['answers'])
        first.update(item['node'] for item in result['answers'])
    assert len(first) == len(current['nodes'])
    assert not result['errors'] and not result['pending']
    before = len(backend.calls)
    cached = project.dispatch({'action': 'prepare', 'commit': sha, 'cached_only': True})
    assert len(cached['answers']) == len(current['nodes'])
    assert len(backend.calls) == before
    for item in cached['answers']:
        single = project.dispatch({'action': 'explain', 'node': item['node'], 'commit': sha})
        assert single['answer'] == item['answer']
    assert len(backend.calls) == before
    records = [json.loads(line) for line in project.session.timings.path.read_text().splitlines()]
    assert any(r['stage'] == 'model' and r['mode'] == 'prepare' and r['tokens'] is None for r in records)
    assert sum(r['completed'] for r in records if r['stage'] == 'validation') == len(current['nodes'])
    assert any(r['stage'] == 'validation' and r.get('provenance') == 'rules' and r['completed'] > 0 for r in records)
    project.close()


def test_preparation_rejects_wrong_evidence_and_retries_only_missing(repository):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    nodes = project.dispatch({'action': 'index'})['project']['nodes']
    initial = project.dispatch({'action': 'prepare', 'commit': sha})
    backend.damage = lambda items: items[-1]['evidence'][0].update(end=999)
    result = project.dispatch({'action': 'prepare', 'commit': sha})
    # The file depends on this member and must remain pending, not fabricate a
    # complete responsibility summary from the other successful nodes.
    assert len(initial['answers']) + len(result['answers']) == len(nodes) - 2 and len(result['errors']) == 1
    assert result['pending'] == [n['id'] for n in nodes if n['type'] == 'File']
    backend.damage = None
    retry = project.dispatch({'action': 'prepare', 'commit': sha})
    assert {item['node'] for item in retry['answers']} == {item['node'] for item in result['errors']} | set(result['pending'])
    project.close()


def test_old_feature_reading_remains_available_until_verified_replacement(repository):
    backend = PreparationBackend()
    project, revision = prepare(repository, backend)
    nodes = project.dispatch({'action': 'index'})['project']['nodes']
    feature = next(node['id'] for node in nodes if node['type'] == 'Feature')
    request = {'action': 'prepare', 'commit': revision}
    while project.dispatch(request)['pending']:
        pass
    path = project.explanations_path
    project.close()

    saved = json.loads(path.read_text(encoding='utf-8'))
    for item in saved:
        item.pop('metadata', None)  # Existing installations may predate metadata altogether.
        if item['node'] == feature:
            item['answer']['summary'] = '原有功能說明'
    path.write_text(json.dumps(saved), encoding='utf-8')

    project = WebProject(repository[0], repository[1], backend)
    try:
        before = len(backend.calls)
        cached = project.dispatch({**request, 'cached_only': True})
        assert cached['next'] == cached['pending'] == [feature]
        assert {a['node'] for a in cached['answers'] if a.get('needs_style_refresh')} == {feature}
        single = {'action': 'explain', 'commit': revision, 'node': feature}
        assert project.dispatch(single)['needs_style_refresh']
        assert len(backend.calls) == before

        backend.damage = lambda items: items[0]['evidence'][0].update(end=999)
        failed = project.dispatch(request)
        assert [error['node'] for error in failed['errors']] == [feature]
        assert project.dispatch(single)['answer']['summary'] == '原有功能說明'
        assert not project.dispatch({**request, 'exclude': [feature]})['attempted']

        backend.damage = None
        refreshed = project.dispatch(request)
        assert refreshed['attempted'] == [feature] and not refreshed['errors']
        assert not project.dispatch(single).get('needs_style_refresh')
        assert project.dispatch(single)['answer']['summary'] != '原有功能說明'
        assert len(backend.calls) == before + 2
    finally:
        project.close()
    reopened = WebProject(repository[0], repository[1], backend)
    try:
        assert not reopened.dispatch({**request, 'cached_only': True})['pending']
    finally:
        reopened.close()


def test_reuse_revalidates_current_commit_and_invalidates_changed_source(repository):
    backend = PreparationBackend()
    project, first = prepare(repository, backend)
    repository[2]('separate/other.py', 'def other():\n    return 2\n')
    first = repository[3]()
    current = project.dispatch({'action': 'index'})['project']
    target = next(n for n in current['nodes'] if n['type'] == 'Symbol' and n['path'] == 'service.py')
    excluded = [n['id'] for n in current['nodes'] if n['id'] != target['id']]
    result = project.dispatch({'action': 'prepare', 'commit': first, 'exclude': excluded})
    assert len(result['answers']) == 1 and not result['errors']
    before = len(backend.calls)
    repository[2]('separate/other.py', 'def other():\n    return 3\n')
    second = repository[3]()
    project.dispatch({'action': 'index'})
    result = project.dispatch({'action': 'prepare', 'commit': second, 'cached_only': True})
    assert [item['node'] for item in result['answers']] == [target['id']]
    assert result['answers'][0]['answer']['commit'] == second
    assert result['answers'][0]['model'] == 'batch-model'
    assert len(backend.calls) == before + 1  # overview only
    repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
    third = repository[3]()
    project.dispatch({'action': 'index'})
    result = project.dispatch({'action': 'prepare', 'commit': third, 'cached_only': True})
    assert result['answers'] == []
    assert (first, target['id']) in project.explanations
    project.close()


@pytest.mark.parametrize('damage', ['index', 'source', 'method_fields'])
def test_compact_preparation_rejects_invalid_mapping_and_incomplete_method(repository, damage):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    project.dispatch({'action': 'prepare', 'commit': sha})  # Publish the separate core feature turn first.
    def corrupt(items):
        if damage == 'index':
            items[-1]['node'] = -1
        elif damage == 'source':
            items[-1]['evidence'][0]['source'] = 999
        else:
            items[-1]['details'] = []
    backend.damage = corrupt
    result = project.dispatch({'action': 'prepare', 'commit': sha})
    assert result['errors']
    assert all(':Symbol:' not in item['node'] for item in result['answers'])
    assert all(':File:' not in item['node'] for item in result['answers'])
    backend.damage = None
    retry = project.dispatch({'action': 'prepare', 'commit': sha})
    method = next(item['answer'] for item in retry['answers'] if ':Symbol:' in item['node'])
    assert all(title in method['summary'] for title in ('這個方法是什麼', '資料輸入', '資料輸出', '處理流程'))
    assert method['evidence'][0]['path'] == 'service.py'
    project.close()


def test_preparation_save_interruption_keeps_published_cache_and_reopens(repository, monkeypatch):
    from pathlib import Path
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    replace = Path.replace
    def fail(path, target):
        if target == project.explanations_path:
            raise OSError('Synthetic atomic save interruption')
        return replace(path, target)
    monkeypatch.setattr(Path, 'replace', fail)
    with pytest.raises(OSError):
        project.dispatch({'action': 'prepare', 'commit': sha})
    assert not project.explanations and not project.explanations_path.exists()
    project.close()
    monkeypatch.setattr(Path, 'replace', replace)
    reopened = WebProject(repository[0], repository[1], backend)
    result = reopened.dispatch({'action': 'prepare', 'commit': sha})
    assert not result['errors']
    while result['pending']:
        result = reopened.dispatch({'action': 'prepare', 'commit': sha})
        assert result['attempted'] and not result['errors']
    assert len(reopened.cached_answers(sha)) == len(reopened.project()['nodes'])
    reopened.close()


def test_two_preparation_sessions_isolate_threads_and_publish_partial_success(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('service.py', ''.join(f'def method_{i}():\n    return {i}\n' for i in range(70)))
    sha = commit()
    from app.indexer import index_repository
    index_repository(repo, database)
    entered = [threading.Event(), threading.Event()]
    release = [threading.Event(), threading.Event()]
    saved = threading.Event()
    paths, options, backends = [], [], []
    calls = []

    class IsolatedBackend(PreparationBackend):
        def run(self, mode, question, tools, **kwargs):
            slot = backends.index(self)
            paths.append(str(tools.evidence_log))
            options.append(kwargs)
            assert self.on_thread is None and self.on_model is None
            calls.extend(n['name'] for n in json.loads(question)['nodes'])
            entered[slot].set()
            assert release[slot].wait(10)
            if slot == 1:
                raise RuntimeError('Synthetic one-slot failure')
            return super().run(mode, question, tools, **kwargs)

    def factory():
        backend = IsolatedBackend()
        backends.append(backend)
        return backend

    project = WebProject(repo, database, Backend(), preparation_backend_factory=factory)
    project.session.thread_id = 'user-thread'
    nodes = project.project()['nodes']
    excluded = [n['id'] for n in nodes if n['type'] != 'Symbol']
    original_save = project.save_explanations
    saving_threads = []
    def publish(*args, **kwargs):
        saving_threads.append(threading.current_thread().ident)
        original_save(*args, **kwargs)
        saved.set()
    monkeypatch.setattr(project, 'save_explanations', publish)
    results, failures = [], []
    def prepare_turn():
        try:
            results.append(project.dispatch({'action': 'prepare', 'commit': sha, 'exclude': excluded}))
        except Exception as error:
            failures.append(error)
    worker = threading.Thread(target=prepare_turn)
    worker.start()
    try:
        assert all(event.wait(10) for event in entered)
        assert len(backends) == 2 and len(set(paths)) == 2
        release[0].set()
        assert saved.wait(10)  # publish the good group while the other is running
        assert project.explanations and worker.is_alive()
        release[1].set()
        worker.join(10)
        assert not worker.is_alive() and not failures
        result = results[0]
        assert len(result['answers']) == len(result['errors']) == 16
        assert len(result['pending']) == 38 and len(calls) == len(set(calls)) == 32
        assert saving_threads == [worker.ident]
        assert project.session.thread_id == 'user-thread'
        assert all(option == {} for option in options)
        assert len(project.conversation()['messages']) == 0
    finally:
        for event in release:
            event.set()
        worker.join(10)
        project.close()
