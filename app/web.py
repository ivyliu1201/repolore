"""Stable local web entry point; implementation lives in app.workspace."""
import argparse

from app.workspace.coordinator import CancelledOperation, Workspace
from app.workspace.http import WEB_ROOT, create_server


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
