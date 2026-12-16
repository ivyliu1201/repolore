"""Line-delimited JSON worker entry point."""
import argparse
import json
import sys

from app.build_info import ROOT, source_fingerprint
from app.workspace.control import marker
from app.workspace.project import WebProject
from app.workspace.readers import read_conversation, read_source


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--database', default='/data/project.sqlite3')
    parser.add_argument('--conversation', action='store_true')
    parser.add_argument('--reader', action='store_true')
    args = parser.parse_args(argv)
    if args.reader:
        for line in sys.stdin:
            try:
                request = json.loads(line)
                if request['action'] == 'yield_preparation':
                    marker(request['token']).touch()
                    payload = {}
                elif request['action'] == 'conversation':
                    payload = read_conversation(args.repository, args.database)
                elif request['action'] == 'source':
                    payload = read_source(args.repository, args.database, request)
                else:
                    raise ValueError('Unsupported reader action')
                result = {'ok': True, **payload}
            except (ValueError, KeyError, OSError, RuntimeError):
                result = {'ok': False, 'error': '讀取失敗，可重試'}
            print(json.dumps(result, ensure_ascii=False), flush=True)
        return
    if args.conversation:
        try:
            result = {'ok': True, **read_conversation(args.repository, args.database)}
        except (ValueError, KeyError, OSError, RuntimeError):
            result = {'ok': False, 'error': '無法讀取已保存對話'}
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return
    project = None
    try:
        for line in sys.stdin:
            if project is None:
                # Docker checks the image before any project data is opened.
                if is_version_request(line):
                    print(json.dumps({'ok': True, 'version': source_fingerprint(ROOT)}), flush=True)
                    continue
                # A project that cannot open ends the worker, so the host reports a start failure.
                project = WebProject(args.repository, args.database)
            try:
                result = {'ok': True, **project.dispatch(json.loads(line))}
            except (ValueError, OSError, RuntimeError, KeyError) as error:
                result = {'ok': False, 'error': str(error), 'project': project.project()}
            except Exception:
                result = {'ok': False, 'error': '後端處理失敗，請檢查執行環境', 'project': project.project()}
            print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        if project is not None:
            project.close()


def is_version_request(line):
    try:
        return json.loads(line).get('action') == 'version'
    except (ValueError, AttributeError):
        return False


if __name__ == '__main__':
    main()
