"""Batch calls reduce turns without weakening individual evidence or cache isolation."""
from copy import deepcopy
import json
import threading

import pytest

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


def test_empty_file_can_have_an_explicit_unresolved_explanation(repository):
    project, _ = prepare(repository, Backend())
    repository[2]('empty.py', '')
    sha = repository[3]()
    current = project.dispatch({'action': 'index'})['project']
    selected = next(node['id'] for node in current['nodes'] if node['type'] == 'File' and node['path'] == 'empty.py')
    try:
        result = project.dispatch({'action': 'prepare', 'commit': sha,
                                   'exclude': [n['id'] for n in current['nodes'] if n['id'] != selected]})
        assert not result['errors']
        assert [item['node'] for item in result['answers']] == [selected]
        assert result['answers'][0]['answer']['claims'][0]['status'] == 'Unresolved'
    finally:
        project.close()


def test_backend_keeps_single_schema(tmp_path):
    from types import SimpleNamespace as NS
    from app.agent.codex_backend import CodexBackend
    from app.agent.schema import ANSWER_SCHEMA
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
        backend.run('explain', 'single', NS(revision='commit'))
        assert calls[0]['output_schema'] == ANSWER_SCHEMA
        assert all(call['effort'] == 'low' and call['model'] == 'batch-model' for call in calls)
        assert backend.thread_id == 'same-thread'
    finally:
        backend.close()


class PreparationBackend(Backend):
    model = 'batch-model'
    reasoning_effort = None
    damage = None

    def reset(self):
        self.thread_id = None

    def run(self, mode, question, tools, **options):
        if mode != 'prepare':
            return super().run(mode, question, tools)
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


def test_preparation_loads_cache_in_one_call_and_keeps_single_explain(repository):
    backend = PreparationBackend()
    project, sha = prepare(repository, backend)
    current = project.dispatch({'action': 'index'})['project']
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
