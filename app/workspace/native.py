"""Windows transport for a worker using the portable runtime and committed sources."""
import msvcrt
import os
from pathlib import Path
import subprocess
import sys

from app.repository import database_path
from app.web_bridge import WorkerProcess
from .control import marker
from .readers import read_conversation, read_source
from .windows_job import WorkerJob


class NativeProject(WorkerProcess):
    def __init__(self, repository):
        self.root = Path(repository).resolve()
        self.database = database_path(self.root)
        self.database.parent.mkdir(parents=True, exist_ok=True)
        self.lease = self.database.with_suffix('.lock').open('a+b')
        try:
            self.lease.seek(0)
            msvcrt.locking(self.lease.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            self.lease.close()
            raise RuntimeError('此專案已在另一個 Project Agent 視窗開啟，請先關閉該視窗。') from None
        try:
            command = [sys.executable, '-X', 'utf8', '-m', 'app.web_worker',
                       str(self.root), '--database', str(self.database)]
            self._start(command, cwd=Path(__file__).resolve().parents[2],
                        env={**os.environ, 'PYTHONIOENCODING': 'utf-8'})
            try:
                # No model process can start before the first dispatch.
                self.job = WorkerJob(self.process)
            except OSError:
                self.process.kill()
                self.process.wait(timeout=5)
                raise
        except Exception:
            self.lease.close()
            raise

    def read_source(self, request):
        if not self.is_alive():
            raise RuntimeError('專案已停止')
        return {'ok': True, **read_source(self.root, self.database, request)}

    def read_conversation(self, request):
        return {'ok': True, **read_conversation(self.root, self.database)}

    def yield_preparation(self, token=None):
        token = token or self.prepare_token
        if token and self.is_alive():
            marker(token).touch()

    def close(self):
        with self.close_lock:
            if self.stopping.is_set():
                return
            self.stopping.set()
            try:
                if self.process.poll() is None and not self.lock.locked():
                    self.process.stdin.close()
                    try:
                        self.process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        pass
            finally:
                self.job.close()
                try:
                    self.process.wait(timeout=5)
                finally:
                    self.lease.close()
