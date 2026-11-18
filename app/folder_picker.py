"""Native folder selection in a separate process, without browser file uploads."""
import json
import os


def _windows_folder():
    import ctypes as ct
    from ctypes import wintypes
    from uuid import UUID

    # Windows Common Item Dialog, in folder-selection mode.
    clsid = UUID('DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7').bytes_le
    iid = UUID('D57C7288-D4AD-4768-BE02-9D969532D960').bytes_le
    ole = ct.OleDLL('ole32')
    dialog = ct.c_void_p()
    item = ct.c_void_p()
    path = ct.c_void_p()

    def method(instance, slot, result, *arguments):
        # Call the named interface method at its Windows SDK vtable slot.
        table = ct.cast(instance, ct.POINTER(ct.POINTER(ct.c_void_p))).contents
        return ct.WINFUNCTYPE(result, ct.c_void_p, *arguments)(table[slot])

    def check(status):
        if status < 0:
            raise ct.WinError(status)

    ole.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
    try:
        ole.CoCreateInstance(clsid, None, 1, iid, ct.byref(dialog))
        options = wintypes.DWORD()
        get_options = method(dialog, 10, ct.c_long, ct.POINTER(wintypes.DWORD))
        set_options = method(dialog, 9, ct.c_long, wintypes.DWORD)
        set_title = method(dialog, 17, ct.c_long, wintypes.LPCWSTR)
        show = method(dialog, 3, ct.c_long, wintypes.HWND)
        check(get_options(dialog, ct.byref(options)))
        # FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
        check(set_options(dialog, options.value | 0x20 | 0x40 | 0x800))
        check(set_title(dialog, '選擇本機 Git 專案'))
        status = show(dialog, None)
        if status & 0xffffffff == 0x800704C7:  # HRESULT_FROM_WIN32(ERROR_CANCELLED)
            return None
        check(status)
        get_result = method(dialog, 20, ct.c_long, ct.POINTER(ct.c_void_p))
        check(get_result(dialog, ct.byref(item)))
        get_display_name = method(item, 5, ct.c_long, wintypes.DWORD, ct.POINTER(ct.c_void_p))
        check(get_display_name(item, 0x80058000, ct.byref(path)))  # SIGDN_FILESYSPATH
        return ct.wstring_at(path)
    finally:
        if path:
            ct.windll.ole32.CoTaskMemFree(path)
        for interface in (item, dialog):
            if interface:
                method(interface, 2, wintypes.ULONG)(interface)  # IUnknown::Release
        ct.windll.ole32.CoUninitialize()


def choose_folder():
    if os.name == 'nt':
        return _windows_folder()
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes('-topmost', True)
    try:
        return filedialog.askdirectory(parent=root, title='選擇本機 Git 專案', mustexist=True) or None
    finally:
        root.destroy()


if __name__ == '__main__':
    print(json.dumps(choose_folder(), ensure_ascii=True))
