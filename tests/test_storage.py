import sqlite3
from contextlib import closing

import pytest

from app.agent.disclosure import disclosure_rows
from app.storage import Storage
from app.workspace.readers import read_disclosures


def test_disclosures_are_atomic_and_scoped_to_root(tmp_path):
    database = tmp_path / 'shared.sqlite3'
    a, b = str(tmp_path / 'project-a'), str(tmp_path / 'project-b')
    receipts = [
        dict(commit='abc', kind='search', tool='search_source', path='z.py', start=3, end=3, chars=20),
        dict(commit='def', kind='read', tool='read_source', path='z.py', start=1, end=2),
        dict(commit='abc', kind='history', tool='commit_info', target='aaa', path='b.py', chars=0),
        dict(commit='abc', kind='history', tool='commit_info', target='aaa', path='a.py', chars=50),
        dict(commit='abc', kind='history', tool='commit_info', target='bbb', path=None, chars=10),
        dict(commit='abc', kind='metadata', tool='list_files', results=0)]
    rows = disclosure_rows(receipts, a, 'chat', None)
    with Storage(database) as store:
        store.confirm_sending(a)
        assert not store.sending_confirmed(b)
        with pytest.raises(sqlite3.IntegrityError):
            store.save_disclosures([rows[0], dict(rows[1], tool=None)])
        assert read_disclosures(a, database)['disclosures']['total'] == 0
        store.save_disclosures(rows)
        store.save_disclosures(disclosure_rows(receipts[:1], b, 'chat', 'other'))
        last = store.connection.execute('SELECT MAX(created_at) FROM disclosures WHERE root=?', (a,)).fetchone()[0]
        assert read_disclosures(a, database)['disclosures'] == {
            'total': 6, 'metadata': [{'tool': 'list_files', 'calls': 1}],
            'actions': [dict(action='ask', reference=None, revision='abc', created_at=last, items=6, chars=None)],
            'files': [
                dict(path='z.py', count=2, kinds=['read', 'search'], commits=['abc', 'def'], last_sent_at=last, chars=None),
                dict(path='a.py', count=1, kinds=['history'], commits=['abc'], last_sent_at=last, chars=50),
                dict(path='b.py', count=1, kinds=['history'], commits=['abc'], last_sent_at=last, chars=0)]}
        store.clear_disclosures(a)
        assert store.sending_confirmed(a)
        assert read_disclosures(a, database)['disclosures'] == {'total': 0, 'metadata': [], 'files': [], 'actions': []}
        assert read_disclosures(b, database)['disclosures']['total'] == 1


def test_disclosures_group_metadata_per_tool_and_sum_source_chars(tmp_path):
    database, root = tmp_path / 'project.sqlite3', str(tmp_path)
    receipts = [
        dict(commit='abc', kind='read', tool='read_source', path='a.py', start=1, end=5, chars=120),
        dict(commit='abc', kind='read', tool='read_source', path='a.py', start=6, end=8, chars=80),
        dict(commit='abc', kind='search', tool='search_source', path='b.py', start=2, end=2, chars=30),
        dict(commit='abc', kind='metadata', tool='search_symbols', results=1),
        dict(commit='abc', kind='metadata', tool='search_symbols', results=3)]
    with Storage(database) as store:
        store.save_disclosures(disclosure_rows(receipts, root, 'chat', 'q'))
    result = read_disclosures(root, database)['disclosures']
    assert result['total'] == 5 and result['metadata'] == [dict(tool='search_symbols', calls=2)]
    assert [(f['path'], f['chars']) for f in result['files']] == [('a.py', 200), ('b.py', 30)]
    assert result['actions'] == [dict(action='ask', reference='q', revision='abc', items=4, chars=230,
                                      created_at=result['files'][0]['last_sent_at'])]


def test_legacy_disclosures_keep_unknown_chars_after_upgrade(tmp_path):
    database, root = tmp_path / 'project.sqlite3', str(tmp_path)
    with Storage(database) as store, store.connection as connection:
        connection.execute('ALTER TABLE disclosures DROP COLUMN chars')
        connection.execute("""
            INSERT INTO disclosures(root, revision, action, reference, kind, tool, path, created_at)
            VALUES(?, 'abc', 'ask', 'q', 'read', 'read_source', 'a.py', '2020-01-01')
        """, (root,))

    with Storage(database) as store:
        receipt = dict(commit='def', kind='read', tool='read_source', path='a.py', chars=25)
        store.save_disclosures(disclosure_rows([receipt], root, 'chat', 'q'))
    result = read_disclosures(root, database)['disclosures']
    new, old = result['actions']
    assert old == dict(action='ask', reference='q', revision='abc', created_at='2020-01-01', items=1, chars=None)
    assert new['chars'] == 25 and new['revision'] == 'def'
    assert result['files'] == [dict(path='a.py', count=2, kinds=['read'], commits=['abc', 'def'],
                                    last_sent_at=new['created_at'], chars=None)]


def test_only_recent_actions_are_limited(tmp_path):
    database, root = tmp_path / 'project.sqlite3', str(tmp_path)
    receipts = [dict(commit='abc', kind='metadata', tool=tool, results=1)
                for tool in ('list_files', 'search_symbols')]
    with Storage(database) as store:
        for i in range(51):
            store.save_disclosures(disclosure_rows(receipts, root, 'explain', str(i)))
    result = read_disclosures(root, database)['disclosures']
    assert [a['reference'] for a in result['actions']] == [str(i) for i in range(50, 0, -1)]
    assert result['actions'][0]['items'] == 2 and result['actions'][0]['chars'] == 0
    assert result['total'] == 102


def test_read_and_write_conversation_after_legacy_effort_migration(tmp_path):
    database = tmp_path / 'project.sqlite3'
    with closing(sqlite3.connect(database)) as connection:
        connection.executescript("""
            CREATE TABLE conversations (
                id TEXT PRIMARY KEY, root TEXT NOT NULL, current INTEGER NOT NULL,
                thread_id TEXT, model TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE messages (
                conversation_id TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL,
                context TEXT, status TEXT NOT NULL, answer TEXT, revision TEXT NOT NULL,
                model TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY(conversation_id, id));
            INSERT INTO conversations VALUES ('c', 'repo', 1, 'thread', 'old', '1', '1');
            INSERT INTO messages VALUES ('c', 'first', 'original', NULL, 'complete', '{}', 'abc', 'old', NULL, '1', '1');
            ALTER TABLE conversations ADD COLUMN reasoning_effort TEXT;
            ALTER TABLE messages ADD COLUMN reasoning_effort TEXT;
        """)

    with Storage(database) as store:
        assert store.current_conversation('repo')['thread_id'] == 'thread'
        original, = store.messages('c')
        assert original['question'] == 'original'
        assert original['reasoning_effort'] is None
        store.begin_message('c', 'second', 'follow up', None, 'def', 'new', 'low')
        store.save_model('c', 'new', 'second', 'high')
        store.finish_message('c', 'second', answer={'summary': 'done'}, model='new')

    with Storage(database) as store:
        assert store.current_conversation('repo')['reasoning_effort'] == 'high'
        first, second = store.messages('c')
        assert first == original
        assert second['reasoning_effort'] == 'high'
        assert second['answer'] == {'summary': 'done'}
