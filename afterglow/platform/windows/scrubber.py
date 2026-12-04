"""Seek Apple Music for Windows through its own progress slider (UI Automation).

Apple Music for Windows reports `seek: false` to Windows' media controls and
ignores their seek requests. Its progress slider, though, is a UI Automation
slider (RangeValue pattern, value = position in seconds) in both the main
window (AutomationId "LCDScrubber") and the mini player ("Scrubber"), and
setting its value moves the song, exactly like dragging it.

Setting the value is a UI Automation call to the app: it never focuses or
raises a window, never moves the mouse and never sends keys. (This module
never calls `SetFocus`, and it touches no other control.)

Plain ctypes, no extra package: the few COM calls needed go through the
interfaces' vtables. Every UI Automation call is blocking, so they all run on
one daemon worker thread of their own (COM is initialised there once, multithreaded,
as Microsoft recommends for UI Automation clients); the async methods only
hand work to it. Apple Music closing, restarting or changing layout just makes
the cached slider stale: the next call looks for it again.
"""

from __future__ import annotations

import ctypes
import logging
import os
import threading
import time
import asyncio
import queue
from concurrent.futures import Future
from ctypes import wintypes
from typing import Any, Callable

log = logging.getLogger(__name__)

APPLE_MUSIC_EXE = "applemusic.exe"
# The progress sliders' AutomationIds: main window first, then the mini player.
SLIDER_IDS = ("LCDScrubber", "Scrubber")
# How long a "found" / "not found" answer is trusted before looking again.
RECHECK_S = 5.0
# A queued seek that waited longer than this is dropped (its caller gave up).
SEEK_STALE_S = 2.0


# -- the automation layer ------------------------------------------------------
class Slider:
    """One found progress slider (a live UI Automation element)."""

    def __init__(self, pattern: Any, element: Any, automation_id: str) -> None:
        self._pattern = pattern
        self._element = element
        self.automation_id = automation_id

    def value(self) -> float:
        return _call_double(self._pattern, _RV_GET_VALUE)

    def maximum(self) -> float:
        return _call_double(self._pattern, _RV_GET_MAXIMUM)

    def read_only(self) -> bool:
        out = wintypes.BOOL()
        _hr(_vcall(self._pattern, _RV_GET_READONLY, ctypes.HRESULT, ctypes.POINTER(wintypes.BOOL))(
            self._pattern, ctypes.byref(out)))
        return bool(out.value)

    def set_value(self, seconds: float) -> None:
        _hr(_vcall(self._pattern, _RV_SET_VALUE, ctypes.HRESULT, ctypes.c_double)(self._pattern, seconds))

    def release(self) -> None:
        for p in (self._pattern, self._element):
            _release(p)
        self._pattern = self._element = None


class UIAutomation:
    """Finds Apple Music's progress slider. Call only on one thread (the worker)."""

    def __init__(self) -> None:
        self._uia: ctypes.c_void_p | None = None

    def _client(self) -> ctypes.c_void_p:
        if self._uia is None:
            hr = _ole32.CoInitializeEx(None, _COINIT_MULTITHREADED)
            if hr < 0 and hr != _RPC_E_CHANGED_MODE:
                _hr(hr)
            uia = ctypes.c_void_p()
            _hr(_ole32.CoCreateInstance(ctypes.byref(_CLSID_CUIAutomation), None, _CLSCTX_INPROC_SERVER,
                                        ctypes.byref(_IID_IUIAutomation), ctypes.byref(uia)))
            self._uia = uia
        return self._uia

    def find_slider(self) -> Slider | None:
        """Apple Music's progress slider, or None (not running, no window, no slider)."""
        windows = apple_music_windows()
        if not windows:
            return None
        uia = self._client()
        for automation_id in SLIDER_IDS:
            cond = _property_condition(uia, _UIA_AutomationIdPropertyId, automation_id)
            try:
                for hwnd in windows:
                    slider = _find_in_window(uia, hwnd, cond, automation_id)
                    if slider is not None:
                        return slider
            finally:
                _release(cond)
        return None


