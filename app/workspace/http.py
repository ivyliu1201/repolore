"""Loopback HTTP routes and explicit static assets; delegates work to Workspace."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from .coordinator import CancelledOperation, Workspace

WEB_ROOT = Path(__file__).resolve().parents[2] / 'web'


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
            if url.path == '/api/disclosures':
                if self.headers.get('Origin') not in (None, 'http://' + self.headers['Host']):
                    return self.send_json(403, {'error': '不允許的來源'})
                return self.perform({'action': 'disclosures'})
            if url.path == '/api/source':
                params = {key: values[0] for key, values in parse_qs(url.query).items()}
                return self.perform({**params, 'action': 'source'})
            assets = {'/': ('index.html', 'text/html'), '/app.js': ('app.js', 'text/javascript'), '/style.css': ('style.css', 'text/css')}
            assets.update({f'/modules/{name}.js': (f'modules/{name}.js', 'text/javascript')
                           for name in ('api', 'dom', 'formatting', 'project', 'source', 'chat', 'models', 'graph-data',
                                      'map-view', 'layers', 'flow-graph', 'detail-panel', 'structure-panel',
                                      'privacy-view', 'consent')})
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
                    or self.headers.get('X-RepoLore-Request') != '1'
                    or self.headers.get('Content-Type', '').split(';')[0] != 'application/json'):
                return self.send_json(403, {'error': '不允許的來源'})
            action = {'/api/select-folder': 'select', '/api/index': 'index', '/api/ask': 'ask',
                      '/api/ask/continue': 'ask_continue',
                      '/api/consent': 'consent', '/api/disclosures/clear': 'disclosures_clear',
                      '/api/exclusions': 'exclusions', '/api/map': 'map', '/api/stop': 'stop',
                      '/api/explain': 'explain', '/api/explanations': 'explanations',
                      '/api/leave': 'leave', '/api/conversation/new': 'conversation_new'}.get(self.path)
            if not action:
                return self.send_json(404, {'error': '找不到此操作'})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                # 500 × 300 characters, including JSON surrogate-pair escapes.
                max_length = 2_000_000 if action == 'exclusions' else 32000
                if not 0 <= length <= max_length:
                    raise ValueError('請求內容過長')
                request = json.loads(self.rfile.read(length) or b'{}')
                if not isinstance(request, dict):
                    raise ValueError('無效的請求')
            except (ValueError, UnicodeError):
                return self.send_json(400, {'error': '無效的請求'})
            self.perform({**request, 'action': action})

        def perform(self, request):
            try:
                result = workspace.execute({**request, 'expected_session': self.headers.get('X-RepoLore-Session')})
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
