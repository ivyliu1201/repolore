from contextlib import closing
import json

import pytest

from app.feature_map import OVERVIEW_READING_VERSION, changed_features, map_status, merge_update, new_entries
from app.storage import Storage
from app.workspace.knowledge import question_knowledge
from app.workspace.project import WebProject
from tests.support.fake_backend import Backend
from tests.test_web import prepare


def test_feature_map_compares_every_evidence_blob_and_reading_version():
    snapshot = {'commit': 'B', 'files': {'a': {'blob': '1'}, 'b': {'blob': '2'}}}
    overview = {'commit': 'A', 'product_reading_version': OVERVIEW_READING_VERSION,
                'sources': {'a': '1', 'b': 'old'},
                'features': [{'name': 'F1', 'evidence': [{'path': 'a'}, {'path': 'b'}]},
                             {'name': 'F2', 'evidence': [{'path': 'a'}]}]}
    assert map_status(None, snapshot) == 'missing'
    assert map_status(overview, snapshot) == 'outdated'
    assert changed_features(overview, snapshot) == {'F1'}
    overview['commit'] = 'B'
    assert map_status(overview, snapshot) == 'outdated'
    overview['sources']['b'] = '2'
    assert map_status(overview, snapshot) == 'current'
    del overview['product_reading_version']
    assert map_status(overview, snapshot) == 'outdated'


def test_local_index_and_explicit_map_contract(repository):
    backend = Backend()
    project, revision = prepare(repository, backend)
    with closing(project):
        current = project.dispatch({'action': 'index'})['project']
        assert (current['map_source_chars'], current['request_source_chars']) == (120000, 60000)
        assert current['overview'] is None and not current['needs_index']
        assert current['map'] == dict(status='missing', commit=None, changed_features=[])
        for invalid in (1, None, 'yes'):
            with pytest.raises(ValueError, match='布林'):
                project.dispatch(dict(action='map', rebuild=invalid))
        assert backend.calls == []
        first = project.dispatch({'action': 'map'})['project']
        assert first['map'] == dict(status='current', commit=revision, changed_features=[])
        assert project.dispatch({'action': 'map'})['project'] == first
        assert len(backend.calls) == 1
        project.dispatch(dict(action='map', rebuild=True))
        assert [mode for mode, *_ in backend.calls] == ['overview', 'overview']


def test_full_map_outline_and_incremental_unread(repository, monkeypatch):
    _, _, write, commit, _ = repository
    write('worker/src/index.ts', 'export default { async fetch(request) {} };\n')
    write('web/api/client.ts', 'export const request = () => 1;\n')
    write('web/App.vue', '<template>App</template>\n')
    unread = [dict(path='web/App.vue', reason='確認操作入口')]

    class LimitedMap(Backend):
        def run(self, mode, question, tools):
            if len(self.calls) == 2:
                assert tools.sides is None
            else:
                assert tools.sides['web/App.vue'] == '前端'
                assert tools.sides['worker/src/index.ts'] == '後端'
            result = super().run(mode, question, tools)
            if len(self.calls) <= 2:
                with pytest.raises(ValueError, match='送出上限'):
                    tools.read_source('web/App.vue')
                result['unread'] = unread
            return result

    backend = LimitedMap()
    monkeypatch.setattr('app.agent.session.resolve_send_limit', lambda mode: 70)
    project, _ = prepare(repository, backend)
    with closing(project):
        first = project.dispatch(dict(action='map'))['project']
        assert 'reading_hints' not in backend.calls[0][1]
        outline = json.loads(backend.calls[0][1].splitlines()[-1])['reading_outline']
        assert outline['前端'][0]['path'] == 'web/App.vue'
        assert outline['後端'][0]['path'] == 'worker/src/index.ts'
        assert json.loads(backend.calls[1][1].splitlines()[-1])['reading_outline'] == outline
        assert first['overview']['unread'] == unread
        assert first['overview']['sent']['rounds'] == 2
        assert json.loads(backend.calls[1][1].splitlines()[-1])['targets'] == ['web/App.vue', 'worker/src/index.ts']
        write('service.py', 'def batch_status():\n    return 2\n')
        commit()
        updated = project.dispatch(dict(action='map'))['project']
        assert len(backend.calls) == 3
        assert 'reading_outline' not in backend.calls[2][1]
        assert updated['overview']['unread'] == unread
        rebuilt = project.dispatch(dict(action='map', rebuild=True))['project']
        assert json.loads(backend.calls[3][1].splitlines()[-1])['reading_outline'] == outline
        assert len(backend.calls) == 5
        assert rebuilt['overview']['sent']['rounds'] == 2
        assert rebuilt['overview']['unread'] == []