def _find_in_window(uia: Any, hwnd: int, cond: Any, automation_id: str) -> Slider | None:
    root = ctypes.c_void_p()
    if _vcall(uia, _UIA_ELEMENT_FROM_HANDLE, ctypes.HRESULT, wintypes.HWND, ctypes.POINTER(ctypes.c_void_p))(
            uia, hwnd, ctypes.byref(root)) < 0 or not root:
        return None
    try:
        element = ctypes.c_void_p()
        if _vcall(root, _EL_FIND_FIRST, ctypes.HRESULT, ctypes.c_int, ctypes.c_void_p,
                  ctypes.POINTER(ctypes.c_void_p))(root, _TreeScope_Descendants, cond, ctypes.byref(element)) < 0 \
                or not element:
            return None
        unknown = ctypes.c_void_p()
        hr = _vcall(element, _EL_GET_CURRENT_PATTERN, ctypes.HRESULT, ctypes.c_int,
                    ctypes.POINTER(ctypes.c_void_p))(element, _UIA_RangeValuePatternId, ctypes.byref(unknown))
        if hr < 0 or not unknown:
            _release(element)
            return None
        pattern = ctypes.c_void_p()
        hr = _vcall(unknown, 0, ctypes.HRESULT, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
            unknown, ctypes.byref(_IID_IUIAutomationRangeValuePattern), ctypes.byref(pattern))
        _release(unknown)
        if hr < 0 or not pattern:
            _release(element)
            return None
        return Slider(pattern, element, automation_id)
    finally:
        _release(root)


# -- the seeker: what the media reader uses -------------------------------------
class _Worker:
    """One daemon thread that runs jobs in order (UI Automation calls can hang
    when an app stops responding; a daemon thread never holds up exit)."""

    def __init__(self, name: str) -> None:
        self._jobs: queue.SimpleQueue[Any] = queue.SimpleQueue()
        self._closed = False
        threading.Thread(target=self._run, name=name, daemon=True).start()

    def _run(self) -> None:
        while True:
            job = self._jobs.get()
            if job is None:
                return
            fn, args, fut = job
            if not fut.set_running_or_notify_cancel():
                continue
            try:
                fut.set_result(fn(*args))
            except BaseException as e:  # handed to whoever awaits it
                fut.set_exception(e)

    def submit(self, fn: Callable[..., Any], *args: Any) -> Future[Any]:
        if self._closed:
            raise RuntimeError("worker closed")
        fut: Future[Any] = Future()
        self._jobs.put((fn, args, fut))
        return fut

    def close(self, last: Callable[[], Any] | None = None) -> None:
        if not self._closed:
            if last is not None:
                self._jobs.put((last, (), Future()))
            self._jobs.put(None)
            self._closed = True


