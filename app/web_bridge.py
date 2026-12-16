"""Shared worker protocol and the Docker transport used by app.web."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import uuid
from copy import deepcopy
from time import monotonic
from app.build_info import ROOT, source_fingerprint
from app.settings import resolve_model


CREATE_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
READ_ACTIONS = frozenset({'source', 'conversation', 'version', 'yield_preparation'})


def select_folder():
    command = [sys.executable, '-m', 'app.folder_picker']
    if os.name == 'nt':
        from app.folder_picker import _windows_owner
        owner = _windows_owner()
        if owner:
            command.extend(['--owner', str(owner)])
    result = subprocess.run(command,
                            cwd=Path(__file__).resolve().parent.parent, capture_output=True,
                            creationflags=CREATE_FLAGS, text=True, encoding='utf-8')
    if result.returncode:
        raise RuntimeError('無法開啟系統資料夾視窗')
    return json.loads(result.stdout)


def mount(*parts):
    stream = io.StringIO()
    csv.writer(stream, lineterminator='').writerow(parts)
    return stream.getvalue()


class WorkerProcess:
    """One stdio connection, with serial model work and independent reads."""
    _model_catalog = None
    start_error = '分析程序無法啟動，請確認安裝內容完整'

    def _start(self, command, **process_options):
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
                                        creationflags=CREATE_FLAGS, **process_options)
        self.pending = {}
        self.pending_lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.disconnected = threading.Event()
        self.active = None
        self.lock = threading.Lock()
        self.close_lock = threading.Lock()
        self.stopping = threading.Event()
        threading.Thread(target=self._read_responses, daemon=True).start()

    def _disconnect(self):
        with self.pending_lock:
            self.disconnected.set()
            for replies in self.pending.values():
                replies.put(None)
            self.pending.clear()

    def _read_responses(self):
        try:
            for line in self.process.stdout:
                response = json.loads(line)
                if not isinstance(response, dict):
                    break
                request_id = response.pop('id', None)
                if not isinstance(request_id, str):
                    continue
                with self.pending_lock:
                    replies = self.pending.pop(request_id, None)
                if replies is not None:
                    replies.put(response)
        except (ValueError, OSError):
            pass
        finally:
            self._disconnect()

    def request(self, payload, timeout):
        request_id = uuid.uuid4().hex
        action = payload['action']
        line = json.dumps({**payload, 'id': request_id}, ensure_ascii=False) + '\n'
        replies = queue.Queue()
        try:
            with self.write_lock:
                # Publish the target before writing. A yield can capture its ID
                # immediately, but its own line must follow the prepare line.
                with self.pending_lock:
                    if self.disconnected.is_set():
                        raise EOFError
                    self.pending[request_id] = replies
                    if action not in READ_ACTIONS:
                        self.active = (action, request_id)
                try:
                    self.process.stdin.write(line)
                    self.process.stdin.flush()
                except (OSError, ValueError) as error:
                    self._disconnect()
                    raise BrokenPipeError from error
            result = replies.get(timeout=timeout)
            if result is None:
                raise EOFError
            return result
        finally:
            with self.pending_lock:
                self.pending.pop(request_id, None)
                if self.active == (action, request_id):
                    self.active = None

    def dispatch(self, request):
        with self.lock:
            if not self.is_alive():
                raise RuntimeError('分析程序已停止，請重新選取專案')
            cached = type(self)._model_catalog
            if request['action'] == 'models' and cached and cached[0] == resolve_model() and monotonic() - cached[1] < 300:
                return deepcopy(cached[2])
            try:
                result = self.request(request, timeout=300)
            except EOFError:
                raise RuntimeError(self.start_error) from None
            except (OSError, queue.Empty):
                self.close()
                raise RuntimeError('分析程序未回應，請檢查登入狀態後重新選取專案') from None
            if request['action'] == 'models' and result.get('ok') is not False:
                type(self)._model_catalog = (resolve_model(), monotonic(), deepcopy(result))
            return result

    def is_alive(self):
        return not self.stopping.is_set() and not self.disconnected.is_set() and self.process.poll() is None

    def _read(self, payload):
        if not self.is_alive():
            raise RuntimeError('專案已停止')
        try:
            result = self.request(payload, timeout=30)
        except (OSError, EOFError, queue.Empty):
            raise RuntimeError('讀取通道已停止，可重試；已保存資料仍保留') from None
        if result.get('ok') is False:
            raise RuntimeError(result['error'])
        return result

    def yield_preparation(self):
        with self.pending_lock:
            active = self.active
        if active and active[0] == 'prepare':
            return self._read({'action': 'yield_preparation', 'target': active[1]})

    def read_source(self, request):
        return self._read({**request, 'action': 'source'})

    def read_conversation(self, request):
        if self.is_alive():
            return self._read({**request, 'action': 'conversation'})
        return self.read_saved_conversation()


class DockerProject(WorkerProcess):
    start_error = 'Docker 後端無法啟動，請確認 Docker 已啟動且 pua-mvp:local 映像已建置'

    def __init__(self, repository, *, volume=None):
        self.root = Path(repository).resolve()
        digest = hashlib.sha256(os.path.normcase(str(self.root)).encode('utf-8')).hexdigest()[:24]
        self.volume = volume or 'pua-web-' + digest
        self.name = 'pua-web-session-' + uuid.uuid4().hex[:12]
        model = resolve_model()
        command = ['docker', 'run', '--rm', '-i', '--name', self.name, '--read-only', '--tmpfs', '/tmp',
                   *(['--env', 'PUA_MODEL=' + model] if model else []),
                   '--mount', mount('type=bind', f'source={self.root}', 'target=/repository', 'readonly'),
                   '--mount', mount('type=volume', f'source={self.volume}', 'target=/data'),
                   '--mount', 'type=volume,source=pua-codex,target=/home/agent/.codex',
                   '--entrypoint', 'python', 'pua-mvp:local', '-m', 'app.web_worker', '/repository']
        expected = source_fingerprint(ROOT)
        try:
            self._start(command)
        except OSError as error:
            raise RuntimeError(self.start_error) from error
        try:
            result = self.request({'action': 'version'}, timeout=30)
        except (OSError, EOFError, queue.Empty):
            result = None
        if not isinstance(result, dict) or result.get('ok') is not True or result.get('version') != expected:
            self.close()
            # Docker run reserves 125–127 for failures starting the container or command.
            if result is None and self.process.poll() in (125, 126, 127):
                raise RuntimeError(self.start_error)
            raise RuntimeError('Docker 映像與目前程式不一致，請在專案根目錄執行 docker build -t pua-mvp:local . 後重新選擇專案')

    def close(self):
        with self.close_lock:
            self.stopping.set()
            if self.process.poll() is None:
                if not self.lock.locked():
                    self.process.stdin.close()
                    try:
                        self.process.wait(timeout=5)
                        return
                    except subprocess.TimeoutExpired:
                        pass
                # Do not wait for the model or acquire the active dispatch lock.
                try:
                    subprocess.run(['docker', 'stop', '--time', '3', self.name], capture_output=True,
                                   creationflags=CREATE_FLAGS, timeout=15, check=True)
                    self.process.wait(timeout=5)
                except (subprocess.SubprocessError, OSError):
                    raise RuntimeError('無法停止舊專案，請確認 Docker 狀態後重試返回或更換專案') from None

    def read_saved_conversation(self):
        command = ['docker', 'run', '--rm', '--network', 'none', '--read-only',
                   '--mount', mount('type=volume', f'source={self.volume}', 'target=/data', 'readonly'),
                   '--entrypoint', 'python', 'pua-mvp:local', '-m', 'app.web_worker', '/repository', '--conversation']
        result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8',
                                creationflags=CREATE_FLAGS, timeout=30)
        if result.returncode:
            raise RuntimeError('對話載入失敗，請重試；已保存內容仍保留')
        return json.loads(result.stdout)
