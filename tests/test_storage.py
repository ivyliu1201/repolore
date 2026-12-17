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
        dict(commit='abc', kind='search', tool='search_source', path='z.py', start=3, end=3),
        dict(commit='def', kind='read', tool='read_source', path='z.py', start=1, end=2),
        dict(commit='abc', kind='history', tool='commit_info', target='aaa', path='b.py'),
        dict(commit='abc', kind='history', tool='commit_info', target='aaa', path='a.py'),
        dict(commit='abc', kind='history', tool='commit_info', target='bbb', path=None),
        dict(commit='abc', kind='metadata', tool='list_files', results=0)]
    rows = disclosure_rows(receipts, a, 'analyze', None)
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
            'files': [
                dict(path='z.py', count=2, kinds=['read', 'search'], commits=['abc', 'def'], last_sent_at=last),
                dict(path='a.py', count=1, kinds=['history'], commits=['abc'], last_sent_at=last),
                dict(path='b.py', count=1, kinds=['history'], commits=['abc'], last_sent_at=last)]}
        store.clear_disclosures(a)
        assert store.sending_confirmed(a)
        assert read_disclosures(a, database)['disclosures'] == {'total': 0, 'metadata': [], 'files': []}
        assert read_disclosures(b, database)['disclosures']['total'] == 1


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
