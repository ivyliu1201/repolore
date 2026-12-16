import sqlite3
from contextlib import closing

from app.storage import Storage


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
