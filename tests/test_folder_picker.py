"""Native picker ownership and subprocess transport without opening a dialog."""
import ctypes
from ctypes import wintypes
import os
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app import folder_picker, web_bridge


@pytest.mark.skipif(os.name != 'nt', reason='Windows window ownership')
@pytest.mark.parametrize('valid', [True, False])
def test_windows_owner_retains_pointer_width_and_rejects_closed_window(monkeypatch, valid):
    handle = 2**40 + 37
    user = SimpleNamespace(GetForegroundWindow=Mock(return_value=handle), IsWindow=Mock(return_value=valid))
    monkeypatch.setattr(ctypes, 'WinDLL', Mock(return_value=user))
    assert folder_picker._windows_owner() == (handle if valid else None)
    assert user.GetForegroundWindow.restype == wintypes.HWND
    assert user.IsWindow.argtypes == [wintypes.HWND]
    user.IsWindow.assert_called_once_with(handle)
    user.GetForegroundWindow.reset_mock()
    assert folder_picker._windows_owner(handle) == (handle if valid else None)
    user.GetForegroundWindow.assert_not_called()


@pytest.mark.skipif(os.name != 'nt', reason='Windows window ownership')
@pytest.mark.parametrize('selected', [None, 'C:\\projects\\範例 專案'])
def test_folder_selection_passes_browser_owner_and_keeps_cancel_result(monkeypatch, selected):
    import json

    handle = 2**40 + 37
    monkeypatch.setattr(folder_picker, '_windows_owner', lambda: handle)
    run = Mock(return_value=SimpleNamespace(returncode=0, stdout=json.dumps(selected)))
    monkeypatch.setattr(web_bridge.subprocess, 'run', run)
    assert web_bridge.select_folder() == selected
    command = run.call_args.args[0]
    assert command[-2:] == ['--owner', str(handle)]
    assert run.call_args.kwargs['creationflags'] == web_bridge.CREATE_FLAGS
    assert run.call_args.kwargs['capture_output'] is True


@pytest.mark.skipif(os.name != 'nt', reason='Windows window ownership')
def test_windows_folder_selection_can_start_without_foreground_owner(monkeypatch):
    monkeypatch.setattr(folder_picker, '_windows_owner', lambda: None)
    run = Mock(return_value=SimpleNamespace(returncode=0, stdout='null'))
    monkeypatch.setattr(web_bridge.subprocess, 'run', run)
    assert web_bridge.select_folder() is None
    assert '--owner' not in run.call_args.args[0]


@pytest.mark.skipif(os.name != 'nt', reason='Windows folder dialog')
def test_choose_folder_passes_owner_to_native_dialog(monkeypatch):
    native = Mock(return_value='C:\\projects\\example')
    monkeypatch.setattr(folder_picker, '_windows_folder', native)
    assert folder_picker.choose_folder(1234) == 'C:\\projects\\example'
    native.assert_called_once_with(1234)
