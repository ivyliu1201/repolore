"""Line-delimited JSON worker entry point."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import sys
import threading

from app.build_info import ROOT, source_fingerprint
from app.web_bridge import READ_ACTIONS
from app.workspace.project import WebProject
from app.workspace.readers import read_conversation, read_disclosures, read_source


def read_request(args, request):
    action = request['action']
    if action == 'version':
        return {'version': source_fingerprint(ROOT)}
    if action == 'conversation':
        return read_conversation(args.repository, args.database)
    if action == 'disclosures':
        return read_disclosures(args.repository, args.database)
    if action == 'source':
        return read_source(args.repository, args.database, request)
    raise ValueError('不支援的操作')


def serve(args):
    output = threading.Lock()

    def respond(request, project):
        readonly = request.get('action') in READ_ACTIONS
        try:
            if request.get('action') == 'stop':
                payload = {'stopped': project is not None and project.stop_model()}
            else:
                payload = read_request(args, request) if readonly else project.dispatch(request)
            result = {'ok': True, **payload}
        except Exception as error:
            if request.get('action') == 'stop':
                result = {'ok': False, 'error': '停止失敗，可重試'}
            elif readonly:
                result = {'ok': False, 'error': '讀取失敗，可重試'}
            else:
                expected = isinstance(error, (ValueError, OSError, RuntimeError, KeyError))
                message = str(error) if expected else '後端處理失敗，請檢查執行環境'
                result = {'ok': False, 'error': message}
                continuation = (request.get('action') == 'ask_continue'
                                or request.get('action') == 'map' and 'continue' in request)
                if continuation and isinstance(error, ValueError):
                    result['invalid_request'] = True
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
                if action == 'stop':
                    respond(request, project)
                    continue
                if action in READ_ACTIONS:
                    reads.submit(respond, request, project)
                    continue
                # Version checks and read-only queries must never open a project or interrupt messages.
                if project is None:
                    project = WebProject(args.repository, args.database)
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
