"""Commit reuse keeps persisted search data intact while selecting the right version."""
import sqlite3
from contextlib import closing

from app.graph import build_graph, node
from app.indexer import index_repository
from app.storage import Storage


def test_reopening_current_commit_does_not_rewrite_database(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'def status():\n    return 1\n')
    revision = commit()
    index_repository(repo, database)
    with closing(sqlite3.connect(database)) as observer:
        before = observer.execute('PRAGMA data_version').fetchone()[0]
        result = index_repository(repo, database)
        after = observer.execute('PRAGMA data_version').fetchone()[0]
    assert result['commit'] == revision and result['parsed_files'] == 0
    assert after == before, 'Reopening an unchanged index must not rewrite its SQLite data'


def test_blocked_parser_keeps_project_usable_until_retry(repository, monkeypatch):
    import app.parsers.javascript as javascript
    from app.source_tools import SourceTools

    repo, database, write, commit, _ = repository
    write('service.py', 'def status():\n    return 1\n')
    write('view.js', 'export function render() { return 1 }\n')
    revision = commit()

    def blocked(*args):
        raise ImportError('DLL load failed while importing _binding')

    with monkeypatch.context() as patch:
        patch.setattr(javascript, 'tree_for', blocked)
        result = index_repository(repo, database)
    assert result['state'] == 'partial' and result['files'] == 2
    assert [item['path'] for item in result['errors']] == ['view.js']
    assert '封鎖' in result['errors'][0]['reason']
    tools = SourceTools(repo, database, revision)
    assert tools.search('status')['results']
    assert 'render' in tools.read_source('view.js')['text']
    assert tools.search_source('render')['matches']
    result = index_repository(repo, database, retry=True)
    assert result['state'] == 'complete' and result['parsed_files'] == 1


def test_switching_cached_commit_preserves_snapshot_and_search_rows(repository):
    repo, database, write, commit, _ = repository
    write('service.py', 'def old_status():\n    return 1\n')
    old = commit()
    index_repository(repo, database)
    write('service.py', 'def new_status():\n    return 2\n')
    new = commit()
    index_repository(repo, database)
    with Storage(database) as store:
        before = store.connection.execute('SELECT rowid, * FROM search ORDER BY rowid').fetchall()
        snapshots = store.connection.execute('SELECT * FROM snapshots ORDER BY revision').fetchall()
    result = index_repository(repo, database, revision=old)
    assert result['commit'] == old and result['parsed_files'] == 0
    with Storage(database) as store:
        assert store.snapshot(str(repo.resolve()))['commit'] == old
        assert store.connection.execute('SELECT rowid, * FROM search ORDER BY rowid').fetchall() == before
        assert store.connection.execute('SELECT * FROM snapshots ORDER BY revision').fetchall() == snapshots
        assert any(n['name'] == 'old_status' for n in store.search(str(repo.resolve()), old, 'old_status'))
        assert any(n['name'] == 'new_status' for n in store.search(str(repo.resolve()), new, 'new_status'))


def test_graph_lookup_preserves_ambiguity_defaults_and_test_relations():
    caller = node('test.js', 'Test', 'test_save', 1)
    default = node('service.js', 'Symbol', 'save', 1, default_export=True)
    duplicates = [node('service.js', 'Symbol', 'ambiguous', line) for line in (3, 5)]
    files = {
        'service.js': {'language': 'JavaScript', 'nodes': [default, *duplicates]},
        'test.js': {'language': 'JavaScript', 'nodes': [caller],
                    'imports': [
                        {'module': './service', 'name': 'default', 'alias': 'save', 'line': 1},
                        {'module': './service', 'name': 'ambiguous', 'alias': 'ambiguous', 'line': 1}],
                    'calls': [
                        {'name': 'save', 'source': caller['id'], 'line': 2},
                        {'name': 'ambiguous', 'source': caller['id'], 'line': 3},
                        {'name': 'save', 'source': caller['id'], 'line': 4, 'shadowed': True}]},
    }
    nodes, edges = build_graph(files, 'fixed-commit')
    resolved = [edge for edge in edges if edge['type'] in {'CALLS', 'TESTS'}]
    assert [(edge['type'], edge['source'], edge['target'], edge['line']) for edge in resolved] == [
        ('CALLS', caller['id'], default['id'], 2), ('TESTS', caller['id'], default['id'], 2)]
    assert all(item['commit'] == 'fixed-commit' for item in nodes + edges)
    files['service.js']['nodes'].append(node('service.js', 'Symbol', 'second', 7, default_export=True))
    assert not any(edge['type'] in {'CALLS', 'TESTS'} for edge in build_graph(files, 'fixed-commit')[1])


def test_search_keeps_rank_fragments_and_fresh_commit_scoped_features(tmp_path):
    feature = node('service.py', 'Feature', '快速記帳', description='確認後儲存個人帳目')
    method = node('service.py', 'Symbol', 'createBatchTransactions')
    snapshot = {'root': 'project-a', 'commit': 'a', 'nodes': [feature, method],
                'files': {'service.py': {'nodes': [method]}}, 'edges': []}
    with Storage(tmp_path / 'search.sqlite3') as store:
        store.save(snapshot)
        store.save({**snapshot, 'root': 'project-b', 'nodes': [node('other.py', 'Symbol', 'createBatchTransactions')]})
        store.save({**snapshot, 'commit': 'b', 'nodes': [node('new.py', 'Symbol', 'createBatchTransactions')]})
        assert store.search('project-a', 'a', 'createBatchTransactions') == [method]
        assert store.search('project-a', 'a', 'batchtran') == [method]
        assert store.search('project-a', 'a', '記帳') == [feature]
        assert store.search('project-a', 'a', '儲存個人') == [feature]
        assert store.search('project-a', 'missing', 'createBatchTransactions') == []
        assert store.search('project-a', 'a', '!!!') == []
        feature['description'] = '修改後的新說明'
        store.save(snapshot)
        assert store.search('project-a', 'a', '儲存個人') == []
        assert store.search('project-a', 'a', '新說明') == [feature]
