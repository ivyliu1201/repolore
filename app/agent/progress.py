"""Ephemeral question stages and counts from actual source-read receipts."""
import json
from pathlib import Path


class QuestionProgress:
    def __init__(self, database, message_id, attempt):
        self.path = Path(database).with_suffix('.progress.json')
        self.data = {'message_id': message_id, 'attempt': attempt}

    def begin(self, revision, log):
        self.data.update(commit=revision, log=str(log), offset=log.stat().st_size if log.exists() else 0)
        self.update('model')

    def update(self, stage):
        self.data['stage'] = stage
        temporary = self.path.with_suffix('.pending.json')
        try:
            temporary.write_text(json.dumps(self.data), encoding='utf-8')
            temporary.replace(self.path)
        except OSError:
            # Observability must not prevent a validated answer from completing.
            pass


def question_progress(database, message):
    if message['status'] != 'pending':
        return None
    try:
        data = json.loads(Path(database).with_suffix('.progress.json').read_text(encoding='utf-8'))
        if (data['message_id'] != message['id'] or data['commit'] != message['commit']
                or data['attempt'] != message['updated_at']):
            return None
        if data['stage'] not in {'model', 'validation', 'repair'}:
            return None
        receipts = []
        log = Path(data['log'])
        if log.exists():
            with log.open('rb') as stream:
                stream.seek(data['offset'])
                for line in stream:
                    try:
                        item = json.loads(line)
                        if item.get('kind', 'read') == 'read' and item['commit'] == message['commit']:
                            receipts.append(item)
                    except (ValueError, KeyError):
                        continue  # A concurrent append may not yet be complete.
        return {'stage': data['stage'], 'files_read': len({item['path'] for item in receipts}),
                'ranges_read': len(receipts)}
    except (OSError, ValueError, KeyError, TypeError):
        return None