class AppleMusicSeeker:
    """Seeks Apple Music through its slider, off the event loop.

    `available()` answers at once from the last check and starts a new check
    in the background when that answer is old (RECHECK_S while found, longer
    after repeated misses); `seek()` runs on the worker thread and looks for
    the slider again if the cached one is gone. `automation` is a factory for
    the automation layer (tests pass a fake).
    """

    def __init__(self, automation: Callable[[], Any] = UIAutomation, recheck_s: float = RECHECK_S,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._make_automation = automation
        self._automation: Any = None
        self._slider: Any = None
        self._recheck_s = recheck_s
        self._clock = clock
        self._lock = threading.Lock()
        self._known: bool = False
        self._misses = 0  # lookups in a row that found nothing
        self._checked_at: float | None = None
        self._pending: Future[Any] | None = None
        self._latest = 0  # the newest seek request; older queued ones are skipped
        self._worker = _Worker("afterglow-uia")

    # Worker-thread side ---------------------------------------------------------
    def _slider_now(self, refresh: bool) -> Any:
        if self._automation is None:
            self._automation = self._make_automation()
        if self._slider is not None and not refresh:
            try:
                if not self._slider.read_only():
                    return self._slider
            except Exception as e:  # stale element: Apple Music closed, restarted or re-laid out
                log.debug("apple music slider went stale: %r", e)
        self._drop_slider()
        try:
            slider = self._automation.find_slider()
        except Exception as e:
            log.debug("apple music slider lookup failed: %r", e)
            slider = None
        if slider is not None:
            try:
                if slider.read_only():
                    slider.release()
                    slider = None
            except Exception as e:
                log.debug("apple music slider unreadable: %r", e)
                slider = None
        self._slider = slider
        return slider

    def _drop_slider(self) -> None:
        if self._slider is not None:
            try:
                self._slider.release()
            except Exception:
                pass
            self._slider = None

    def _check(self) -> bool:
        found = self._slider_now(refresh=False) is not None
        self._record(found)
        return found

    def _skip(self, request: int, queued_at: float) -> bool:
        """A newer seek is queued behind this one (it replaces this one), or
        this one waited too long (its caller gave up; the song may have changed)."""
        with self._lock:
            return request != self._latest or self._clock() - queued_at > SEEK_STALE_S

    def _seek(self, position_ms: int, request: int, queued_at: float) -> bool | None:
        for attempt in (0, 1):
            if self._skip(request, queued_at):
                return None
            slider = self._slider_now(refresh=attempt == 1)
            if slider is None:
                self._record(False)
                return False
            if self._skip(request, queued_at):
                return None
            try:
                # Whole seconds, half up: the slider's own unit (it reports whole
                # seconds, and a half-second value was seen not to take).
                seconds = float(max(0, int(position_ms / 1000 + 0.5)))
                maximum = slider.maximum()
                if maximum > 0:
                    seconds = min(seconds, maximum)
                slider.set_value(seconds)
                self._record(True)
                return True
            except Exception as e:
                log.debug("apple music slider seek failed (attempt %d): %r", attempt + 1, e)
        return False

    def _record(self, found: bool) -> None:
        with self._lock:
            self._misses = 0 if found else self._misses + 1
            # One miss (a track change, a window being rebuilt) keeps the last
            # answer; two in a row mean the slider is really gone.
            if found or self._misses >= 2:
                self._known = found
            self._checked_at = self._clock()

    def _recheck_after(self) -> float:
        # Found, or just lost: look again soon. Missing for a while: back off,
        # so Apple Music isn't asked for its whole UI tree every few seconds.
        if self._misses <= 1:
            return self._recheck_s
        return self._recheck_s * min(6, self._misses)

    # Any-thread side ------------------------------------------------------------
    def available(self) -> bool:
        """The last known answer (False before the first check); never blocks."""
        with self._lock:
            stale = self._checked_at is None or self._clock() - self._checked_at >= self._recheck_after()
            if stale and (self._pending is None or self._pending.done()):
                try:
                    self._pending = self._worker.submit(self._check)
                except RuntimeError:  # closed
                    pass
            return self._known

    async def seek(self, position_ms: int) -> bool:
        """Move Apple Music to `position_ms` (rounded to whole seconds); True
        if the slider took the value, or a newer seek came in before this one
        ran (only the newest is sent). False if the slider wasn't found or
        refused the value, the request went stale waiting, or after close()."""
        with self._lock:
            self._latest += 1
            request = self._latest
        try:
            fut = self._worker.submit(self._seek, int(position_ms), request, self._clock())
        except RuntimeError:
            return False
        result = await asyncio.wrap_future(fut)
        if result is None:  # skipped: superseded counts as handled, stale does not
            with self._lock:
                return request != self._latest
        return bool(result)

    def close(self) -> None:
        self._worker.close(last=self._drop_slider)


# -- Win32 / COM plumbing -------------------------------------------------------
class _GUID(ctypes.Structure):
    _fields_ = [("Data1", ctypes.c_uint32), ("Data2", ctypes.c_uint16), ("Data3", ctypes.c_uint16),
                ("Data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, text: str) -> "_GUID":
        h = text.strip("{}").replace("-", "")
        return cls(int(h[0:8], 16), int(h[8:12], 16), int(h[12:16], 16),
                   (ctypes.c_ubyte * 8)(*bytes.fromhex(h[16:32])))


class _VARIANT(ctypes.Structure):
    _fields_ = [("vt", ctypes.c_ushort), ("r1", ctypes.c_ushort), ("r2", ctypes.c_ushort),
                ("r3", ctypes.c_ushort), ("value", ctypes.c_void_p), ("extra", ctypes.c_void_p)]


_CLSID_CUIAutomation = _GUID.parse("{FF48DBA4-60EF-4201-AA87-54103EEF594E}")
_IID_IUIAutomation = _GUID.parse("{30CBE57D-D9D0-452A-AB13-7AC5AC4825EE}")
_IID_IUIAutomationRangeValuePattern = _GUID.parse("{59213F4F-7346-49E5-B120-80555987A148}")
_COINIT_MULTITHREADED = 0x0
_CLSCTX_INPROC_SERVER = 0x1
_RPC_E_CHANGED_MODE = -2147417850  # 0x80010106
_VT_BSTR = 8
_TreeScope_Descendants = 4
_UIA_AutomationIdPropertyId = 30011
_UIA_RangeValuePatternId = 10003

# Vtable slots (IUnknown is 0-2). IUIAutomation:
_UIA_ELEMENT_FROM_HANDLE = 6
_UIA_CREATE_PROPERTY_CONDITION = 23
# IUIAutomationElement (slot 3 is SetFocus, which this module never calls):
_EL_FIND_FIRST = 5
_EL_GET_CURRENT_PATTERN = 16
# IUIAutomationRangeValuePattern:
_RV_SET_VALUE = 3
_RV_GET_VALUE = 4
_RV_GET_READONLY = 5
_RV_GET_MAXIMUM = 6

if os.name == "nt":
    _ole32 = ctypes.WinDLL("ole32")
    _ole32.CoInitializeEx.restype = ctypes.c_long
    _ole32.CoCreateInstance.restype = ctypes.c_long
    _oleaut32 = ctypes.WinDLL("oleaut32")
    _oleaut32.SysAllocString.restype = ctypes.c_void_p
    _oleaut32.SysAllocString.argtypes = [ctypes.c_wchar_p]
    _oleaut32.SysFreeString.argtypes = [ctypes.c_void_p]
    _user32 = ctypes.WinDLL("user32")
    _kernel32 = ctypes.WinDLL("kernel32")
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                     ctypes.POINTER(wintypes.DWORD)]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    _user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    _user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _user32.EnumWindows.argtypes = [_WNDENUMPROC, wintypes.LPARAM]

_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_WINUI_WINDOW_CLASS = "WinUIDesktopWin32WindowClass"


def _hr(hr: int) -> None:
    if hr < 0:
        raise OSError(f"COM call failed: HRESULT 0x{hr & 0xFFFFFFFF:08X}")


def _vcall(ptr: Any, index: int, restype: Any, *argtypes: Any) -> Any:
    """The `index`th method of the COM object `ptr`, callable as f(ptr, *args)."""
    address = ptr.value if isinstance(ptr, ctypes.c_void_p) else ptr
    vtable = ctypes.cast(ctypes.c_void_p.from_address(address).value, ctypes.POINTER(ctypes.c_void_p))
    return ctypes.WINFUNCTYPE(ctypes.c_long if restype is ctypes.HRESULT else restype,
                              ctypes.c_void_p, *argtypes)(vtable[index])


def _release(ptr: Any) -> None:
    if ptr:
        _vcall(ptr, 2, ctypes.c_ulong)(ptr)


def _call_double(ptr: Any, index: int) -> float:
    out = ctypes.c_double()
    _hr(_vcall(ptr, index, ctypes.HRESULT, ctypes.POINTER(ctypes.c_double))(ptr, ctypes.byref(out)))
    return out.value


def _property_condition(uia: Any, property_id: int, text: str) -> ctypes.c_void_p:
    bstr = _oleaut32.SysAllocString(text)
    try:
        var = _VARIANT(vt=_VT_BSTR, value=bstr)
        cond = ctypes.c_void_p()
        _hr(_vcall(uia, _UIA_CREATE_PROPERTY_CONDITION, ctypes.HRESULT, ctypes.c_int, _VARIANT,
                   ctypes.POINTER(ctypes.c_void_p))(uia, property_id, var, ctypes.byref(cond)))
        return cond
    finally:
        _oleaut32.SysFreeString(bstr)


def _exe_name(pid: int) -> str:
    handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(len(buf))
        if not _kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return ""
        return os.path.basename(buf.value).lower()
    finally:
        _kernel32.CloseHandle(handle)


def apple_music_windows() -> list[int]:
    """Handles of Apple Music's top-level app windows (main window first by
    Windows' z-order; hidden and minimised ones included)."""
    found: list[int] = []
    names: dict[int, str] = {}

    def visit(hwnd: int, _lparam: int) -> bool:
        cls = ctypes.create_unicode_buffer(64)
        _user32.GetClassNameW(hwnd, cls, len(cls))
        if cls.value != _WINUI_WINDOW_CLASS:
            return True
        pid = wintypes.DWORD()
        _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value not in names:
            names[pid.value] = _exe_name(pid.value)
        if names[pid.value] == APPLE_MUSIC_EXE:
            found.append(hwnd)
        return True

    _user32.EnumWindows(_WNDENUMPROC(visit), 0)
    return found