def test_map_sent_items_survive_reopening(repository):
    repo, database, *_ = repository
    project, _ = prepare(repository)
    expected = dict(items=[dict(kind='read', path='service.py', start=1, end=2)],
                    chars=len("1: def batch_status():\n2:     return 'ready'"), limit_reached=False, tokens=None)
    with closing(project):
        assert project.dispatch(dict(action='map'))['project']['overview']['sent'] == expected
    with closing(WebProject(repo, database, Backend())) as reopened:
        assert reopened.project()['overview']['sent'] == expected


class TwoFeatures(Backend):
    def run(self, mode, question, tools):
        result = super().run(mode, question, tools)
        tools.read_source('other.py', 1, 2)
        result['features'][0]['name'] = 'F1'
        result['features'].append(dict(name='F2', description='Other operation',
                                       evidence=[dict(path='other.py', start=1, end=2)]))
        return result


class FeaturesWithoutClaims(TwoFeatures):
    def run(self, mode, question, tools):
        result = super().run(mode, question, tools)
        result['claims'] = []
        return result


def test_changed_files_include_feature_evidence_not_cited_by_claims(repository):
    # The structure panel marks files cited by changed features, not only claim sources.
    repo, database, write, commit, git = repository
    write('other.py', 'def other():\n    return 2\n')
    project, first = prepare(repository, FeaturesWithoutClaims())
    with closing(project):
        project.dispatch({'action': 'map'})
        write('service.py', 'def replacement():\n    return 3\n')
        commit()
        projected = project.dispatch({'action': 'index'})['project']
        files = {f['path']: f['implementation_changed'] for f in projected['files']}
        assert files['service.py'] and not files['other.py']


def test_new_commit_projects_only_unchanged_implementations_and_rebuilds(repository):
    repo, database, write, commit, git = repository
    write('other.py', 'def other():\n    return 2\n')
    backend = TwoFeatures()
    project, first = prepare(repository, backend)
    with closing(project):
        original = project.dispatch({'action': 'map'})['project']['overview']
        assert [(f['sources'], f['verified_commit']) for f in original['features']] == [
            ({path: git('rev-parse', f'{first}:{path}')}, first) for path in ('service.py', 'other.py')]
        write('service.py', 'def replacement():\n    return 3\n')
        second = commit()
        backend.calls.clear()
        projected = project.dispatch({'action': 'index'})['project']
        assert projected['map'] == dict(status='outdated', commit=first, changed_features=['F1'])
        assert projected['overview'] == original and not projected['needs_index']
        nodes = {n['name']: n for n in projected['nodes'] if n['type'] == 'Feature'}
        assert nodes['F1']['implementation_changed'] and nodes['F1']['evidence_commit'] == first
        assert nodes['F1']['path'] == 'service.py' and nodes['F1']['line'] == 1
        assert not nodes['F2'].get('implementation_changed')
        assert {e['target'] for e in projected['edges'] if e['type'] == 'IMPLEMENTS'} == {nodes['F2']['id']}
        assert backend.calls == []
        backend.fail = True
        with pytest.raises(RuntimeError, match='Synthetic'):
            project.dispatch({'action': 'map'})
        assert project.project() == projected
    with closing(WebProject(repo, database, TwoFeatures())) as reopened:
        assert reopened.project() == projected
        updated = reopened.dispatch({'action': 'map'})['project']
        assert updated['map'] == dict(status='current', commit=second, changed_features=[])
        assert updated['overview']['commit'] == second
        assert all('implementation_changed' not in n for n in updated['nodes'])
        assert len([e for e in updated['edges'] if e['type'] == 'IMPLEMENTS']) == 2
        assert 'existing_features' not in reopened.session.backend.calls[0][1].splitlines()[-1]


