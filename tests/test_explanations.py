"""Single-node evidence, local explanations and commit-scoped cache reuse."""
from contextlib import closing
from copy import deepcopy
import hashlib
import json

import pytest

from app.agent.explanations import validate_explanation
from app.agent.prompt_loader import load_prompt
from app.source_tools import SourceTools
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend, sdk_turn
from tests.test_web import prepare


def test_backend_keeps_single_schema(tmp_path):
    from types import SimpleNamespace as NS
    from app.agent.codex_backend import CodexBackend
    from app.agent.schema import ANSWER_SCHEMA
    calls = []
    class Thread:
        id = 'same-thread'
        def turn(self, prompt, **options):
            assert json.loads(prompt)['source_char_limit'] == 12345
            calls.append(options)
            return sdk_turn('{"answers": []}')
    backend = CodexBackend(tmp_path)
    backend.catalog = [{'id': 'batch-model', 'supported_reasoning_efforts': ['low']}]
    backend.client = NS(close=lambda: None)
    backend.thread = Thread()
    backend.model = 'batch-model'
    backend.revision = 'commit'
    backend.default_effort = 'low'
    try:
        backend.run('explain', 'single', NS(revision='commit', send_limit=12345))
        assert 'unread' in ANSWER_SCHEMA['required']
        assert ANSWER_SCHEMA['properties']['unread']['items']['required'] == ['path', 'reason']
        assert calls[0]['output_schema'] == ANSWER_SCHEMA
        assert all(call['effort'] == 'low' and call['model'] == 'batch-model' for call in calls)
        assert backend.thread.id == 'same-thread'
    finally:
        backend.close()


class ExplanationBackend(Backend):
    model = 'test-model'
    reasoning_effort = 'low'


def test_single_explanation_requires_evidence_for_the_selected_node(repository):
    repository[2]('other.py', 'value = 1\n')
    project, revision = prepare(repository)
    with closing(project):
        project.dispatch({'action': 'index'})
        source = SourceTools(*repository[:2], revision)
        files = {node['path']: node for node in source.snapshot['nodes'] if node['type'] == 'File'}
        answer = Backend().run('explain', 'batch_status', source)
        assert validate_explanation(answer, files['service.py'], source) == answer
        assert validate_explanation(answer, files['other.py'], source) is None
        assert validate_explanation({**answer, 'summary': ' '}, files['service.py'], source) is None


def test_local_explanations_and_single_node_reopen(repository):
    backend = ExplanationBackend()
    project, _ = prepare(repository, backend)
    repository[2]('empty.py', '')
    revision = repository[3]()
    request = {'action': 'explanations', 'commit': revision}
    with closing(project):
        nodes = project.dispatch({'action': 'index'})['project']['nodes']
        ids = {node['id'] for node in nodes}
        method = next(n['id'] for n in nodes if n['type'] == 'Symbol')
        file = next(n['id'] for n in nodes if n['type'] == 'File' and n['path'] == 'service.py')
        empty = next(n['id'] for n in nodes if n['type'] == 'File' and n['path'] == 'empty.py')
        backend.calls.clear()
        cold = project.dispatch(request)
        local = {item['node']: item for item in cold['answers']}
        assert set(cold) == {'total', 'answers', 'pending'} and cold['total'] == len(ids)
        assert set(local) == {n['id'] for n in nodes if n['type'] == 'Module'} | {empty}
        assert local[empty]['answer']['claims'][0]['status'] == 'Unresolved'
        assert all(i['provenance'] == 'rules' and i['model'] is i['reasoning_effort'] is None
                   for i in local.values())
        assert set(cold['pending']) == ids - set(local)
        assert not backend.calls

        single = {'action': 'explain', 'commit': revision, 'node': method}
        result = project.dispatch(single)
        loaded = project.dispatch(request)
        saved = {item['node']: item for item in loaded['answers']}
        assert saved[method] == {'node': method, 'provenance': 'model', **result}
        assert saved[file]['provenance'] == 'derived'
        assert saved[file]['model'] is saved[file]['reasoning_effort'] is None
        assert 'batch_status' in saved[file]['answer']['summary']
        assert saved[file]['answer']['claims'][0]['evidence'] == result['answer']['claims'][0]['evidence']
        assert set(loaded['pending']) == set(cold['pending']) - {method, file}
        assert [mode for mode, *_ in backend.calls] == ['explain']
        records = [json.loads(line) for line in project.session.timings.path.read_text().splitlines()]
        assert any(r['stage'] == 'model' and r['mode'] == 'explain' and r['tokens'] is None for r in records)
        assert sum(r['completed'] for r in records if r['stage'] == 'validation') == len(local) + 1
        before = project.explanations_path.read_bytes()
        for invalid in (None, '', [], '0' * 40):
            with pytest.raises(ValueError, match='索引'):
                project.dispatch({**request, 'commit': invalid})
            assert project.explanations_path.read_bytes() == before

    backend.calls.clear()
    with closing(WebProject(*repository[:2], backend)) as reopened:
        assert reopened.dispatch(request) == loaded
        for item in loaded['answers']:
            assert reopened.dispatch({**single, 'node': item['node']})['answer'] == item['answer']
        assert not backend.calls


