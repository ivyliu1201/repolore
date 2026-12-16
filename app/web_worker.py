"""Line-delimited JSON worker entry point."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import sys
import threading

from app.build_info import ROOT, source_fingerprint
from app.web_bridge import READ_ACTIONS
from app.workspace.project import WebProject
from app.workspace.readers import read_conversation, read_source


def read_request(args, project, request):
    action = request['action']
    if action == 'version':
        return {'version': source_fingerprint(ROOT)}
    if action == 'conversation':
        return read_conversation(args.repository, args.database)
    if action == 'source':
        return read_source(args.repository, args.database, request)
    target = request['target']
    if not isinstance(target, str):
        raise ValueError('Invalid preparation request ID')
    if project is not None:
        project.yield_preparation(target)
    return {}


def serve(args):
    output = threading.Lock()

    def respond(request, project):
        readonly = request.get('action') in READ_ACTIONS
        try:
            payload = read_request(args, project, request) if readonly else project.dispatch(request)
            result = {'ok': True, **payload}
        except Exception as error:
            if readonly:
                result = {'ok': False, 'error': '讀取失敗，可重試'}
            else:
                expected = isinstance(error, (ValueError, OSError, RuntimeError, KeyError))
                message = str(error) if expected else '後端處理失敗，請檢查執行環境'
                result = {'ok': False, 'error': message}
                try:
                    result['project'] = project.project()
                except (ValueError, OSError, RuntimeError, KeyError):
                    # A failed repository may also be unable to supply its current state.
                    pass
        if 'id' in request:
            result['id'] = request['id']
        with output:
            print(json.dumps(result, ensure_ascii=False), flush=True)

    project = None
    try:
        with ThreadPoolExecutor(max_workers=1) as work, ThreadPoolExecutor(max_workers=2) as reads:
            for line in sys.stdin:
                request = json.loads(line)
                action = request.get('action')
                if action in READ_ACTIONS:
                    reads.submit(respond, request, project)
                    continue
                # Version checks and read-only queries must never open a project or interrupt messages.
                if project is None:
                    project = WebProject(args.repository, args.database)
                if action == 'prepare' and not request.get('cached_only') and 'id' in request:
                    project.queue_preparation(request['id'])
                work.submit(respond, request, project)
    finally:
        if project is not None:
            project.close()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--database', default='/data/project.sqlite3')
    parser.add_argument('--conversation', action='store_true')
    args = parser.parse_args(argv)
    if args.conversation:
        try:
            result = {'ok': True, **read_conversation(args.repository, args.database)}
        except (ValueError, KeyError, OSError, RuntimeError):
            result = {'ok': False, 'error': '無法讀取已保存對話'}
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return
    serve(args)


if __name__ == '__main__':
    main()
