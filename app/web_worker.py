"""Line-delimited JSON worker and compatible public entry points."""
import argparse
import json
import sys

from app.workspace.control import marker
from app.workspace.project import WebProject
from app.workspace.readers import read_conversation, read_source


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('repository')
    parser.add_argument('--database', default='/data/project.sqlite3')
    parser.add_argument('--source', action='store_true')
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
    if args.source or args.conversation:
        try:
            result = {'ok': True, **(read_conversation(args.repository, args.database) if args.conversation
                                     else read_source(args.repository, args.database, json.loads(sys.stdin.readline())))}
        except (ValueError, KeyError, OSError, RuntimeError):
            result = {'ok': False, 'error': '無法讀取已保存對話' if args.conversation else '無法讀取指定 commit 來源'}
        print(json.dumps(result, ensure_ascii=False), flush=True)
        return
    project = WebProject(args.repository, args.database)
    try:
        for line in sys.stdin:
            try:
                result = {'ok': True, **project.dispatch(json.loads(line))}
            except (ValueError, OSError, RuntimeError, KeyError) as error:
                result = {'ok': False, 'error': str(error), 'project': project.project()}
            except Exception:
                result = {'ok': False, 'error': '後端處理失敗，請檢查執行環境', 'project': project.project()}
            print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        project.close()


if __name__ == '__main__':
    main()
