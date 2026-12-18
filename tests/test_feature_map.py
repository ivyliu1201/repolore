from contextlib import closing
import json

import pytest

from app.feature_map import OVERVIEW_READING_VERSION, changed_features, map_status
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
    assert map_status(overview, snapshot) == 'current'
    del overview['product_reading_version']
    assert map_status(overview, snapshot) == 'outdated'


def test_local_index_and_explicit_map_contract(repository):
    backend = Backend()
    project, revision = prepare(repository, backend)
    with closing(project):
        current = project.dispatch({'action': 'index'})['project']
        assert current['overview'] is None and not current['needs_index']
        assert current['map'] == dict(status='missing', commit=None, changed_features=[])
        for flag in (True, False, None):
            with pytest.raises(ValueError, match='請改用建立功能地圖'):
                project.dispatch(dict(action='index', refresh_overview=flag))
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


class TwoFeatures(Backend):
    def run(self, mode, question, tools):
        result = super().run(mode, question, tools)
        tools.read_source('other.py', 1, 2)
        result['features'][0]['name'] = 'F1'
        result['features'].append(dict(name='F2', description='Other operation',
                                       evidence=[dict(path='other.py', start=1, end=2)]))
        return result


def test_new_commit_projects_only_unchanged_implementations_and_rebuilds(repository):
    repo, database, write, commit, git = repository
    write('other.py', 'def other():\n    return 2\n')
    backend = TwoFeatures()
    project, first = prepare(repository, backend)
    with closing(project):
        original = project.dispatch({'action': 'map'})['project']['overview']
        assert original['sources'] == {path: git('rev-parse', f'{first}:{path}')
                                       for path in ('service.py', 'other.py')}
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
        del overview['sources']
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
