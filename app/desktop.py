"""Portable Windows entry point. The standard app.web entry keeps its Docker transport."""
import argparse
from functools import partial
import os
from pathlib import Path
import sys
import webbrowser

from app.agent.cli_runtime import prepare_desktop_cli
from app.settings import prepare_data_dir
from app.workspace.coordinator import Workspace
from app.workspace.http import create_server


def _open_workspace(url):
    print('正在開啟 RepoLore 首頁…', flush=True)
    try:
        opened = webbrowser.open(url)
    except (OSError, webbrowser.Error):
        opened = False
    if not opened:
        print('請將下列網址貼到瀏覽器，即可開啟 RepoLore。', flush=True)
    print(url, flush=True)
    print('使用期間請保留此視窗。按 Ctrl+C 可結束。', flush=True)


def main():
    parser = argparse.ArgumentParser(description='RepoLore for Windows x64')
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--project', type=Path, help='Open an existing committed Git repository')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--no-browser', action='store_true', help='Serve without opening a browser or creating a shortcut')
    mode.add_argument('--install-shortcut', action='store_true', help='Create the desktop shortcut and exit')
    args = parser.parse_args()
    project = args.project.resolve() if args.project else None
    install = Path(__file__).resolve().parent.parent
    os.chdir(install)
    portable = Path(sys.executable).resolve().parent == install / 'runtime'
    if portable:
        os.environ['PATH'] = os.pathsep.join((str(install / 'tools/git/cmd'),
                                              str(install / 'tools/rg'), os.environ.get('PATH', '')))
    if args.install_shortcut and not portable:
        raise RuntimeError('請從 Windows x64 發行包的 runtime\\python.exe 建立捷徑。')
    if portable and not args.no_browser:
        try:
            from app.workspace.shortcut import install_shortcut
            shortcut = install_shortcut(install)
        except (ImportError, OSError, RuntimeError) as error:
            if args.install_shortcut:
                raise RuntimeError(f'桌面捷徑建立失敗：{error}') from None
            print('無法建立桌面捷徑，仍可繼續使用。下次可重貼安裝指令，或依 ZIP 內的 Quickstart.txt 啟動。',
                  file=sys.stderr, flush=True)
        else:
            if args.install_shortcut:
                print(shortcut, flush=True)
                return
            print(f'桌面捷徑已就緒：{Path(shortcut).stem}', flush=True)
    from app.workspace.native import NativeProject

    prepare_desktop_cli(interactive=not args.no_browser)
    directory, warning = prepare_data_dir()
    if warning:
        print(warning, file=sys.stderr, flush=True)
    workspace = Workspace(factory=partial(NativeProject, data_dir=directory))
    with create_server(args.port, workspace=workspace) as server:
        try:
            if project:
                workspace.open_project(project)
            url = f'http://127.0.0.1:{server.server_port}'
            if args.no_browser:
                print(url, flush=True)
            else:
                _open_workspace(url)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            workspace.close()


def _standalone_console():
    # Explorer creates a console for the shortcut. Keep that window open on error.
    if os.name != 'nt' or not sys.stdin or not sys.stdin.isatty():
        return False
    import ctypes
    processes = (ctypes.c_ulong * 2)()
    return ctypes.windll.kernel32.GetConsoleProcessList(processes, len(processes)) == 1


def run():
    try:
        main()
    except KeyboardInterrupt:
        print('已取消啟動。準備好後可重新開啟 RepoLore。', file=sys.stderr, flush=True)
        return 130
    except (ValueError, RuntimeError, OSError) as error:
        print(str(error), file=sys.stderr, flush=True)
        if '--no-browser' not in sys.argv and '--install-shortcut' not in sys.argv and _standalone_console():
            try:
                input('按 Enter 關閉視窗。')
            except (EOFError, KeyboardInterrupt):
                pass
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(run())
