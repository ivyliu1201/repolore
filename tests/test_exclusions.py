"""Project exclusions apply to every commit and every use of saved evidence."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import sqlite3
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from app.indexer import index_repository
from app.source_policy import ExclusionPolicy
from app.source_tools import SourceTools
from app.storage import Storage
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.workspace.knowledge import question_knowledge
from app.workspace.project import WebProject
from app.workspace.readers import read_source
from tests.support.fake_backend import Backend


def test_gitignore_order_anchoring_and_defaults():
    policy = ExclusionPolicy(['billing/', '!billing/keep.py', '!.env'])
    assert policy.path_category('billing/a.py') == 'custom'
    assert policy.path_category('x/billing/b.py') == 'custom'
    assert policy.path_category('billing/keep.py') is None
    assert policy.path_category('.env') == 'default'
    anchored = ExclusionPolicy(['/billing/'])
    assert anchored.path_category('billing/a.py') == 'custom'
    assert anchored.path_category('x/billing/a.py') is None
    assert anchored.fingerprint == ExclusionPolicy(['# memo', '/billing/', ' ', '']).fingerprint
    assert ExclusionPolicy([]).fingerprint == ExclusionPolicy(['', '# only']).fingerprint
    assert policy.fingerprint != ExclusionPolicy(['!billing/keep.py', 'billing/', '!.env']).fingerprint


def test_classify_content_and_default_exclusions(repository):
    repo, database, write, commit, _ = repository
    write('.env', 'example')
    write('large.txt', 'a' * 1_000_001)
    write('config.txt', 'password=example')
    write('binary', 'a\0b')
    (repo / 'encoding').write_bytes(b'\xff')
    commit()
    assert index_repository(repo, database)['excluded'] == [
        dict(path='.env', reason='Excluded path', category='default'),
        dict(path='binary', reason='Binary file excluded', category='default'),
        dict(path='config.txt', reason='Suspected sensitive content excluded', category='sensitive'),
        dict(path='encoding', reason='Non-UTF-8 file excluded', category='default'),
        dict(path='large.txt', reason='File exceeds 1 MB analysis limit', category='too_large'),
    ]


def test_all_revisions_filtered_and_restored_without_selecting_history(repository):
    repo, database, write, commit, git = repository
    write('billing/rates.py', 'def rate_marker():\n    return 42\n')
    write('app.py', 'def version_one(): pass\n')
    first = commit()
    index_repository(repo, database)
    write('app.py', 'def version_two(): pass\n')
    second = commit()
    index_repository(repo, database)
    root = str(repo.resolve())
    with Storage(database) as store:
        hidden = next(n['id'] for n in store.snapshot(root)['nodes'] if n['name'] == 'rate_marker')
    backend = Backend()
    with closing(WebProject(repo, database, backend)) as project:
        state = project.dispatch(dict(action='exclusions', patterns=['billing/']))['project']
        assert state['exclusions'] == ['billing/'] and state['commit'] == second
        for revision in (first, second):
            source = SourceTools(repo, database, revision)
            assert source.snapshot['parsed_files'] == 0
            assert source.snapshot['excluded'] == [
                dict(path='billing/rates.py', category='custom', reason='Excluded path')]
            assert source.files()['files'] == ['app.py']
            assert source.search('rate_marker')['results'] == []
            assert source.search_source('rate_marker')['matches'] == []
            assert source.dependencies(hidden)['nodes'] == []
            for read in (source.read_source, source.blame):
                with pytest.raises(ValueError, match='路徑不在允許'):
                    read('billing/rates.py')
        assert project.dispatch(dict(action='exclusions', patterns=[]))['project']['commit'] == second
        for revision in (first, second):
            restored = SourceTools(repo, database, revision)
            assert restored.snapshot['parsed_files'] == 1
            assert restored.search('rate_marker')['results'][0]['path'] == 'billing/rates.py'
        assert backend.calls == []
        assert git('status', '--short') == ''


def test_deleted_history_path_is_not_disclosed(repository):
    repo, database, write, commit, git = repository
    write('billing/rates.py', 'rate_marker\n')
    write('visible', 'public\n')
    first = commit()
    git('rm', 'billing/rates.py')
    latest = commit()
    with Storage(database) as store:
        store.save_exclusions(str(repo.resolve()), ['billing/'])
    index_repository(repo, database)
    source = SourceTools(repo, database, latest)
    for target in (first, latest):
        info = source.commit_info(target)
        assert info['excluded_paths'] == 1
        assert 'billing' not in str(info) and 'rate_marker' not in info['diff']
        with pytest.raises(ValueError, match='路徑不在允許'):
            source.commit_info(target, 'billing/rates.py')
    assert 'public' in source.commit_info(first)['diff']


def test_invalid_rules_do_not_change_settings_snapshot_or_search(repository):
    repo, database, write, commit, _ = repository
    write('app.py', 'def hello(): pass\n')
    commit()
    index_repository(repo, database)
    with closing(WebProject(repo, database)) as project, Storage(database) as observer:
        project.dispatch(dict(action='exclusions', patterns=['billing/']))
        version = observer.connection.execute('PRAGMA data_version').fetchone()[0]
        for invalid in (None, {}, 'abc', [1], ['a'] * 501, ['a' * 301], ['\0'], ['a\nb'], ['\r'], ['!'], ['[z-a]']):
            with pytest.raises(ValueError):
                project.dispatch(dict(action='exclusions', patterns=invalid))
        assert observer.connection.execute('PRAGMA data_version').fetchone()[0] == version
        assert project.project()['exclusions'] == ['billing/']


def test_failed_rebuild_blocks_stale_reads_and_retries_locally(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('service.py', 'def batch_status():\n    return 1\n')
    first = commit()
    index_repository(repo, database)
    write('other.py', 'x = 1\n')
    latest = commit()
    backend = Backend()
    with closing(WebProject(repo, database, backend)) as project:
        project.dispatch(dict(action='consent', accepted=True))
        project.dispatch(dict(action='index'))
        project.dispatch(dict(action='map'))
        backend.calls.clear()

        def fail_latest(repo, database, revision, **options):
            if revision == latest:
                raise RuntimeError('fixture failure')
            return index_repository(repo, database, revision, **options)

        with monkeypatch.context() as patch:
            patch.setattr('app.workspace.catalog.index_repository', fail_latest)
            with pytest.raises(RuntimeError, match='fixture failure'):
                project.dispatch(dict(action='exclusions', patterns=['service.py']))
        state = project.project()
        assert state['exclusions'] == ['service.py'] and state['needs_index']
        assert state['nodes'] == state['files'] == [] and state['overview']['evidence_excluded']
        assert SourceTools(repo, database, first).files()['total'] == 0
        with pytest.raises(ValueError, match='排除規則已變更，請重新建立索引'):
            SourceTools(repo, database, latest)
        with pytest.raises(ValueError, match='排除規則已變更'):
            read_source(repo, database, dict(commit=latest, path='service.py'))
        rebuilt = project.dispatch(dict(action='index'))['project']
        assert not rebuilt['needs_index'] and rebuilt['coverage']['parsed_files'] == 0
        assert SourceTools(repo, database, latest).files()['files'] == ['other.py']
        assert backend.calls == []


def test_saved_evidence_marked_on_read_only_and_removed_from_prompts(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'def batch_status():\n    return 1\n')
    write('other.py', 'def other():\n    return 2\n')
    first = commit()
    backend = Backend()
    with closing(WebProject(repo, database, backend)) as project:
        project.dispatch(dict(action='consent', accepted=True))
        project.dispatch({'action': 'index'})
        project.dispatch(dict(action='map'))
        project.dispatch(dict(action='ask', question='Status?', message_id='first'))
        write('other.py', 'def other():\n    return 3\n')
        latest = commit()
        project.dispatch({'action': 'index'})
        state = project.dispatch(dict(action='map'))['project']
        node = next(n for n in state['nodes'] if n['name'] == 'other')
        explain = dict(action='explain', node=node['id'], commit=latest)
        original = project.dispatch(explain)['answer']
        project.load_explanations(latest)
        project.dispatch(dict(action='ask', question='Status?', message_id='second'))
        conversation = project.conversation()['id']
        with Storage(database) as store:
            before = store.messages(conversation)
        paths = (project.overview_path, project.explanations_path)
        saved = [path.read_bytes() for path in paths]
        backend.calls.clear()

        filtered = project.dispatch(dict(action='exclusions', patterns=['service.py']))['project']
        assert filtered['overview']['evidence_excluded'] is True
        assert filtered['overview']['features'][0]['evidence_excluded'] is True
        assert not any(n['type'] == 'Feature' for n in filtered['nodes'])
        assert project.dispatch(explain)['answer'] == {
            **original, 'evidence_excluded': True,
            'features': [{**original['features'][0], 'evidence_excluded': True}]}
        answers = project.load_explanations(latest)['answers']
        assert next(item['answer'] for item in answers if item['node'] == node['id'])['evidence_excluded']
        messages = project.conversation()['messages']
        assert [m['commit'] for m in messages] == [first, latest]
        assert all(m['answer']['evidence_excluded'] for m in messages)
        assert project.dispatch(dict(action='ask', question='Status?', message_id='second'))['answer']['evidence_excluded']
        for context in (None, node):
            knowledge = question_knowledge('other', filtered, project.explanations, project.overview, context)
            assert knowledge == {'commit': latest}
        assert [path.read_bytes() for path in paths] == saved
        with Storage(database) as store:
            assert store.messages(conversation) == before
        assert backend.calls == []

    with closing(WebProject(repo, database, backend)) as project:
        assert SourceTools(repo, database, latest).search('Batch status')['results'] == []
        restored = project.dispatch(dict(action='exclusions', patterns=[]))['project']
        assert restored['overview'] == state['overview']
        assert any(n['type'] == 'Feature' for n in restored['nodes'])
        assert project.dispatch(explain)['answer'] == original
        assert project.conversation()['messages'] == before
        assert backend.calls == []


def test_feature_and_candidate_flags_are_independent():
    policy = ExclusionPolicy(['billing/'])
    hidden = {'evidence': [{'path': 'billing/rates.py'}]}
    visible = {'evidence': [{'path': 'other.py'}]}
    original = {'features': [hidden, visible]}
    assert policy.mark_evidence(original) == {
        'evidence_excluded': True, 'features': [{**hidden, 'evidence_excluded': True}, visible]}
    assert policy.mark_evidence({'candidates': [hidden]})['evidence_excluded']
    plan = {'additions': [dict(path='new.py', symbol='', reason='匯出', anchors=[
        {'path': 'other.py', 'start': 1, 'end': 2}, {'path': 'billing/rates.py', 'start': 3, 'end': 5}])]}
    assert policy.mark_evidence(plan) == {**plan, 'evidence_excluded': True}
    assert 'evidence_excluded' not in plan
    assert not policy.evidence_excluded({'claims': [visible]})
    assert 'evidence_excluded' not in original and 'evidence_excluded' not in hidden


def test_excluded_explanation_skipped_before_cross_commit_revalidation(repository, monkeypatch):
    repo, database, write, commit, _ = repository
    write('service.py', 'def batch_status():\n    return 1\n')
    first = commit()
    with closing(WebProject(repo, database, Backend())) as project:
        project.dispatch(dict(action='consent', accepted=True))
        state = project.dispatch(dict(action='index'))['project']
        symbol = next(n['id'] for n in state['nodes'] if n['type'] == 'Symbol')
        project.dispatch(dict(action='explain', node=symbol, commit=first))
        write('separate/other.py', 'a = 2\n')
        latest = commit()
        index_repository(repo, database)
        source = SourceTools(repo, database, latest)
        assert [item['node'] for item in project.cache.revalidated_answers(source)] == [symbol]
        project.explanations[first, symbol]['evidence_excluded'] = True
        monkeypatch.setattr(project.cache, 'cache_metadata', lambda *args: pytest.fail('excluded answer reused'))
        assert project.cache.revalidated_answers(source) == []


def test_http_exclusions_origin_headers_limits_and_project_state(repository):
    repo, database, write, commit, _ = repository
    write('billing/rates.py', 'a = 1\n')
    commit()
    with closing(Workspace(factory=lambda path: WebProject(path, database))) as workspace:
        assert workspace.open_project(repo)['project']['exclusions'] == []
        with create_server(0, workspace) as server, ThreadPoolExecutor() as pool:
            base = f'http://127.0.0.1:{server.server_port}'

            def post(patterns, **headers):
                pool.submit(server.handle_request)
                data = json.dumps({'patterns': patterns}).encode()
                request = Request(base + '/api/exclusions', data=data, headers={
                    'Content-Type': 'application/json', 'X-RepoLore-Request': '1', 'Origin': base, **headers})
                with urlopen(request, timeout=10) as response:
                    return json.load(response)['project']

            for headers in ({'Origin': 'http://other.example'}, {'X-RepoLore-Request': '0'}):
                with pytest.raises(HTTPError) as error:
                    post([], **headers)
                assert error.value.code == 403
            with pytest.raises(HTTPError) as error:
                post('not an array')
            assert error.value.code == 400
            patterns = ['billing/'] + ['#' * 300] * 499
            assert post(patterns)['exclusions'] == patterns
            assert workspace.current['exclusions'] == patterns
            assert workspace.execute({'action': 'index'})['project']['files'] == []


def test_legacy_consent_survives_migration_and_project_settings_are_isolated(repository):
    repo, database, *_ = repository
    root = str(repo.resolve())
    with closing(sqlite3.connect(database)) as connection:
        connection.execute('CREATE TABLE project_settings(root TEXT PRIMARY KEY, sending_confirmed_at TEXT)')
        connection.execute('INSERT INTO project_settings VALUES (?, ?)', (root, 'confirmed'))
        connection.commit()
    with Storage(database) as store:
        assert store.exclusions(root) == []
        store.save_exclusions(root, ['billing/'])
        assert store.sending_confirmed(root)
        assert store.exclusions('other') == []
        store.confirm_sending(root)
    with Storage(database) as store:
        assert store.exclusions(root) == ['billing/']
        assert store.sending_confirmed(root)


def test_snapshot_without_fingerprint_matches_only_default_rules(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'value = 1\n')
    sha = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        legacy = store.snapshot(str(repo.resolve()), sha)
        del legacy['exclusion_fingerprint']
        store.save(legacy)
    assert ExclusionPolicy([]).matches_snapshot(legacy)
    assert not ExclusionPolicy(['billing/']).matches_snapshot(legacy)
    assert SourceTools(repo, database, sha).read_source('service.py', 1, 1)['text'] == '1: value = 1'