@pytest.mark.parametrize('missing_snapshot', [False, True])
def test_legacy_map_and_renamed_evidence(repository, missing_snapshot):
    repo, database, write, commit, _ = repository
    write('other.py', 'def other():\n    return 2\n')
    project, first = prepare(repository, TwoFeatures())
    with closing(project):
        overview = project.dispatch({'action': 'map'})['project']['overview']
        for feature in overview['features']:
            del feature['sources'], feature['verified_commit']
        del overview['entries'], overview['summary_commit'], overview['claim_sources']
        project.overview_path.write_text(json.dumps(overview), encoding='utf-8')
        (repo / 'other.py').rename(repo / 'renamed.py')
        commit()
        project.dispatch({'action': 'index'})
    if missing_snapshot:
        with Storage(database) as store, store.connection:
            store.connection.execute('DELETE FROM snapshots WHERE revision=?', (first,))
    with closing(WebProject(repo, database, Backend())) as reopened:
        current = reopened.project()
        expected = ['F1', 'F2'] if missing_snapshot else ['F2']
        assert current['map']['changed_features'] == expected
        assert sorted(n['name'] for n in current['nodes'] if n.get('implementation_changed')) == expected
        assert json.loads(reopened.overview_path.read_text(encoding='utf-8')) == overview
        assert reopened.session.backend.calls == []
        feature = next(n for n in current['nodes'] if n['name'] == 'F2')
        request = dict(action='explain', node=feature['id'], commit=current['commit'])
        result = reopened.dispatch(request)
        assert result['answer']['commit'] == current['commit']
        assert first in reopened.session.backend.calls[0][1]
        assert reopened.dispatch(request) == result
        assert len(reopened.session.backend.calls) == 1
        knowledge = question_knowledge('F2', current, reopened.explanations, current['overview'])
        assert knowledge['related_knowledge'][0]['source_hints'][0]['evidence'] == []


@pytest.mark.parametrize('published', [False, True])
def test_interrupted_map_publication_rolls_back_graph(repository, monkeypatch, published):
    from pathlib import Path

    project, _ = prepare(repository)
    with closing(project):
        project.dispatch({'action': 'index'})
        if published:
            project.dispatch({'action': 'map'})
            repository[2]('service.py', 'def replacement():\n    return 3\n')
            repository[3]()
            project.dispatch({'action': 'index'})
        before = project.project()
        replace = Path.replace

        def interrupt(path, target):
            if target == project.overview_path:
                raise OSError('Interrupted publication')
            return replace(path, target)

        monkeypatch.setattr(Path, 'replace', interrupt)
        with pytest.raises(OSError, match='Interrupted publication'):
            project.dispatch({'action': 'map'})
        after = project.project()
        for key in ('commit', 'map', 'overview', 'nodes', 'edges'):
            assert after[key] == before[key]
        assert project.overview_path.exists() is published
        if published:
            assert json.loads(project.overview_path.read_text(encoding='utf-8')) == before['overview']


EXPORT = 'class Report {\n    @org.springframework.web.bind.annotation.PostMapping("/export")\n    void export() {}\n}\n'


class IncrementalBackend(Backend):
    def __init__(self):
        super().__init__(read=False)
        self.features = [('F1', 'service.py'), ('F2', 'other.py'), ('F3', 'third.py')]

    def run(self, mode, question, tools):
        result = super().run(mode, question, tools)
        result.update(summary='Summary ' + tools.revision, risks=['Risk ' + tools.revision], features=[], claims=[])
        for name, path in self.features:
            tools.read_source(path, 1, 2)
            evidence = [dict(path=path, start=1, end=2)]
            result['features'].append(dict(name=name, description=name + ' at ' + tools.revision, evidence=evidence))
            result['claims'].append(dict(text=name + ' claim ' + tools.revision, status='Verified', evidence=evidence))
        return result


