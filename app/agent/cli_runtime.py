"""Resolve the user's Windows CLI and select an instruction-free login context."""
import os
from pathlib import Path
import shutil
import subprocess


def windows_codex():
    # Search PATH entries explicitly. Never run a command from the selected repo.
    search_path = os.pathsep.join(entry for entry in os.get_exec_path()
                                  if entry and Path(entry).is_absolute())
    binary = shutil.which('codex.exe', path=search_path)
    if binary:
        return Path(binary).resolve()
    shim = shutil.which('codex.cmd', path=search_path)
    if shim:
        package = Path(shim).parent / 'node_modules' / '@openai' / 'codex'
        vendor = Path('vendor/x86_64-pc-windows-msvc')
        for base in (package / 'node_modules/@openai/codex-win32-x64', package,
                     package.parent / 'codex-win32-x64'):
            for folder in ('bin', 'codex'):
                candidate = base / vendor / folder / 'codex.exe'
                if candidate.is_file():
                    return candidate.resolve()
    raise RuntimeError('找不到 Codex CLI。請先安裝 Windows x64 版 Codex CLI，在新開的 PowerShell 確認 codex --version 可執行，再重新開啟 RepoLore。')


def _logged_in(binary):
    try:
        status = subprocess.run([str(binary), 'login', 'status'], stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=20)
    except subprocess.TimeoutExpired:
        raise RuntimeError('確認 Codex 登入狀態逾時。請確認 codex --version 可執行，再重新開啟 RepoLore。') from None
    except OSError as error:
        raise RuntimeError(f'無法執行 Codex CLI。請確認 codex --version 可執行，再重新開啟 RepoLore。\n{error}') from None
    return status.returncode == 0


def prepare_desktop_cli(interactive):
    if interactive:
        print('正在確認 Codex 登入狀態…', flush=True)
    binary = windows_codex()
    home = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')
    dedicated = any(path.is_file() and path.stat().st_size
                    for path in (home / 'AGENTS.override.md', home / 'AGENTS.md'))
    if dedicated:
        home = Path(os.environ['LOCALAPPDATA']) / 'RepoLore/codex'
        home.mkdir(parents=True, exist_ok=True)
        os.environ['CODEX_HOME'] = str(home)
    os.environ['REPOLORE_DESKTOP_CODEX_BIN'] = str(binary)
    if _logged_in(binary):
        return
    if not interactive:
        raise RuntimeError(r'Codex 尚未登入。請從桌面捷徑開啟 RepoLore，或在安裝目錄執行 .\runtime\python.exe -B -X utf8 -m app.desktop 完成授權。')
    if dedicated:
        print('RepoLore 使用專用環境，首次開啟需要登入。', flush=True)
    print('請在 Codex 官方登入頁完成授權，接著會自動開啟 RepoLore。', flush=True)
    try:
        login = subprocess.run([str(binary), 'login'])
    except KeyboardInterrupt:
        raise RuntimeError('已取消登入。準備好後，重新開啟 RepoLore 即可繼續。') from None
    if login.returncode or not _logged_in(binary):
        raise RuntimeError('登入尚未完成。請重新開啟 RepoLore，再依 Codex 官方畫面完成授權。')
