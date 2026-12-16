"""Usage acceptance: controlled folder selection, real HTTP/Docker/Codex backend."""
import argparse
import json
from pathlib import Path

from app.workspace.coordinator import Workspace
from app.workspace.http import create_server


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('fixture', type=Path)
    parser.add_argument('--port', type=int, default=8768)
    args = parser.parse_args()
    fixture = json.loads(args.fixture.read_text(encoding='utf-8'))
    workspace = Workspace(picker=lambda: fixture['repository'])
    server = create_server(args.port, workspace)
    print(f'http://127.0.0.1:{args.port} (controlled picker; real Docker backend)', flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        workspace.close()


if __name__ == '__main__':
    main()