def test_map_layers_follow_read_files_and_blobs(repository):
    repo, database, write, commit, git = repository
    write('misc/util.py', 'def price():\n    return 2\n')
    write('shared.ts', 'export class Amount { value = 0 }\n')
    write('unread.py', 'x = 0\n')
    write('unused.py', 'x = 1\n')
    label = dict(path='misc/util.py', layer='規則', side='後端', reason='計算價格')

    class Layers(IncrementalBackend):
        def run(self, mode, question, tools):
            answer = super().run(mode, question, tools)
            answer['layers'] = [label]
            if 'affected_features' not in question:
                tools.read_source('shared.ts')
                tools.read_source('unused.py')
                answer['layers'].extend([
                    dict(label, path='shared.ts', side='無', layer='資料', reason='定義金額資料模型'),
                    dict(label, path='unused.py'),
                    dict(label, path='unread.py'),
                    dict(label, path='service.py', layer='其他'),
                ])
            return answer

    backend = Layers()
    backend.features = [('Price', 'misc/util.py'), ('Status', 'service.py')]
    project, first = prepare(repository, backend)
    with closing(project):
        assert project.project()['layers'] == {}
        local = project.dispatch(dict(action='index'))['project']['layers']
        assert local['misc/util.py'] == dict(layer=None, side='後端', source='local')
        assert backend.calls == []
        current = project.dispatch(dict(action='map'))['project']
        assert current['map']['status'] == 'current'
        saved = current['overview']['layers']
        assert set(saved) == {'misc/util.py', 'shared.ts', 'unused.py'}
        assert saved['misc/util.py'] == dict(layer='規則', side='後端', reason='計算價格', commit=first,
                                             blob=git('rev-parse', f'{first}:misc/util.py'))
        assert current['layers']['shared.ts'] == dict(layer='資料', side=None, source='model', reason='定義金額資料模型')
        assert current['layers']['misc/util.py'] == dict(layer='規則', side='後端', source='model', reason='計算價格')
        for path in ('unread.py', 'service.py'):
            assert current['layers'][path] == local[path]
        records = [json.loads(line) for line in project.session.timings.path.read_text(encoding='utf-8').splitlines()]
        assert [r['layers_dropped'] for r in records if 'layers_dropped' in r] == [2]

    write('misc/util.py', 'def price():\n    return 4\n')
    (repo / 'unused.py').unlink()
    second = commit()
    backend.features = [('Price', 'misc/util.py')]
    with closing(WebProject(repo, database, backend)) as reopened:
        indexed = reopened.dispatch(dict(action='index'))['project']
        assert indexed['layers']['misc/util.py'] == local['misc/util.py']
        assert indexed['layers']['shared.ts'] == current['layers']['shared.ts']
        assert 'unused.py' not in indexed['layers']
        updated = reopened.dispatch(dict(action='map'))['project']
        assert updated['layers']['misc/util.py']['source'] == 'model'
        merged = updated['overview']['layers']
        assert set(merged) == {'misc/util.py', 'shared.ts'}
        assert merged['shared.ts'] == saved['shared.ts']
        assert merged['misc/util.py']['commit'] == second
        assert merged['misc/util.py']['blob'] == git('rev-parse', f'{second}:misc/util.py')
        with Storage(database) as store:
            store.save_exclusions(str(repo.resolve()), ['shared.ts'])
        assert reopened.project()['layers'] == {}
        write('README.md', 'Updated\n')
        commit()
        updated = reopened.dispatch(dict(action='map'))['project']
        assert 'shared.ts' not in updated['layers']
        assert updated['overview']['layers'] == {'misc/util.py': merged['misc/util.py']}
        assert len(backend.calls) == 2


def test_incremental_layers_replace_unchanged_label_and_drop_unverified_change():
    label = dict(layer='入口', side='前端', reason='顯示頁面', blob='1', commit='A')
    overview = dict(commit='A', features=[], claims=[], summary='', risks=[],
                    layers={'state.ts': label, 'other.ts': label})
    snapshot = dict(commit='B', files={'state.ts': {'blob': '1'}, 'other.ts': {'blob': '2'}})
    answer = dict(features=[], claims=[], layers=[
        dict(path='state.ts', layer='流程', side='前端', reason='管理頁面狀態')])
    updated = merge_update(overview, answer, set(), snapshot)
    assert updated['layers'] == {
        'state.ts': dict(layer='流程', side='前端', reason='管理頁面狀態', blob='1', commit='B')}


