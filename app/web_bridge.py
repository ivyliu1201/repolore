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
from app.settings import resolve_model


CREATE_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0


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
    """Serial JSON requests over stdio shared by the native and Docker workers."""
    _model_catalog = None
    start_error = '分析程序無法啟動，請確認安裝內容完整'

    def _start(self, command, **process_options):
        self.conversation_readonly = False
        self.reader_stream = False
        self.prepare_token = None
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
                                        creationflags=CREATE_FLAGS, **process_options)
        self.responses = queue.Queue()
        self.lock = threading.Lock()
        self.close_lock = threading.Lock()
        self.stopping = threading.Event()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for line in self.process.stdout:
                self.responses.put(json.loads(line))
        except (ValueError, OSError):
            pass
        finally:
            self.responses.put(None)

    def dispatch(self, request):
        with self.lock:
            if self.stopping.is_set() or self.process.poll() is not None:
                raise RuntimeError('分析程序已停止，請重新選取專案')
            cached = type(self)._model_catalog
            if request['action'] == 'models' and cached and cached[0] == resolve_model() and monotonic() - cached[1] < 300:
                return deepcopy(cached[2])
            try:
                if request['action'] == 'prepare' and not request.get('cached_only') and self.reader_stream:
                    self.prepare_token = request.get('_prepare_token') or uuid.uuid4().hex
                    request = {**request, '_prepare_token': self.prepare_token}
                self.process.stdin.write(json.dumps(request, ensure_ascii=False) + '\n')
                self.process.stdin.flush()
                result = self.responses.get(timeout=300)
            except (BrokenPipeError, OSError, queue.Empty):
                self.close()
                raise RuntimeError('分析程序未回應，請檢查登入狀態後重新選取專案') from None
            finally:
                self.prepare_token = None
            if result is None:
                raise RuntimeError(self.start_error)
            if result.get('project') is not None:
                self.conversation_readonly = result['project'].get('conversation_readonly', False)
                self.reader_stream = result['project'].get('reader_stream', False)
            if request['action'] == 'models' and result.get('ok') is not False:
                type(self)._model_catalog = (resolve_model(), monotonic(), deepcopy(result))
            return result

    def is_alive(self):
        return not self.stopping.is_set() and self.process.poll() is None


class DockerProject(WorkerProcess):
    start_error = 'Docker 後端無法啟動，請確認 Docker 已啟動且 pua-mvp:local 映像已建置'

    def __init__(self, repository, *, volume=None):
        self.root = Path(repository).resolve()
        digest = hashlib.sha256(os.path.normcase(str(self.root)).encode('utf-8')).hexdigest()[:24]
        self.volume = volume or 'pua-web-' + digest
        self.name = 'pua-web-session-' + uuid.uuid4().hex[:12]
        self.reader_process = None
        self.reader_lock = threading.Lock()
        model = resolve_model()
        command = ['docker', 'run', '--rm', '-i', '--name', self.name, '--read-only', '--tmpfs', '/tmp',
                   *(['--env', 'PUA_MODEL=' + model] if model else []),
                   '--mount', mount('type=bind', f'source={self.root}', 'target=/repository', 'readonly'),
                   '--mount', mount('type=volume', f'source={self.volume}', 'target=/data'),
                   '--mount', 'type=volume,source=pua-codex,target=/home/agent/.codex',
                   '--entrypoint', 'python', 'pua-mvp:local', '-m', 'app.web_worker', '/repository']
        self._start(command)

    def _reader_request(self, request):
        with self.reader_lock:
            if not self.is_alive():
                raise RuntimeError('專案已停止')
            if self.reader_process is None or self.reader_process.poll() is not None:
                self.reader_process = subprocess.Popen(
                    ['docker', 'exec', '-i', self.name, 'python', '-m', 'app.web_worker', '/repository', '--reader'],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    text=True, encoding='utf-8', creationflags=CREATE_FLAGS)
                self.reader_responses = queue.Queue()
                def read(process, responses):
                    try:
                        for line in process.stdout:
                            responses.put(json.loads(line))
                    except (ValueError, OSError):
                        pass
                    finally:
                        responses.put(None)
                threading.Thread(target=read, args=(self.reader_process, self.reader_responses), daemon=True).start()
            try:
                self.reader_process.stdin.write(json.dumps(request, ensure_ascii=False) + '\n')
                self.reader_process.stdin.flush()
                result = self.reader_responses.get(timeout=30)
                if result is None:
                    raise OSError('Reader stopped')
                return result
            except (BrokenPipeError, OSError, queue.Empty):
                self.reader_process.kill()
                self.reader_process.wait(timeout=5)
                self.reader_process = None
                raise RuntimeError('讀取通道已停止，可重試；已保存資料仍保留') from None

    def yield_preparation(self, token=None):
        token = token or self.prepare_token
        if token and self.reader_stream:
            return self._reader_request({'action': 'yield_preparation', 'token': token})

    def close(self):
        with self.close_lock:
            self.stopping.set()
            if self.reader_process is not None and self.reader_process.poll() is None:
                self.reader_process.stdin.close()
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

    def read_source(self, request):
        if self.stopping.is_set():
            raise RuntimeError('專案已停止')
        if self.reader_stream:
            return self._reader_request(request)
        result = subprocess.run(['docker', 'exec', '-i', self.name, 'python', '-m', 'app.web_worker',
                                 '/repository', '--source'], input=json.dumps(request), capture_output=True,
                                text=True, encoding='utf-8', creationflags=CREATE_FLAGS, timeout=30)
        if result.returncode:
            raise RuntimeError('來源讀取失敗，請重試')
        return json.loads(result.stdout)

    def read_conversation(self, request):
        if self.reader_stream and self.is_alive():
            return self._reader_request(request)
        if self.is_alive():
            command = ['docker', 'exec', self.name, 'python', '-m', 'app.web_worker', '/repository', '--conversation']
        else:
            # A stopped worker has no exec endpoint. Read only the product's
            # saved conversation, with no repository or login volume mounted.
            command = ['docker', 'run', '--rm', '--network', 'none', '--read-only',
                       '--mount', mount('type=volume', f'source={self.volume}', 'target=/data', 'readonly'),
                       '--entrypoint', 'python', 'pua-mvp:local', '-m', 'app.web_worker', '/repository', '--conversation']
        result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8',
                                creationflags=CREATE_FLAGS, timeout=30)
        if result.returncode:
            raise RuntimeError('對話載入失敗，請重試；已保存內容仍保留')
        return json.loads(result.stdout)
