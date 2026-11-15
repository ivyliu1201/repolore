"""Loopback-only web entry point; backend analysis stays in Docker."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
import uuid
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from app.indexer import Repository
from app.web_bridge import DockerProject, select_folder


WEB_ROOT = Path(__file__).resolve().parent.parent / 'web'


class CancelledOperation(RuntimeError):
    """The request belongs to a project session that has ended."""


class Workspace:
    def __init__(self, picker=select_folder, factory=DockerProject):
        self.picker, self.factory = picker, factory
        self.worker = None
        self.current = None
        self.lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.switching = False
        self.session_id = None
        self.condition = threading.Condition(self.state_lock)
        self.active_action = None
        self.waiting_question = False

    def update(self, response):
        if response.get('project') is not None:
            metadata = {key: self.current[key] for key in ('path', 'name', 'session_id')}
            self.current = {**response['project'], **metadata}
            response = {**response, 'project': self.current}
        return response

    def open_project(self, path):
        repo = Repository(path)
        repo.head()
        if not (repo.root / '.git').is_dir():
            raise ValueError('目前支援獨立 Git 專案目錄，尚不支援外部 gitdir 或 worktree')
        next_worker = self.factory(repo.root)
        try:
            response = next_worker.dispatch({'action': 'project'})
            if response.get('ok') is False:
                raise RuntimeError(response['error'])
        except Exception:
            next_worker.close()
            raise
        with self.state_lock:
            self.worker = next_worker
            self.session_id = uuid.uuid4().hex
            self.current = {'path': str(repo.root), 'name': repo.root.name, 'session_id': self.session_id}
            return self.update(response)

    def check_session(self, request):
        expected = request.get('expected_session')
        if expected is not None and expected != self.session_id:
            raise CancelledOperation('專案已切換，舊操作已取消')

    def navigate(self, request):
        with self.state_lock:
            self.check_session(request)
            if self.switching:
                raise RuntimeError('專案切換尚未完成')
            self.switching = True
            previous, current = self.worker, self.current
            self.session_id = None
            self.condition.notify_all()
        try:
            try:
                if previous:
                    previous.close()
            except Exception:
                # Keep the original handle available for another stop attempt.
                with self.state_lock:
                    self.session_id = uuid.uuid4().hex
                    if self.current:
                        self.current = {**self.current, 'session_id': self.session_id}
                raise
            with self.state_lock:
                self.worker = self.current = None
                self.lock = threading.Lock()
                self.active_action = None
                self.waiting_question = False
            if request['action'] == 'leave':
                return {'project': None}
            try:
                path = self.picker()
                if path:
                    return self.open_project(path)
            except Exception:
                if current:
                    self.open_project(current['path'])
                raise
            if current:
                self.open_project(current['path'])
            return {'cancelled': True, 'project': self.current}
        finally:
            with self.state_lock:
                self.switching = False

    def execute(self, request):
        if request['action'] in ('select', 'leave'):
            return self.navigate(request)
        with self.state_lock:
            self.check_session(request)
            if self.switching:
                raise RuntimeError('專案切換尚未完成')
            if not self.worker:
                raise ValueError('請先選擇本機資料夾')
            worker, session, operation_lock = self.worker, self.session_id, self.lock
            readonly = request['action'] == 'source' and hasattr(worker, 'read_source')
            queued = False
            queued_at = monotonic()
            if not readonly:
                if operation_lock.locked() and request['action'] == 'ask' and self.active_action in {'prepare', 'explain'}:
                    if self.waiting_question:
                        raise RuntimeError('已有問題等待目前分析完成')
                    self.waiting_question = queued = True
                if queued or request['action'] == 'prepare' and self.waiting_question:
                    while operation_lock.locked() or not queued and self.waiting_question:
                        self.condition.wait(timeout=1)
                        if session != self.session_id:
                            raise CancelledOperation('專案已切換，舊操作已取消')
                        if monotonic() - queued_at > 240:
                            if queued:
                                self.waiting_question = False
                            raise RuntimeError('等待目前模型回合逾時，可重試')
                if not operation_lock.acquire(blocking=False):
                    raise RuntimeError('目前操作尚未完成')
                if queued:
                    self.waiting_question = False
                self.active_action = request['action']
            waiting_seconds = monotonic() - queued_at
        try:
            try:
                service_started = monotonic()
                response = worker.read_source(request) if readonly else worker.dispatch(request)
                if request['action'] == 'ask':
                    response['waiting_seconds'] = waiting_seconds
                    response['service_seconds'] = monotonic() - service_started
            except Exception:
                with self.state_lock:
                    if session != self.session_id:
                        raise CancelledOperation('專案已切換，舊操作已取消') from None
                raise
            with self.state_lock:
                if session != self.session_id:
                    raise CancelledOperation('專案已切換，舊操作已取消')
                return self.update(response)
        finally:
            if not readonly:
                with self.state_lock:
                    operation_lock.release()
                    if session == self.session_id:
                        self.active_action = None
                    self.condition.notify_all()

    def close(self):
        if self.worker:
            self.worker.close()


def create_server(port=8766, workspace=None):
    workspace = workspace or Workspace()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send_json(self, status, result):
            body = json.dumps(result, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def valid_host(self):
            return self.headers.get('Host') in {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}

        def do_GET(self):
            if not self.valid_host():
                return self.send_json(403, {'error': '不允許的來源'})
            url = urlsplit(self.path)
            if url.path == '/api/project':
                return self.send_json(200, {'project': workspace.current})
            if url.path == '/api/models':
                return self.perform({'action': 'models'})
            if url.path == '/api/conversation':
                return self.perform({'action': 'conversation'})
            if url.path == '/api/source':
                params = {key: values[0] for key, values in parse_qs(url.query).items()}
                return self.perform({**params, 'action': 'source'})
            assets = {'/': ('index.html', 'text/html'), '/app.js': ('app.js', 'text/javascript'), '/style.css': ('style.css', 'text/css')}
            assets.update({f'/modules/{name}.js': (f'modules/{name}.js', 'text/javascript')
                           for name in ('api', 'dom', 'formatting', 'project', 'graph', 'details', 'source', 'chat', 'models')})
            if url.path not in assets:
                return self.send_json(404, {'error': '找不到此頁面'})
            filename, mime = assets[url.path]
            data = (WEB_ROOT / filename).read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', mime + '; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            expected_origin = 'http://' + self.headers.get('Host', '')
            if (not self.valid_host() or self.headers.get('Origin') not in (None, expected_origin)
                    or self.headers.get('X-PUA-Request') != '1'
                    or self.headers.get('Content-Type', '').split(';')[0] != 'application/json'):
                return self.send_json(403, {'error': '不允許的來源'})
            action = {'/api/select-folder': 'select', '/api/index': 'index', '/api/ask': 'ask',
                      '/api/explain': 'explain', '/api/prepare': 'prepare', '/api/leave': 'leave', '/api/conversation/new': 'conversation_new'}.get(self.path)
            if not action:
                return self.send_json(404, {'error': '找不到此操作'})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 <= length <= 32000:
                    raise ValueError('請求內容過長')
                request = json.loads(self.rfile.read(length) or b'{}')
                if not isinstance(request, dict):
                    raise ValueError('無效的請求')
            except (ValueError, UnicodeError):
                return self.send_json(400, {'error': '無效的請求'})
            self.perform({**request, 'action': action})

        def perform(self, request):
            try:
                result = workspace.execute({**request, 'expected_session': self.headers.get('X-PUA-Session')})
                self.send_json(502 if result.get('ok') is False else 200, result)
            except CancelledOperation as error:
                self.send_json(409, {'error': str(error), 'cancelled': True})
            except (ValueError, KeyError) as error:
                self.send_json(400, {'error': str(error), **({'project': workspace.current} if request['action'] in ('select', 'leave') else {})})
            except (RuntimeError, OSError) as error:
                self.send_json(503, {'error': str(error), **({'project': workspace.current} if request['action'] in ('select', 'leave') else {})})

    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    server.workspace = workspace
    return server


def main():
    parser = argparse.ArgumentParser(description='Project Understanding Agent local web app')
    parser.add_argument('--port', type=int, default=8766)
    args = parser.parse_args()
    server = create_server(args.port)
    print(f'http://127.0.0.1:{server.server_port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        server.workspace.close()


if __name__ == '__main__':
    main()
