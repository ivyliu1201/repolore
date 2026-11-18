"""Install the portable app's Windows shell link on the current user's desktop."""
import os
from pathlib import Path
import re
import tempfile

from win32com.shell import shell
import pythoncom


TITLE = 'Project Understanding Agent'
DESCRIPTION = 'Project Understanding Agent • 本機專案分析'
ARGUMENTS = '-B -X utf8 -m app.desktop'


def new_link():
    return pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                      shell.IID_IShellLink)


def install_shortcut(install, desktop=None):
    target = install / 'runtime' / 'python.exe'
    if not target.is_file():
        raise RuntimeError('請先將 Windows x64 發行包完整解壓縮。')
    try:
        if desktop is None:
            desktop = Path(shell.SHGetKnownFolderPath(shell.FOLDERID_Desktop, 0, None))
        return _save(install, target, desktop)
    except pythoncom.com_error as error:
        raise RuntimeError(f'Windows 無法建立桌面捷徑（HRESULT {error.hresult:#x}）') from None


def _save(install, target, desktop):
    # Look for an already installed numbered link even if its former collision was removed.
    pattern = re.compile(re.escape(TITLE) + r'(?: \(\d+\))?\.lnk', re.IGNORECASE)
    candidates = iter(sorted(path for path in desktop.glob(TITLE + '*.lnk') if pattern.fullmatch(path.name)))
    number = 1
    while True:
        path = next(candidates, None)
        if path is None:
            name = TITLE if number == 1 else f'{TITLE} ({number})'
            path = desktop / (name + '.lnk')
            number += 1
        existing = os.path.lexists(path)
        if existing:
            if path.is_symlink() or not path.is_file():
                continue
            link = new_link()
            try:
                link.QueryInterface(pythoncom.IID_IPersistFile).Load(str(path))
            except pythoncom.com_error:
                continue
            if link.GetDescription() != DESCRIPTION or link.GetArguments() != ARGUMENTS:
                continue
            if (Path(link.GetPath(4)[0]) == target and Path(link.GetWorkingDirectory()) == install):
                return path
        else:
            link = new_link()
        link.SetDescription(DESCRIPTION)
        link.SetArguments(ARGUMENTS)
        link.SetPath(str(target))
        link.SetWorkingDirectory(str(install))
        with tempfile.NamedTemporaryFile(dir=desktop, suffix='.lnk', delete=False) as staged:
            temporary = Path(staged.name)
        try:
            link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(temporary), 1)
            if existing:
                temporary.replace(path)
            else:
                # Windows rename fails when another process has just created the destination.
                try:
                    temporary.rename(path)
                except FileExistsError:
                    candidates = iter([path])
                    continue
            return path
        finally:
            temporary.unlink(missing_ok=True)
