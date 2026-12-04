"""Control the SMTC player's render sessions through Core Audio."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import Future
import ctypes
from ctypes import wintypes
import logging
import ntpath
import threading

log = logging.getLogger(__name__)
TIMEOUT_S = 0.75


class SessionVolume:
    def __init__(self, operation: Callable[[str, float | None, threading.Event], float | None]
                 | None = None) -> None:
        self._operation = operation or _session_volume
        self._work: Future[float | None] | None = None

    async def __call__(self, source: str, level: float | None) -> float | None:
        # Keep at most one worker, even if a COM call never returns. A daemon
        # also lets the process exit without waiting on a hung audio service.
        if self._work is not None and not self._work.done():
            return None
        work: Future[float | None] = Future()
        cancelled = threading.Event()

        def run() -> None:
            try:
                result = self._operation(source, level, cancelled)
            except Exception as exc:
                log.debug("Windows session volume unavailable: %r", exc)
                result = None
            work.set_result(result)

        threading.Thread(target=run, name="afterglow-session-volume", daemon=True).start()
        self._work = work
        try:
            return await asyncio.wait_for(asyncio.shield(asyncio.wrap_future(work)), TIMEOUT_S)
        except TimeoutError:
            return None
        finally:
            cancelled.set()


def same_app(source: str, app_id: str) -> bool:
    """Whether an audio session's AppUserModelID belongs to the player `source` (both
    case-folded). A packaged app (family!entry) often plays its audio from a helper of
    the same package: Apple Music plays from AMPLibraryAgent ("...!libraryserver"), not
    AppleMusic.exe ("...!app"), so packaged ids match on the package family."""
    if not source or not app_id:
        return False
    if source == app_id:
        return True
    family, sep, _ = source.partition("!")
    return bool(sep and family) and app_id.partition("!")[0] == family


def _app_id(pid: int) -> str:
    kernel = ctypes.WinDLL("kernel32")
    open_process = kernel.OpenProcess
    open_process.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    open_process.restype = wintypes.HANDLE
    close_handle = kernel.CloseHandle
    close_handle.argtypes = [wintypes.HANDLE]
    get_app_id = kernel.GetApplicationUserModelId
    get_app_id.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.UINT), wintypes.LPWSTR]
    get_app_id.restype = wintypes.LONG
    handle = open_process(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return ""
    try:
        size = wintypes.UINT()
        if get_app_id(handle, ctypes.byref(size), None) != 122:  # ERROR_INSUFFICIENT_BUFFER
            return ""
        buffer = ctypes.create_unicode_buffer(size.value)
        return buffer.value.casefold() if get_app_id(handle, ctypes.byref(size), buffer) == 0 else ""
    finally:
        close_handle(handle)


def _session_volume(source: str, level: float | None, cancelled: threading.Event) -> float | None:
    # Lazy imports keep the platform boundary lightweight and keep COM work
    # on the worker. Initialize explicitly on every worker thread.
    import comtypes

    comtypes.CoInitializeEx()
    try:
        return _access_sessions(source, level, cancelled)
    finally:
        comtypes.CoUninitialize()


def _desktop_app_pids(app: str, cancelled: threading.Event) -> set[int]:
    """Resolve an explicit desktop AppUserModelID on top-level windows."""
    from comtypes import COMError, GUID
    from pycaw.api.mmdeviceapi import IPropertyStore, PROPERTYKEY

    key = PROPERTYKEY(GUID("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}"), 5)
    get_store = ctypes.OleDLL("shell32").SHGetPropertyStoreForWindow
    store_pointer = ctypes.POINTER(IPropertyStore)
    get_store.argtypes = [wintypes.HWND, ctypes.POINTER(GUID), ctypes.POINTER(store_pointer)]
    user = ctypes.WinDLL("user32")
    get_pid = user.GetWindowThreadProcessId
    get_pid.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    get_pid.restype = wintypes.DWORD
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    enum_windows = user.EnumWindows
    enum_windows.argtypes = [callback_type, wintypes.LPARAM]
    pids: set[int] = set()

    @callback_type
    def visit(hwnd, _):
        if cancelled.is_set():
            return False
        store = store_pointer()
        try:
            get_store(hwnd, ctypes.byref(IPropertyStore._iid_), ctypes.byref(store))
            prop = store.GetValue(key)
            try:
                value = prop.GetValue()
            finally:
                prop.clear()
            if isinstance(value, str) and value.casefold() == app:
                pid = wintypes.DWORD()
                if get_pid(hwnd, ctypes.byref(pid)):
                    pids.add(pid.value)
        except (COMError, OSError):
            pass  # The window may have closed during enumeration.
        return True

    enum_windows(visit, 0)
    return pids


def _access_sessions(source: str, level: float | None, cancelled: threading.Event) -> float | None:
    from comtypes import CLSCTX_ALL, COMError
    from psutil import Error as ProcessError, Process
    from pycaw.api.audioclient import ISimpleAudioVolume
    from pycaw.api.audiopolicy import IAudioSessionControl2, IAudioSessionManager2
    from pycaw.utils import AudioUtilities

    app = ntpath.normcase(source)
    by_executable = "\\" in app or app.endswith(".exe")
    desktop_pids = (_desktop_app_pids(app, cancelled)
                    if "!" not in app and not by_executable else set())
    enumerator = AudioUtilities.GetDeviceEnumerator()
    devices = enumerator.EnumAudioEndpoints(0, 1)  # eRender, DEVICE_STATE_ACTIVE
    identities: dict[int, tuple[str, str]] = {}
    matches = []
    for index in range(devices.GetCount()):
        if cancelled.is_set():
            return None
        try:
            device = devices.Item(index)
            manager = device.Activate(IAudioSessionManager2._iid_, CLSCTX_ALL, None)
            sessions = manager.QueryInterface(IAudioSessionManager2).GetSessionEnumerator()
            count = sessions.GetCount()
        except COMError:
            continue  # A device can disappear during enumeration.
        for item in range(count):
            if cancelled.is_set():
                return None
            try:
                session = sessions.GetSession(item).QueryInterface(IAudioSessionControl2)
                state = session.GetState()
                pid = session.GetProcessId()
                if not pid or state == 2:  # System sounds or an expired session.
                    continue
                if pid not in identities:
                    app_id = _app_id(pid)
                    path = ntpath.normcase(Process(pid).exe()) if by_executable else ""
                    identities[pid] = app_id, path
                app_id, path = identities[pid]
                if same_app(app, app_id) or pid in desktop_pids:
                    matches.append((state, "", session.QueryInterface(ISimpleAudioVolume)))
                elif path and app in (path, ntpath.basename(path)):
                    matches.append((state, path, session.QueryInterface(ISimpleAudioVolume)))
            except (COMError, ProcessError):
                continue  # The audio session or its process can exit at any time.

    # An executable basename alone cannot disambiguate two different installs.
    if len({path for _, path, _ in matches}) > 1:
        return None
    current = None
    for _, _, volume in sorted(matches, key=lambda match: match[0], reverse=True):
        if cancelled.is_set():
            return None
        try:
            if level is not None:
                volume.SetMasterVolume(level, None)
            if current is None:
                current = volume.GetMasterVolume()
            if level is None:
                break
        except COMError:
            continue
    return current
