"""SQLite persistence and text search; no agent decisions."""
import json
from pathlib import Path
import re
import sqlite3
from datetime import datetime, timezone
import uuid

from app.questions import matches_message


def read_exclusions(connection, root):
    row = connection.execute('SELECT exclusions FROM project_settings WHERE root=?', (root,)).fetchone()
    return json.loads(row[0]) if row and row[0] is not None else []


def message_from_row(row):
    """Decode a saved message identically for writable and read-only connections."""
    message = dict(row)
    message['commit'] = message.pop('revision')
    for field in ('context', 'answer'):
        message[field] = json.loads(message[field]) if message[field] else None
    return message


class Storage:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(self.path, timeout=30)
        self.connection.row_factory = sqlite3.Row
        self.connection.executescript("""
            CREATE TABLE IF NOT EXISTS snapshots (
                root TEXT NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY(root, revision));
            CREATE TABLE IF NOT EXISTS latest (root TEXT PRIMARY KEY, revision TEXT NOT NULL);
            CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
                root UNINDEXED, revision UNINDEXED, id UNINDEXED, text);
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY, root TEXT NOT NULL, current INTEGER NOT NULL,
                thread_id TEXT, model TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                reasoning_effort TEXT);
            CREATE UNIQUE INDEX IF NOT EXISTS current_conversation ON conversations(root) WHERE current=1;
            CREATE TABLE IF NOT EXISTS messages (
                conversation_id TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL,
                context TEXT, status TEXT NOT NULL, answer TEXT, revision TEXT NOT NULL,
                model TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                reasoning_effort TEXT, PRIMARY KEY(conversation_id, id));
            CREATE TABLE IF NOT EXISTS project_settings (
                root TEXT PRIMARY KEY, sending_confirmed_at TEXT, exclusions TEXT);
            CREATE TABLE IF NOT EXISTS disclosures (
                id INTEGER PRIMARY KEY, root TEXT NOT NULL, revision TEXT NOT NULL, action TEXT NOT NULL,
                reference TEXT, kind TEXT NOT NULL, tool TEXT NOT NULL, path TEXT, start INTEGER,
                end INTEGER, target TEXT, results INTEGER, created_at TEXT NOT NULL, chars INTEGER);
            CREATE INDEX IF NOT EXISTS disclosures_by_file ON disclosures(root, path);
        """)
        with self.connection:
            for table, column, column_type in (
                ('conversations', 'reasoning_effort', 'TEXT'),
                ('messages', 'reasoning_effort', 'TEXT'),
                ('messages', 'continue_error', 'TEXT'),
                ('project_settings', 'exclusions', 'TEXT'),
                ('disclosures', 'chars', 'INTEGER'),
            ):
                columns = {row['name'] for row in self.connection.execute(f'PRAGMA table_info({table})')}
                if column not in columns:
                    self.connection.execute(f'ALTER TABLE {table} ADD COLUMN {column} {column_type}')

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.connection.close()

    def sending_confirmed(self, root):
        return self.sending_confirmed_at(root) is not None

    def sending_confirmed_at(self, root):
        row = self.connection.execute(
            'SELECT sending_confirmed_at FROM project_settings WHERE root=?', (root,)).fetchone()
        return row[0] if row else None

    def confirm_sending(self, root):
        with self.connection:
            self.connection.execute(
                'INSERT INTO project_settings(root, sending_confirmed_at) VALUES(?, ?) '
                'ON CONFLICT(root) DO UPDATE SET sending_confirmed_at=excluded.sending_confirmed_at',
                (root, datetime.now(timezone.utc).isoformat()))

    def exclusions(self, root):
        return read_exclusions(self.connection, root)

    def save_exclusions(self, root, patterns):
        with self.connection:
            self.connection.execute(
                'INSERT INTO project_settings(root, exclusions) VALUES(?, ?) '
                'ON CONFLICT(root) DO UPDATE SET exclusions=excluded.exclusions',
                (root, json.dumps(patterns, ensure_ascii=False)))

    def snapshot_revisions(self, root):
        return [row[0] for row in self.connection.execute(
            'SELECT revision FROM snapshots WHERE root=? ORDER BY revision', (root,))]

    def save_disclosures(self, rows):
        now = datetime.now(timezone.utc).isoformat()
        with self.connection:
            self.connection.executemany("""
                INSERT INTO disclosures(root, revision, action, reference, kind, tool, path,
                                        start, end, target, results, created_at, chars)
                VALUES(:root, :revision, :action, :reference, :kind, :tool, :path,
                       :start, :end, :target, :results, :created_at, :chars)
            """, ({**row, 'created_at': now} for row in rows))

    def clear_disclosures(self, root):
        with self.connection:
            self.connection.execute('DELETE FROM disclosures WHERE root=?', (root,))

    def latest_revision(self, root):
        row = self.connection.execute("SELECT revision FROM latest WHERE root=?", (root,)).fetchone()
        return row[0] if row else None

    def snapshot(self, root, revision=None):
        if revision is None:
            revision = self.latest_revision(root)
            if revision is None:
                return None
        row = self.connection.execute("SELECT payload FROM snapshots WHERE root=? AND revision=?",
                                      (root, revision)).fetchone()
        return json.loads(row[0]) if row else None

    def select_snapshot(self, root, revision):
        """Select an existing commit without rewriting its snapshot or search index."""
        with self.connection:
            self.connection.execute(
                "INSERT INTO latest(root, revision) "
                "SELECT root, revision FROM snapshots WHERE root=? AND revision=? "
                "ON CONFLICT(root) DO UPDATE SET revision=excluded.revision "
                "WHERE latest.revision != excluded.revision", (root, revision))

    def current_conversation(self, root):
        row = self.connection.execute('SELECT * FROM conversations WHERE root=? AND current=1', (root,)).fetchone()
        return dict(row) if row else self.new_conversation(root)

    def new_conversation(self, root):
        now = datetime.now(timezone.utc).isoformat()
        identifier = uuid.uuid4().hex
        with self.connection:
            self.connection.execute('UPDATE conversations SET current=0 WHERE root=? AND current=1', (root,))
            self.connection.execute('INSERT INTO conversations (id,root,current,created_at,updated_at) VALUES(?,?,1,?,?)', (identifier, root, now, now))
        return self.current_conversation(root)

    def save_model(self, conversation_id, model, message_id=None, reasoning_effort=None):
        with self.connection:
            self.connection.execute('UPDATE conversations SET model=?, reasoning_effort=?, updated_at=? WHERE id=?',
                                    (model, reasoning_effort, datetime.now(timezone.utc).isoformat(), conversation_id))
            if message_id:
                self.connection.execute('UPDATE messages SET model=?, reasoning_effort=? WHERE conversation_id=? AND id=? AND status=? AND answer IS NULL',
                                        (model, reasoning_effort, conversation_id, message_id, 'pending'))

    def messages(self, conversation_id):
        rows = self.connection.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at, rowid',
                                       (conversation_id,))
        return [message_from_row(row) for row in rows]

    def completed_before(self, conversation_id, message_id, limit):
        rows = self.connection.execute("""
            SELECT * FROM messages WHERE conversation_id=? AND status='complete' AND answer IS NOT NULL
            AND (created_at, rowid) < (SELECT created_at, rowid FROM messages WHERE conversation_id=? AND id=?)
            ORDER BY created_at DESC, rowid DESC LIMIT ?
        """, (conversation_id, conversation_id, message_id, limit))
        return [message_from_row(row) for row in reversed(rows.fetchall())]

    def _message(self, conversation_id, message_id):
        row = self.connection.execute('SELECT * FROM messages WHERE conversation_id=? AND id=?',
                                      (conversation_id, message_id)).fetchone()
        return message_from_row(row) if row else None

    def begin_message(self, conversation_id, message_id, question, context, revision, model, reasoning_effort=None):
        existing = self._message(conversation_id, message_id)
        if existing:
            matches_message(existing, message_id, question)
            if existing['status'] == 'complete':
                return existing
            if existing['status'] == 'pending':
                raise ValueError('此訊息尚未完成')
        now = datetime.now(timezone.utc).isoformat()
        with self.connection:
            if existing:
                self.connection.execute("UPDATE messages SET status='pending', answer=NULL, error=NULL, revision=?, model=?, reasoning_effort=?, updated_at=? WHERE conversation_id=? AND id=?",
                                        (revision, model, reasoning_effort, now, conversation_id, message_id))
            else:
                self.connection.execute('INSERT INTO messages (conversation_id,id,question,context,status,revision,model,created_at,updated_at,reasoning_effort) VALUES(?,?,?,?,?,?,?,?,?,?)',
                                        (conversation_id, message_id, question, json.dumps(context, ensure_ascii=False) if context else None,
                                         'pending', revision, model, now, now, reasoning_effort))
        return self._message(conversation_id, message_id)

    def finish_message(self, conversation_id, message_id, *, answer=None, model=None, error=None):
        status = 'failed' if error is not None else 'complete'
        with self.connection:
            self.connection.execute('UPDATE messages SET status=?, answer=?, model=?, error=?, updated_at=? WHERE conversation_id=? AND id=?',
                                    (status, json.dumps(answer, ensure_ascii=False) if answer is not None else None, model, error,
                                     datetime.now(timezone.utc).isoformat(), conversation_id, message_id))

    def latest_message(self, conversation_id):
        row = self.connection.execute('SELECT * FROM messages WHERE conversation_id=? '
                                      'ORDER BY created_at DESC, rowid DESC LIMIT 1', (conversation_id,)).fetchone()
        return message_from_row(row) if row else None

    def carried_reads(self, root, revision, message_id):
        rows = self.connection.execute("""
            SELECT DISTINCT revision AS "commit", path, start, end FROM disclosures
            WHERE root=? AND revision=? AND action='ask' AND reference=? AND kind='read'
            ORDER BY id
        """, (root, revision, message_id))
        return [dict(row) for row in rows]

    def begin_continuation(self, message):
        now = datetime.now(timezone.utc).isoformat()
        with self.connection:
            result = self.connection.execute("""
                UPDATE messages SET status='pending', continue_error=NULL, updated_at=?
                WHERE conversation_id=? AND id=? AND status='complete' AND updated_at=?
                  AND rowid=(SELECT rowid FROM messages WHERE conversation_id=?
                             ORDER BY created_at DESC, rowid DESC LIMIT 1)
            """, (now, message['conversation_id'], message['id'], message['updated_at'], message['conversation_id']))
            if not result.rowcount:
                raise ValueError('只能繼續查證最新且已完成的回答')
        return now

    def finish_continuation(self, conversation_id, message_id, answer, model, effort):
        with self.connection:
            self.connection.execute("""
                UPDATE messages SET status='complete', answer=?, model=?, reasoning_effort=?, updated_at=?
                WHERE conversation_id=? AND id=? AND status='pending' AND answer IS NOT NULL
            """, (json.dumps(answer, ensure_ascii=False), model, effort,
                  datetime.now(timezone.utc).isoformat(), conversation_id, message_id))

    def fail_continuation(self, conversation_id, message_id, error):
        with self.connection:
            self.connection.execute("""
                UPDATE messages SET status='complete', continue_error=?, updated_at=?
                WHERE conversation_id=? AND id=? AND status='pending' AND answer IS NOT NULL
            """, (error, datetime.now(timezone.utc).isoformat(), conversation_id, message_id))

    def interrupt_messages(self, conversation_id):
        with self.connection:
            self.connection.execute("""
                UPDATE messages SET status='complete', continue_error='上次續查已中斷', updated_at=?
                WHERE conversation_id=? AND status='pending' AND answer IS NOT NULL
            """, (datetime.now(timezone.utc).isoformat(), conversation_id))
            self.connection.execute("UPDATE messages SET status='interrupted', error=?, updated_at=? WHERE conversation_id=? AND status='pending'",
                                    ('上次處理已中斷；可手動重試', datetime.now(timezone.utc).isoformat(), conversation_id))

    def save(self, snapshot, select=True):
        root, revision = snapshot["root"], snapshot["commit"]
        with self.connection:
            self.connection.execute("INSERT OR REPLACE INTO snapshots VALUES(?,?,?)",
                                    (root, revision, json.dumps(snapshot, ensure_ascii=False)))
            if select:
                self.connection.execute("INSERT OR REPLACE INTO latest VALUES(?,?)", (root, revision))
            self.connection.execute("DELETE FROM search WHERE root=? AND revision=?", (root, revision))
            self.connection.executemany("INSERT INTO search VALUES(?,?,?,?)", [
                (root, revision, n["id"], " ".join(str(n.get(k, "")) for k in ("name", "qualified", "path", "description")))
                for n in snapshot["nodes"]])

    def search(self, root, revision, query, limit=20):
        terms = re.findall(r"\w+", query, re.UNICODE)[:20]
        if not terms:
            return []
        expression = " OR ".join('"' + term + '"' for term in terms)
        rows = self.connection.execute(
            "SELECT id FROM search WHERE search MATCH ? AND root=? AND revision=? ORDER BY rank LIMIT ?",
            (expression, root, revision, min(max(limit, 1), 50))).fetchall()
        # Search needs nodes only; avoid decoding every file's parser data and edge.
        row = self.connection.execute(
            "SELECT json_extract(payload, '$.nodes') FROM snapshots WHERE root=? AND revision=?",
            (root, revision)).fetchone()
        searchable = json.loads(row[0]) if row else []
        nodes = {n["id"]: n for n in searchable}
        result = [nodes[row[0]] for row in rows if row[0] in nodes]
        # Literal substring also supports Chinese phrases and code-name fragments.
        if searchable and len(result) < limit:
            found = {n["id"] for n in result}
            folded_terms = [term.casefold() for term in terms]
            for node in searchable:
                haystack = " ".join(str(node.get(k, "")) for k in ("name", "qualified", "path", "description")).casefold()
                if node["id"] not in found and any(term in haystack for term in folded_terms):
                    result.append(node)
                    if len(result) >= min(limit, 50):
                        break
        return result
