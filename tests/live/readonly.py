"""Verify OS-enforced source read-only mounting using an owned synthetic repository."""
from contextlib import contextmanager
import hashlib
import json
import subprocess

from app.web_bridge import mount
from tests.conftest import repository


def main():
    with contextmanager(repository.__wrapped__)() as (repo, database, write, commit, git):
        write('readonly-probe.txt', 'Owned synthetic read-only acceptance fixture\n')
        revision = commit()
        before = hashlib.sha256((repo / 'readonly-probe.txt').read_bytes()).hexdigest()
        status = git('status', '--porcelain')
        data = database.parent / 'data'
        data.mkdir()
        script = '''
import errno, json
from pathlib import Path
from app.indexer import index_repository
source = Path('/repository/readonly-probe.txt')
assert source.read_text() == 'Owned synthetic read-only acceptance fixture\\n'
try:
    source.write_text('must be refused')
except OSError as error:
    assert error.errno in (errno.EROFS, errno.EACCES), error
else:
    raise AssertionError('Source mount allowed writes')
index = index_repository('/repository', '/data/index.sqlite3')
assert Path('/data/index.sqlite3').exists()
print(json.dumps({'source_write_refused': True, 'external_index_saved': True, 'commit': index['commit']}))
'''
        result = subprocess.run(['docker', 'run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp',
                                 '--mount', mount('type=bind', f'source={repo}', 'target=/repository', 'readonly'),
                                 '--mount', mount('type=bind', f'source={data}', 'target=/data'),
                                 '--entrypoint', 'python', 'repolore:local', '-c', script],
                                capture_output=True, text=True, encoding='utf-8', timeout=60)
        assert result.returncode == 0, result.stderr
        output = json.loads(result.stdout)
        assert output['commit'] == revision
        assert hashlib.sha256((repo / 'readonly-probe.txt').read_bytes()).hexdigest() == before
        assert git('status', '--porcelain') == status
        print(json.dumps(output), flush=True)


if __name__ == '__main__':
    main()