def test_reading_upgrade_preserves_layers_and_legacy_map_stays_current(repository):
    repo, database, *_ = repository
    project, _ = prepare(repository)
    with closing(project):
        overview = project.dispatch(dict(action='map'))['project']['overview']
        overview.pop('layers')
        project.overview_path.write_text(json.dumps(overview), encoding='utf-8')
    backend = Backend()
    with closing(WebProject(repo, database, backend)) as reopened:
        current = reopened.dispatch(dict(action='map'))['project']
        assert current['map']['status'] == 'current' and not backend.calls
        assert current['layers'] == {'service.py': dict(layer='流程', side='後端', source='local')}
        old = current['overview']
        old['product_reading_version'] = OVERVIEW_READING_VERSION - 1
        old['layers'] = {'service.py': dict(layer='規則', side='後端', reason='判斷狀態',
                                            commit=old['commit'], blob=old['features'][0]['sources']['service.py'])}
        old['symbol_labels'] = {'service.py#batch_status': dict(
            layer='資料', side='後端', reason='查詢狀態', blob=old['layers']['service.py']['blob'])}
        reopened.overview_path.write_text(json.dumps(old), encoding='utf-8')
    with closing(WebProject(repo, database, backend)) as reopened:
        updated = reopened.dispatch(dict(action='map'))['project']
        assert updated['overview']['symbol_labels'] == old['symbol_labels']
        assert 'existing_features' in backend.calls[-1][1]
        assert 'reading_outline' not in json.loads(backend.calls[-1][1].splitlines()[-1])
        assert updated['overview']['layers'] == old['layers']
        assert updated['layers']['service.py']['source'] == 'model'
        rebuilt = reopened.dispatch(dict(action='map', rebuild=True))['project']
        assert rebuilt['overview']['layers'] == {}
        assert rebuilt['overview']['symbol_labels'] == {}
        assert rebuilt['layers'] == current['layers']


@pytest.fixture
def published_map(repository):
    _, _, write, _, _ = repository
    write('other.py', 'def other():\n    return 2\n')
    write('third.py', 'def third():\n    return 3\n')
    backend = IncrementalBackend()
    project, _ = prepare(repository, backend)
    with closing(project):
        original = project.dispatch(dict(action='map'))['project']['overview']
        project.dispatch(dict(action='disclosures_clear'))
        backend.calls.clear()
        yield project, backend, original


def test_incremental_prompt_merge_and_turn_receipts(repository, published_map):
    _, database, write, commit, git = repository
    project, backend, old = published_map
    write('service.py', 'def batch_status():\n    return 4\n')
    write('Report.java', EXPORT)
    revision = commit()
    backend.features = [('F4', 'Report.java'), ('F1', 'service.py')]
    current = project.dispatch(dict(action='map'))['project']
    (mode, prompt, pinned), = backend.calls
    assert (mode, pinned) == ('overview', revision)
    assert 'other.py' not in prompt and 'third.py' not in prompt
    assert json.loads(prompt.splitlines()[-1]) == dict(
        affected_features=[dict(name='F1', description=old['features'][0]['description'], evidence_paths=['service.py'])],
        new_entries=[dict(type='API', name='POST /export', path='Report.java', line=2)], retained_names=['F2', 'F3'])
    overview = current['overview']
    assert current['map'] == dict(status='current', commit=revision, changed_features=[])
    assert overview['entries'] == [['API', 'Report.java', 'POST /export']]
    assert [f['name'] for f in overview['features']] == ['F1', 'F2', 'F3', 'F4']
    assert overview['features'][1:3] == old['features'][1:]
    for index, path in [(0, 'service.py'), (3, 'Report.java')]:
        feature = overview['features'][index]
        assert feature['description'] == feature['name'] + ' at ' + revision
        assert feature['verified_commit'] == revision
        assert feature['sources'] == {path: git('rev-parse', f'{revision}:{path}')}
    assert [n['name'] for n in current['nodes'] if n['type'] == 'Feature'] == ['F1', 'F2', 'F3', 'F4']
    assert overview['coverage'] == current['coverage']
    assert overview['summary'] == old['summary'] and overview['risks'] == old['risks']
    assert overview['summary_commit'] == old['commit']
    expected = [c['text'] for c in old['claims'][1:]] + ['F4 claim ' + revision, 'F1 claim ' + revision]
    assert [c['text'] for c in overview['claims']] == expected
    assert [c['text'] for c in overview['reading']['claims']] == expected
    assert [e['claim'] for e in overview['evidence']] == expected
    paths = ['Report.java', 'service.py']
    assert overview['sent']['items'] == [dict(kind='read', path=p, start=1, end=2) for p in paths]
    assert json.loads(project.overview_path.read_text(encoding='utf-8'))['sent'] == overview['sent']
    with Storage(database) as store:
        rows = store.connection.execute('SELECT action, revision, path FROM disclosures ORDER BY id')
        assert [tuple(row) for row in rows] == [('map', revision, p) for p in paths]


