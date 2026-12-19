"""Ephemeral question stages and counts from actual source-read receipts."""
import json
from pathlib import Path

from .disclosure import sent_chars


class QuestionProgress:
    def __init__(self, database, message_id, attempt, *, sides=None):
        self.path = Path(database).with_suffix('.progress.json')
        self.data = {'message_id': message_id, 'attempt': attempt}
        if sides is not None:
            self.data['sides'] = sides

    def begin(self, revision, log):
        if 'offset' not in self.data:
            self.data.update(commit=revision, log=str(log), offset=log.stat().st_size if log.exists() else 0)
        else:
            self.data['round'] = self.data.get('round', 1) + 1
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


def _receipt_progress(log, offset, commit, sides=None):
    receipts = []
    files = set()
    ranges = 0
    limit = latest = None
    if log.exists():
        with log.open('rb') as stream:
            stream.seek(offset)
            for line in stream:
                try:
                    item = json.loads(line)
                except ValueError:
                    continue  # A concurrent append may not yet be complete.
                kind = item.get('kind', 'read')
                if kind == 'turn':
                    limit = (limit or 0) + item['limit'] if item.get('limit') else None
                    continue
                if item.get('commit') != commit:
                    continue
                receipts.append(item)
                if kind == 'read':
                    files.add(item['path'])
                    ranges += 1
                if kind in ('read', 'search'):
                    start = item.get('start')
                    latest = dict(kind=kind, path=item['path'], start=start, end=item.get('end', start))
    result = dict(files_read=len(files), ranges_read=ranges, chars=sent_chars(receipts),
                  limit=limit, latest=latest)
    if sides is not None:
        result['sides'] = {side: dict(read=len(files.intersection(paths)), total=len(paths))
                           for side, paths in sides.items() if paths}
    return result


def question_progress(database, message=None):
    if message and message['status'] != 'pending':
        return None
    try:
        data = json.loads(Path(database).with_suffix('.progress.json').read_text(encoding='utf-8'))
        if message is None:
            if 'sides' not in data or not Path(data['log']).exists():
                return None
        elif (data['message_id'] != message['id'] or data['commit'] != message['commit']
              or data['attempt'] != message['updated_at']):
            return None
        if data['stage'] not in {'model', 'validation', 'repair'}:
            return None
        result = _receipt_progress(Path(data['log']), data['offset'], data['commit'], data.get('sides'))
        if 'round' in data:
            result['round'] = data['round']
        return {'stage': data['stage'], **result}
    except (OSError, ValueError, KeyError, TypeError):
        return None
