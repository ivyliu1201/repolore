"""Local, source-free timings for preparation and model work."""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
from time import monotonic
from threading import Lock

_write_lock = Lock()


class Timings:
    def __init__(self, database):
        self.path = Path(database).with_suffix('.timings.jsonl')

    @contextmanager
    def measure(self, stage, **fields):
        started = monotonic()
        result = {'success': False}
        try:
            yield result
            result['success'] = True
        finally:
            record = {'stage': stage, 'at': datetime.now(timezone.utc).isoformat(),
                      'seconds': monotonic() - started, **fields, **result}
            with _write_lock, self.path.open('a', encoding='utf-8') as stream:
                stream.write(json.dumps(record, ensure_ascii=False) + '\n')