def test_unrelated_commit_reuses_map_without_sending_and_rebuild_resets_versions(repository, published_map):
    project, backend, old = published_map
    repository[2]('README.md', 'unrelated change\n')
    revision = repository[3]()
    current = project.dispatch(dict(action='map'))['project']
    overview = current['overview']
    assert backend.calls == []
    assert current['map'] == dict(status='current', commit=revision, changed_features=[])
    assert overview['commit'] == revision and overview['summary_commit'] == old['commit']
    assert overview['features'] == old['features']
    assert overview['sent'] == dict(items=[], chars=0, limit_reached=False)
    assert json.loads(project.overview_path.read_text(encoding='utf-8'))['sent'] == overview['sent']
    assert project.read_disclosures({})['disclosures']['total'] == 0
    rebuilt = project.dispatch(dict(action='map', rebuild=True))['project']['overview']
    assert len(backend.calls) == 1 and 'affected_features' not in backend.calls[0][1]
    assert rebuilt['summary_commit'] == revision
    assert [f['verified_commit'] for f in rebuilt['features']] == [revision] * 3


def test_omitted_feature_retries_at_same_commit_and_retained_name_cannot_overwrite(repository, published_map):
    project, backend, old = published_map
    repository[2]('service.py', 'def replacement():\n    return 4\n')
    repository[2]('Report.java', EXPORT)
    revision = repository[3]()
    backend.features = [('F2', 'service.py')]
    current = project.dispatch(dict(action='map'))['project']
    assert current['map'] == dict(status='outdated', commit=revision, changed_features=['F1'])
    assert current['overview']['features'] == old['features']
    node = next(n for n in current['nodes'] if n['name'] == 'F1')
    assert node['implementation_changed'] and node['evidence_commit'] == old['commit']
    assert not any(e['type'] == 'IMPLEMENTS' and e['target'] == node['id'] for e in current['edges'])
    backend.features = [('F1', 'service.py')]
    retried = project.dispatch(dict(action='map'))['project']
    changes = json.loads(backend.calls[1][1].splitlines()[-1])
    assert [f['name'] for f in changes['affected_features']] == ['F1']
    assert changes['new_entries'] == [] and changes['retained_names'] == ['F2', 'F3']
    assert retried['map'] == dict(status='current', commit=revision, changed_features=[])
    assert retried['overview']['features'][0]['verified_commit'] == revision


def test_new_entry_uses_stable_identity_and_inclusive_unchanged_evidence():
    overview = dict(commit='B', product_reading_version=OVERVIEW_READING_VERSION,
                    entries=[['API', 'a', 'moved']], features=[
                        dict(name='F1', sources={'a': '1'}, evidence=[dict(path='a', start=2, end=5)])])

    def api(name, line):
        return dict(type='API', name=name, qualified=name, path='a', line=line, end_line=line + 1)

    snapshot = dict(commit='B', files={'a': {'blob': '1'}}, nodes=[api('moved', 9), api('left', 1), api('right', 5)])
    assert new_entries(overview, snapshot) == []
    assert map_status(overview, snapshot) == 'current'
    snapshot['nodes'].append(api('new', 6))
    assert new_entries(overview, snapshot) == [dict(type='API', name='new', path='a', line=6)]
    assert map_status(overview, snapshot) == 'outdated'
    snapshot['files']['a']['blob'] = '2'
    assert [n['name'] for n in new_entries(overview, snapshot)] == ['left', 'right', 'new']


