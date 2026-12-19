"""Independent queries: no Agent construction or conversation state changes."""
from contextlib import closing
from pathlib import Path
import sqlite3

from app.storage import message_from_row, read_exclusions
from app.source_policy import ExclusionPolicy
from app.source_tools import SourceTools
from app.agent.progress import question_progress


def read_source(repository, database, request):
    source = SourceTools(repository, database, request['commit'])
    if request.get('history') == '1':
        return source.blame(request['path'], int(request.get('start', 1)), int(request.get('end', 1)))
    result = source.local_excerpt(request['path'], int(request.get('start', 1)), int(request.get('end', 100)))
    return {**result, 'total_lines': source.snapshot['files'][request['path']]['line_count']}


def read_disclosures(repository, database):
    root = str(Path(repository).resolve())
    with closing(sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute('BEGIN')
        total = connection.execute('SELECT COUNT(*) FROM disclosures WHERE root=?', (root,)).fetchone()[0]
        metadata = [dict(row) for row in connection.execute("""
            SELECT tool, COUNT(*) AS calls FROM disclosures
            WHERE root=? AND kind='metadata' GROUP BY tool ORDER BY tool
        """, (root,))]
        actions = [dict(row) for row in connection.execute("""
            SELECT action, reference, MIN(revision) AS revision, created_at,
                   COUNT(*) FILTER (WHERE kind!='metadata')
                     + COUNT(DISTINCT tool) FILTER (WHERE kind='metadata') AS items,
                   CASE WHEN COUNT(chars)=COUNT(*) THEN SUM(chars) END AS chars
            FROM disclosures WHERE root=?
            GROUP BY action, reference, created_at
            ORDER BY created_at DESC, MAX(id) DESC LIMIT 50
        """, (root,))]
        files = []
        for row in connection.execute("""
            SELECT path, COUNT(*) AS count, MAX(created_at) AS last_sent_at,
                   CASE WHEN COUNT(chars)=COUNT(*) THEN SUM(chars) END AS chars,
                   GROUP_CONCAT(DISTINCT kind) AS kinds, GROUP_CONCAT(DISTINCT revision) AS commits
            FROM disclosures WHERE root=? AND path IS NOT NULL AND kind!='metadata'
            GROUP BY path ORDER BY count DESC, path
        """, (root,)):
            files.append({**row, 'kinds': sorted(row['kinds'].split(',')),
                          'commits': sorted(row['commits'].split(','))})
    return {'disclosures': {'files': files, 'metadata': metadata, 'total': total, 'actions': actions}}


def read_conversation(repository, database):
    # A separate read-only connection never instantiates an Agent or interrupts
    # pending messages. Do not expose the SDK thread or authentication state.
    connection = sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute('BEGIN')
        root = str(Path(repository).resolve())
        row = connection.execute('SELECT id,model,reasoning_effort FROM conversations WHERE root=? AND current=1',
                                 (root,)).fetchone()
        if row is None:
            raise ValueError('目前會話尚未建立，請重試')
        conversation = dict(row)
        policy = ExclusionPolicy(read_exclusions(connection, root))
        messages = []
        for row in connection.execute('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at,rowid', (row['id'],)):
            message = message_from_row(row)
            if message['answer']:
                message['answer'] = policy.mark_evidence(message['answer'])
            progress = question_progress(database, message)
            if progress:
                message['progress'] = progress
            messages.append(message)
        progress = question_progress(database)
        if progress:
            conversation['map_progress'] = progress
        return {'conversation': {**conversation, 'messages': messages, 'resume_error': None}}
    finally:
        connection.close()
