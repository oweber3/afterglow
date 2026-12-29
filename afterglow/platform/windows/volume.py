"""Control the SMTC player's render sessions through Core Audio."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import Future
import ctypes
from ctypes import wintypes
import logging
import ntpath
import queue
import threading

log = logging.getLogger(__name__)
TIMEOUT_S = 0.75
# A COM call can hang for good (a wedged audio service). After a timeout the
# worker is abandoned and the next operation runs on a fresh thread, so one
# stuck call no longer disables the volume for every player until the backend
# restarts (AG17). At most this many stuck workers are kept: with the audio
# service completely wedged, one thread per retry would be a leak. A worker
# that finally returns ends and frees its slot at once.
MAX_STUCK_WORKERS = 2


class VolumeOperationFailed(RuntimeError):
    """A volume operation that couldn't run or finish: a timeout, a busy audio
    service, a COM failure. Unlike None (the player has no audio session, so no
    volume at all), it says nothing about whether the player has a volume, so
    the caller keeps the level it shows and the slider stays."""


class SessionVolume:
    """One player's volume through Core Audio, run on a worker thread.

    ``__call__`` returns the level, or None when the player has no matching
    audio session (no volume to control). It raises VolumeOperationFailed when
    the operation failed, timed out, or couldn't start yet: a transient
    problem, not a missing volume.

    One daemon thread serves every operation, so polling the volume no longer
    starts a thread per poll. A COM call that doesn't return within TIMEOUT_S
    is abandoned together with its thread (at most MAX_STUCK_WORKERS of them)
    and the next operation gets a fresh worker: before that, one hung call made
    every read and write fail until the backend restarted (AG17). An abandoned
    worker serves nothing more: its queued jobs fail at once, and a sentinel on
    its own queue ends it as soon as its call returns, so its slot is free again.
    A worker left waiting for work it will never get would have held its slot for
    good, and one that ran the jobs queued behind a stuck call would block again
    and hold its slot for good too.
    """

    def __init__(self, operation: Callable[[str, float | None, threading.Event], float | None]
                 | None = None) -> None:
        self._operation = operation or _session_volume
        self._jobs: queue.SimpleQueue | None = None  # the live worker's own queue
        self._abandoned: threading.Event | None = None  # set when that worker is given up
        self._worker: threading.Thread | None = None
        self._stuck: list[threading.Thread] = []  # abandoned workers, maybe still in a COM call

    def _stuck_count(self) -> int:
        """How many abandoned workers are still inside their call."""
        self._stuck = [t for t in self._stuck if t.is_alive()]
        return len(self._stuck)

    async def __call__(self, source: str, level: float | None) -> float | None:
        if self._stuck_count() >= MAX_STUCK_WORKERS:
            raise VolumeOperationFailed("the audio service is still stuck")
        jobs = self._jobs
        if jobs is None or self._worker is None or not self._worker.is_alive():
            jobs = self._jobs = queue.SimpleQueue()
            abandoned = self._abandoned = threading.Event()
            self._worker = threading.Thread(target=self._work, args=(jobs, abandoned), daemon=True,
                                            name="afterglow-session-volume")
            self._worker.start()
        # (level, failure): a result rather than an exception, so an operation
        # that finishes after its caller gave up is not an unretrieved exception.
        work: Future[tuple[float | None, str | None]] = Future()
        cancelled = threading.Event()
        jobs.put((source, level, cancelled, work))
        try:
            # Shield: a cancelled poll must not cancel the worker's operation.
            result, failure = await asyncio.wait_for(asyncio.shield(asyncio.wrap_future(work)), TIMEOUT_S)
        except TimeoutError:
            # The worker is stuck in a call that may never return: walk away from
            # it, so later reads and writes get a fresh one (AG17).
            self._abandon_worker()
            raise VolumeOperationFailed(f"the audio service didn't answer in {TIMEOUT_S} s") from None
        finally:
            cancelled.set()
        if failure is not None:
            raise VolumeOperationFailed(failure)
        return result

    def _abandon_worker(self) -> None:
        """Stop waiting for the live worker: it is stuck in a call that may never
        return. Every job still queued behind that call fails at once, since its
        worker will never serve it and served it would only block too; then a
        sentinel ends the worker as soon as its call does. The next operation
        starts its own thread."""
        worker, jobs, self._worker, self._jobs = self._worker, self._jobs, None, None
        abandoned, self._abandoned = self._abandoned, None
        if abandoned is not None:
            abandoned.set()
        if jobs is not None:
            while True:
                try:
                    job = jobs.get_nowait()
                except queue.Empty:
                    break
                if job is None:
                    continue  # a sentinel from an earlier abandon, if any
                work = job[3]
                if not work.done():
                    work.set_result((None, "the audio service is still stuck"))
            jobs.put(None)
        if worker is not None and worker.is_alive():
            self._stuck.append(worker)
            log.debug("the audio service didn't answer: abandoning its worker thread")

    def _work(self, jobs: queue.SimpleQueue, abandoned: threading.Event) -> None:
        """A worker thread: run the jobs of its own queue until it is abandoned."""
        while True:
            job = jobs.get()
            if job is None:  # abandoned after a timeout: this thread is done
                return
            source, level, cancelled, work = job
            if abandoned.is_set():
                return  # its caller gave up on this worker: it serves nothing more
            if cancelled.is_set() or work.done():
                continue  # whoever queued it gave up: it must not reach Core Audio
            try:
                work.set_result((self._operation(source, level, cancelled), None))
            except Exception as exc:  # noqa: BLE001 - one bad call must not end the thread
                log.debug("Windows session volume unavailable: %r", exc)
                work.set_result((None, repr(exc)))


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

    def give_up() -> None:
        raise VolumeOperationFailed("the caller stopped waiting")

    app = ntpath.normcase(source)
    by_executable = "\\" in app or app.endswith(".exe")
    desktop_pids = (_desktop_app_pids(app, cancelled)
                    if "!" not in app and not by_executable else set())
    enumerator = AudioUtilities.GetDeviceEnumerator()
    devices = enumerator.EnumAudioEndpoints(0, 1)  # eRender, DEVICE_STATE_ACTIVE
    identities: dict[int, tuple[str, str]] = {}
    matches = []
    # COM calls that failed: a wedged or restarting audio service fails them all,
    # and that is not the same as a player with no audio session (AG57).
    failed = 0
    for index in range(devices.GetCount()):
        if cancelled.is_set():
            give_up()
        try:
            device = devices.Item(index)
            manager = device.Activate(IAudioSessionManager2._iid_, CLSCTX_ALL, None)
            sessions = manager.QueryInterface(IAudioSessionManager2).GetSessionEnumerator()
            count = sessions.GetCount()
        except COMError:
            failed += 1
            continue  # A device can disappear during enumeration.
        for item in range(count):
            if cancelled.is_set():
                give_up()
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
            except COMError:
                failed += 1
                continue  # A session can disappear at any time; the audio service can fail.
            except ProcessError:
                continue  # Its process exited: an ordinary race, not a failure.

    # An executable basename alone cannot disambiguate two different installs.
    if len({path for _, path, _ in matches}) > 1:
        return None
    current = None
    for _, _, volume in sorted(matches, key=lambda match: match[0], reverse=True):
        if cancelled.is_set():
            give_up()
        try:
            if level is not None:
                volume.SetMasterVolume(level, None)
            if current is None:
                current = volume.GetMasterVolume()
            if level is None:
                break
        except COMError:
            failed += 1
            continue
    if current is None and failed:
        raise VolumeOperationFailed(
            f"Core Audio failed {failed} time(s) for {source!r}: a stuck or restarting audio service")
    return current