@pytest.mark.parametrize('invalid_claim', [0, 1])
def test_invalid_evidence_prevents_publication_until_retry(repository, invalid_claim):
    class Claims(Backend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            if mode == 'explain':
                step = deepcopy(answer['claims'][0])
                step['text'] = '流程／讀取狀態'
                answer['claims'][0]['text'] = answer['summary']
                answer['claims'].insert(0, step)
                if self.invalid:
                    answer['claims'][invalid_claim]['evidence'][0]['end'] = 999
            return answer

    backend = Claims()
    project, revision = prepare(repository, backend)
    with closing(project):
        nodes = project.dispatch({'action': 'index'})['project']['nodes']
        method = next(n['id'] for n in nodes if n['type'] == 'Symbol')
        file = next(n['id'] for n in nodes if n['type'] == 'File')
        request = {'action': 'explain', 'node': method, 'commit': revision}
        backend.invalid = True
        with pytest.raises(ValueError):
            project.dispatch(request)
        pending = project.load_explanations(revision)['pending']
        assert {method, file} <= set(pending)
        backend.invalid = False
        answer = project.dispatch(request)['answer']
        assert answer['reading']['claims'][0]['flow']
        assert answer['claims'][1]['text'] == answer['summary'] and answer['claims'][1]['evidence']
        assert set(project.load_explanations(revision)['pending']) == set(pending) - {method, file}


def test_old_feature_reading_remains_available_until_verified_replacement(repository):
    backend = Backend()
    project, revision = prepare(repository, backend)
    with closing(project):
        project.dispatch({'action': 'index'})
        nodes = project.dispatch({'action': 'map'})['project']['nodes']
        feature = next(node['id'] for node in nodes if node['type'] == 'Feature')
        single = {'action': 'explain', 'commit': revision, 'node': feature}
        project.dispatch(single)
        path = project.explanations_path
    saved = json.loads(path.read_text(encoding='utf-8'))
    saved[0].pop('metadata')
    saved[0]['answer']['summary'] = '原有功能說明'
    path.write_text(json.dumps(saved), encoding='utf-8')
    before = len(backend.calls)
    with closing(WebProject(*repository[:2], backend)) as project:
        cached = project.load_explanations(revision)
        assert feature in cached['pending']
        assert {a['node'] for a in cached['answers'] if a.get('needs_style_refresh')} == {feature}
        assert project.dispatch(single)['needs_style_refresh']
        assert len(backend.calls) == before
        others = [item for item in json.loads(path.read_text(encoding='utf-8')) if item['node'] != feature]
        assert others
        backend.invalid = True
        with pytest.raises(ValueError):
            project.dispatch({**single, 'refresh': True})
        assert project.dispatch(single)['answer']['summary'] == '原有功能說明'
        assert project.load_explanations(revision) == cached
        backend.invalid = False
        project.dispatch({**single, 'refresh': True})
        assert not project.dispatch(single).get('needs_style_refresh')
        assert project.dispatch(single)['answer']['summary'] != '原有功能說明'
        assert len(backend.calls) == before + 2
        assert [item for item in json.loads(path.read_text(encoding='utf-8')) if item['node'] != feature] == others
    with closing(WebProject(*repository[:2], backend)) as reopened:
        assert feature not in reopened.load_explanations(revision)['pending']


@pytest.mark.parametrize('legacy', [False, True])
def test_reuse_revalidates_current_commit_and_invalidates_changed_source(repository, legacy):
    backend = ExplanationBackend()
    project, _ = prepare(repository, backend)
    repository[2]('separate/other.py', 'def other():\n    return 2\n')
    first = repository[3]()
    with closing(project):
        project.dispatch({'action': 'index'})
        current = project.dispatch({'action': 'map'})['project']
        target = next(n['id'] for n in current['nodes'] if n['type'] == 'Symbol' and n['path'] == 'service.py')
        original = project.dispatch({'action': 'explain', 'commit': first, 'node': target})
        path = project.explanations_path
    saved = json.loads(path.read_text(encoding='utf-8'))
    fingerprint = hashlib.sha256((load_prompt('system') + '\n' + load_prompt('explain-node')).encode()).hexdigest()
    assert saved[0]['metadata']['prompt'] == fingerprint
    if legacy:
        saved[0]['metadata']['analysis'] = 'source-groups-6-reading'
        path.write_text(json.dumps(saved), encoding='utf-8')
    with closing(WebProject(*repository[:2], backend)) as project:
        before = len(backend.calls)
        assert project.dispatch({'action': 'explain', 'commit': first, 'node': target}) == original
        repository[2]('separate/other.py', 'def other():\n    return 3\n')
        second = repository[3]()
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        result = project.load_explanations(second)
        answers = {item['node']: item for item in result['answers']}
        if legacy:
            assert target in result['pending'] and target not in answers
        else:
            assert answers[target]['answer']['commit'] == second
            assert answers[target]['model'] == backend.model
            assert answers[target]['reasoning_effort'] == backend.reasoning_effort
            assert answers[target]['provenance'] == 'revalidated'
            assert answers[target]['generated_commit'] == first
        assert len(backend.calls) == before
        repository[2]('service.py', "def batch_status():\n    return 'changed'\n")
        third = repository[3]()
        project.dispatch({'action': 'index'})
        project.dispatch({'action': 'map'})
        result = project.load_explanations(third)
        assert [(mode, revision) for mode, _, revision in backend.calls[before:]] == [('overview', third)]
        assert target in result['pending'] and all(item['node'] != target for item in result['answers'])
        assert (first, target) in project.explanations


def test_local_save_interruption_keeps_published_cache_and_reopens(repository, monkeypatch):
    from pathlib import Path
    backend = Backend()
    project, sha = prepare(repository, backend)
    project.dispatch({'action': 'index'})
    replace = Path.replace
    def fail(path, target):
        if target == project.explanations_path:
            raise OSError('Synthetic atomic save interruption')
        return replace(path, target)
    monkeypatch.setattr(Path, 'replace', fail)
    with pytest.raises(OSError):
        project.dispatch({'action': 'explanations', 'commit': sha})
    assert not project.explanations and not project.explanations_path.exists()
    project.close()
    monkeypatch.setattr(Path, 'replace', replace)
    reopened = WebProject(repository[0], repository[1], backend)
    with closing(reopened):
        result = reopened.load_explanations(sha)
        assert result['answers'] and all(item['provenance'] == 'rules' for item in result['answers'])
        assert reopened.cached_answers(sha) == result['answers']
