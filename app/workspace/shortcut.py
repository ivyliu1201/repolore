"""Install the portable app's Windows shell link on the current user's desktop."""
from contextlib import contextmanager
import ctypes as ct
from ctypes import wintypes
import os
from pathlib import Path
import re
import tempfile
from uuid import UUID


TITLE = 'RepoLore'
DESCRIPTION = 'RepoLore • 本機專案分析'
ARGUMENTS = '-B -X utf8 -m app.desktop'


def _guid(value):
    return UUID(value).bytes_le


def _call(interface, slot, *arguments):
    """Call a COM method at its Windows SDK vtable slot. A failed HRESULT raises OSError."""
    types = [kind for kind, _ in arguments]
    table = ct.cast(interface, ct.POINTER(ct.POINTER(ct.c_void_p))).contents
    return ct.WINFUNCTYPE(ct.HRESULT, ct.c_void_p, *types)(table[slot])(
        interface, *(value for _, value in arguments))


class ShellLink:
    """IShellLinkW and IPersistFile through ctypes.

    ctypes ships signed with Python. Smart App Control may block the unsigned pywin32 modules.
    """

    def __init__(self, link, file):
        self._link = link
        self._file = file

    def _text(self, slot, *extra):
        buffer = ct.create_unicode_buffer(1024)
        _call(self._link, slot, (wintypes.LPWSTR, buffer), (ct.c_int, len(buffer)), *extra)
        return buffer.value

    def target(self):
        return self._text(3, (ct.c_void_p, None), (wintypes.DWORD, 4))  # SLGP_RAWPATH

    def description(self):
        return self._text(6)

    def directory(self):
        return self._text(8)

    def arguments(self):
        return self._text(10)

    def update(self, target, directory):
        for slot, value in ((7, DESCRIPTION), (9, str(directory)), (11, ARGUMENTS), (20, str(target))):
            _call(self._link, slot, (wintypes.LPCWSTR, value))

    def load(self, path):
        _call(self._file, 5, (wintypes.LPCWSTR, str(path)), (wintypes.DWORD, 0))

    def save(self, path):
        _call(self._file, 6, (wintypes.LPCWSTR, str(path)), (wintypes.BOOL, True))


@contextmanager
def _shell_link():
    ole = ct.OleDLL('ole32')
    link, file = ct.c_void_p(), ct.c_void_p()
    ole.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
    try:
        ole.CoCreateInstance(_guid('00021401-0000-0000-C000-000000000046'), None, 1,
                             _guid('000214F9-0000-0000-C000-000000000046'), ct.byref(link))
        _call(link, 0, (ct.c_char_p, _guid('0000010B-0000-0000-C000-000000000046')),
              (ct.POINTER(ct.c_void_p), ct.byref(file)))
        yield ShellLink(link, file)
    finally:
        for interface in (file, link):
            if interface:
                _call(interface, 2)  # IUnknown::Release
        ct.windll.ole32.CoUninitialize()


def _desktop():
    path = ct.c_void_p()
    try:
        ct.OleDLL('shell32').SHGetKnownFolderPath(
            _guid('B4BFCC3A-DB2C-424C-B029-7FE99A87C641'), 0, None, ct.byref(path))
        return Path(ct.wstring_at(path.value))
    finally:
        ct.windll.ole32.CoTaskMemFree(path)


def install_shortcut(install, desktop=None):
    target = install / 'runtime' / 'python.exe'
    if not target.is_file():
        raise RuntimeError('請先將 Windows x64 發行包完整解壓縮。')
    path = _save(install, target, _desktop() if desktop is None else desktop)
    _clear_web_mark(target)
    return path


def _clear_web_mark(target):
    # Smart App Control blocks a local shortcut while its target is marked as downloaded.
    # The user has already started this interpreter. Every other installed file keeps its mark.
    mark = Path(f'{target}:Zone.Identifier')
    if mark.exists():
        mark.unlink(missing_ok=True)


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
        with _shell_link() as link:
            if existing:
                if path.is_symlink() or not path.is_file():
                    continue
                try:
                    link.load(path)
                except OSError:
                    continue
                if link.description() != DESCRIPTION or link.arguments() != ARGUMENTS:
                    continue
                if Path(link.target()) == target and Path(link.directory()) == install:
                    return path
            link.update(target, install)
            with tempfile.NamedTemporaryFile(dir=desktop, suffix='.lnk', delete=False) as staged:
                temporary = Path(staged.name)
            try:
                link.save(temporary)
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
