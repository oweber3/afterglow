"""Process-level helpers that differ by platform: Windows.

(Moved here from afterglow/server.py, logic unchanged; server.stdin_read_pending
delegates to this.)
"""

from __future__ import annotations

import os
import threading

STDIN_PROBE_S = 0.5


def stdin_read_pending(timeout_s: float = STDIN_PROBE_S) -> bool:
    """Windows: True if a thread of this process is blocked reading a stdin pipe.

    electron/backend_guard.py does that to notice when the app goes away.
    While such a read is pending, Windows makes other calls on the pipe wait,
    and loading numpy's OpenBLAS DLL is one of them: it then hangs while
    holding the loader lock, and from then on no new thread can start, which
    freezes the server. PeekNamedPipe waits the same way, so it is the probe
    (on a throwaway daemon thread). Not a pipe, or no pending read: False.
    """
    if os.name != "nt":
        return False
    try:
        import ctypes
        import msvcrt
        from ctypes import wintypes

        handle = msvcrt.get_osfhandle(0)
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        peek = k32.PeekNamedPipe
        peek.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, wintypes.LPVOID,
                         ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
    except (OSError, ValueError, AttributeError, ImportError):
        return False
    done = threading.Event()

    def probe() -> None:
        try:
            avail = wintypes.DWORD()
            peek(handle, None, 0, None, ctypes.byref(avail), None)
        finally:
            done.set()

    threading.Thread(target=probe, name="afterglow-stdin-probe", daemon=True).start()
    return not done.wait(timeout_s)
