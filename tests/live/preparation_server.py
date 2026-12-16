"""Real Docker/model UI acceptance with an explicit picker and isolated volume."""
import argparse
import json
from pathlib import Path
from time import monotonic
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server
from app.web_bridge import DockerProject


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--volume', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--port', type=int, default=8768)
    args = parser.parse_args()
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)

    class MeasuredProject(DockerProject):
        def __init__(self, repository):
            super().__init__(repository, volume=args.volume)

        def dispatch(self, request):
            started = monotonic()
            result = super().dispatch(request)
            record = {'action': request['action'], 'seconds': monotonic() - started,
                      'ok': result.get('ok'), 'error': result.get('error'),
                      'completed': len(result.get('answers', [])), 'failed': len(result.get('errors', [])),
                      'pending': len(result.get('pending', []))}
            with (output / 'http-timings.jsonl').open('a', encoding='utf-8') as stream:
                stream.write(json.dumps(record, ensure_ascii=False) + '\n')
            print(json.dumps(record, ensure_ascii=False), flush=True)
            return result

    server = create_server(args.port, Workspace(lambda: args.repository, MeasuredProject))
    print(f'http://127.0.0.1:{args.port}; controlled picker; isolated volume {args.volume}', flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        server.workspace.close()


if __name__ == '__main__':
    main()
