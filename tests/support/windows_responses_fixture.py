"""Exercise a released Windows ZIP with the real CLI/SDK/MCP and a local model double.

Run: python -m tests.support.windows_responses_fixture ZIP --codex C:/path/to/codex.exe
The fixture uses its own Codex home and synthetic credentials. No hosted model is used.
"""
import argparse
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
from unittest.mock import patch
import uuid

from tests.live.windows_release import verify


class ResponsesFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        body = b'{"object":"list","data":[],"models":[]}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not self.path.endswith('/responses'):
            return self.send_error(404)
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        names = {tool.get('name') for tool in request.get('tools', [])}
        if names.intersection({'view_image', 'exec_command', 'shell', 'apply_patch', 'create_goal'}):
            raise AssertionError('An out-of-scope built-in tool reached the synthetic model')
        inputs = request['input']
        response_id = 'resp_' + uuid.uuid4().hex
        if inputs[-1].get('type') == 'function_call_output':
            source = json.dumps(inputs[-1]['output'], ensure_ascii=False)
            if 'ready_for_collection' not in source:
                raise ValueError('MCP did not return the committed synthetic source: ' + source[:500])
            revision = re.search(r'\b[0-9a-f]{40}\b', source).group()
            evidence = [{'path': 'service.py', 'start': 1, 'end': 2}]
            answer = {'commit': revision, 'summary': 'order_status returns ready_for_collection.',
                      'claims': [{'text': 'Returns ready_for_collection.', 'status': 'Verified',
                                  'evidence': evidence}], 'features': [{'name': 'Order status',
                                  'description': 'Returns the order state.', 'evidence': evidence}],
                      'candidates': [], 'additions': [], 'layers': [], 'unread': [], 'impact': [], 'recommendations': [], 'risks': [], 'verification': []}
            item = {'type': 'message', 'id': 'msg_' + uuid.uuid4().hex, 'role': 'assistant',
                    'status': 'completed', 'content': [{'type': 'output_text', 'text': json.dumps(answer)}]}
        else:
            item = {'type': 'function_call', 'namespace': 'mcp__repolore', 'name': 'read_source',
                    'call_id': 'call_' + uuid.uuid4().hex,
                    'arguments': json.dumps({'path': 'service.py', 'start': 1, 'end': 2})}
        events = [{'type': 'response.created', 'response': {'id': response_id}},
                  {'type': 'response.output_item.done', 'item': item},
                  {'type': 'response.completed', 'response': {'id': response_id, 'status': 'completed'}}]
        body = ''.join('data: ' + json.dumps(event) + '\n\n' for event in events).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('zip', type=Path)
    parser.add_argument('--codex', type=Path, required=True)
    args = parser.parse_args()
    with ExitStack() as resources:
        cli_home = Path(resources.enter_context(tempfile.TemporaryDirectory(prefix='repolore-offline-codex-')))
        server = resources.enter_context(ThreadingHTTPServer(('127.0.0.1', 0), ResponsesFixture))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        resources.callback(server.shutdown)
        config = f'''
model = "gpt-5.4"
model_provider = "release_fixture"
[model_providers.release_fixture]
name = "Synthetic release validation"
base_url = "http://127.0.0.1:{server.server_port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
'''
        (cli_home / 'config.toml').write_text(config, encoding='utf-8')
        resources.enter_context(patch.dict(os.environ, {'CODEX_HOME': str(cli_home),
                                                        'OPENAI_API_KEY': 'local-fixture-no-real-key'}))
        subprocess.run([str(args.codex), 'login', '--with-api-key'], input=b'local-fixture-no-real-key\n',
                       capture_output=True, timeout=20, check=True)
        print('Local synthetic provider; no hosted model or personal login.', flush=True)
        verify(args.zip.resolve(), args.codex.resolve())


if __name__ == '__main__':
    main()