@pytest.mark.parametrize('missing_snapshot', [False, True])
def test_legacy_overview_sources_and_entry_baseline(repository, missing_snapshot):
    repo, database, write, commit, _ = repository
    write('Report.java', EXPORT)
    project, first = prepare(repository)
    with closing(project):
        old = project.dispatch(dict(action='map'))['project']['overview']
        old['sources'] = old['features'][0].pop('sources')
        del old['features'][0]['verified_commit'], old['entries'], old['claim_sources'], old['summary_commit']
        project.overview_path.write_text(json.dumps(old), encoding='utf-8')
        write('Report.java', '\n' + EXPORT)
        write('Other.java', EXPORT.replace('/export', '/other'))
        commit()
        project.dispatch(dict(action='index'))
    if missing_snapshot:
        with Storage(database) as store, store.connection:
            store.connection.execute('DELETE FROM snapshots WHERE revision=?', (first,))
    backend = IncrementalBackend()
    backend.features = []
    with closing(WebProject(repo, database, backend)) as reopened:
        assert reopened.project()['map']['changed_features'] == []
        assert json.loads(reopened.overview_path.read_text(encoding='utf-8')) == old
        updated = reopened.dispatch(dict(action='map'))['project']['overview']
        changes = json.loads(backend.calls[0][1].splitlines()[-1])
        assert changes['affected_features'] == []
        expected = {'POST /other', 'POST /export'} if missing_snapshot else {'POST /other'}
        assert {e['name'] for e in changes['new_entries']} == expected
        assert updated['summary_commit'] == updated['features'][0]['verified_commit'] == first


def test_projection_failure_restores_published_map_and_snapshot(repository, published_map, monkeypatch):
    project, backend, _ = published_map
    repository[2]('service.py', 'def replacement():\n    return 5\n')
    repository[3]()
    before = project.dispatch(dict(action='index'))['project']
    original = project.overview_path.read_bytes()
    backend.features = [('F1', 'service.py')]
    reconcile = project.catalog.reconcile

    def fail_after_projection():
        reconcile()
        raise OSError('Projection failed')

    monkeypatch.setattr(project.catalog, 'reconcile', fail_after_projection)
    with pytest.raises(OSError, match='Projection failed'):
        project.dispatch(dict(action='map'))
    assert project.project() == before
    assert project.overview_path.read_bytes() == original
    assert not project.overview_path.with_suffix('.pending.json').exists()


def test_symbol_labels_follow_read_functions_and_blobs(repository):
    repo, database, write, commit, git = repository
    path = 'worker/src/transactions.ts'
    source = ('export function createBatchTransactions() { validateX(); insertY(); }\n'
              'class Batch { validateX() {} save() {} }\n'
              'function insertY() {}\n')
    write(path, source)
    write('unread.ts', 'function other() {}')

    class Symbols(IncrementalBackend):
        def run(self, mode, question, tools):
            result = super().run(mode, question, tools)
            if len(self.calls) == 1:
                label = dict(path=path, symbol='', layer='資料', side='後端', reason='寫入交易')
                result['layers'] = [
                    label, dict(label, symbol='createBatchTransactions', layer='流程'),
                    dict(label, symbol='validateX', layer='流程'),
                    dict(label, symbol='save'), dict(label, symbol='Batch.save'),
                    dict(label, symbol='insertY'), dict(label, symbol='missing'),
                    dict(label, symbol='Batch'), dict(label, symbol=' validateX'),
                    dict(label, path='unread.ts', symbol='other'),
                ]
            return result

    backend = Symbols()
    backend.features = [('Batch', path)]
    project, first = prepare(repository, backend)
    with closing(project):
        state = project.dispatch(dict(action='map'))['project']
        assert len(backend.calls) == 1
        ids = {n['qualified']: n['id'] for n in state['nodes'] if n['path'] == path}
        symbols = state['overview']['symbol_labels']
        assert set(symbols) == {path + '#' + name for name in ('createBatchTransactions', 'Batch.validateX', 'insertY')}
        assert symbols[path + '#Batch.validateX'] == dict(
            layer='流程', side='後端', reason='寫入交易', blob=git('rev-parse', f'{first}:{path}'))
        assert state['symbol_layers'] == {ids['createBatchTransactions']: '流程', ids['Batch.validateX']: '流程'}
    with closing(WebProject(repo, database, backend)) as reopened:
        assert reopened.project()['symbol_layers'] == state['symbol_layers']
        write(path, source.replace('validateX(); insertY();', ''))
        commit()
        indexed = reopened.dispatch(dict(action='index'))['project']
        assert indexed['symbol_layers'] == {ids['Batch.validateX']: '規則', ids['Batch.save']: '資料', ids['insertY']: '資料'}
        assert reopened.dispatch(dict(action='map'))['project']['overview']['symbol_labels'] == {}
