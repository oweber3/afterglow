"""Run the Afterglow backend (or the mock) as a child of the Electron app.

    python backend_guard.py backend [--port N]
    python backend_guard.py mock [--port N]
    afterglow-backend.exe backend [--port N] [--config PATH]   (installed app)
    afterglow-backend --macos-script-host                       (installed Mac app's
                                                                 AppleScript helper)

In the installed app this file is frozen (with the backend and web/) into
afterglow-backend.exe by packaging/build.ps1; there it does the same job.

The backend runs in this same process. A thread watches stdin, which is a pipe
from Electron: when it closes (Electron quit normally, or crashed and Windows
closed its handles) the backend is asked to stop like Ctrl+C, and the process
exits at the latest 8 seconds later (time for Hue lights to be put back:
about 0.1-0.4 s per light). Windows does not stop child processes when
their parent dies, so without this a crashed app would leave the backend
holding the port.

On Windows the pipe is polled with PeekNamedPipe instead of read. A blocking
read keeps a synchronous ReadFile pending on the pipe, and Windows then makes
other calls on it wait: loading numpy's OpenBLAS DLL (the backend's audio)
hangs while holding the loader lock, which freezes the whole backend.
"""

from __future__ import annotations

import _thread
import os
import runpy
import signal
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GRACE_S = 8.0  # lights restore on shutdown; lib/backend.js waits longer than this
POLL_S = 0.25


def wait_for_parent_exit(fd: int = 0, poll_s: float = POLL_S) -> None:
    """Return once the pipe on `fd` (stdin) is closed by the other end.

    Anything written to it is read and ignored. Returns at once if `fd` is
    not usable.
    """
    if os.name == "nt" and _is_pipe_windows(fd):
        _poll_pipe_windows(fd, poll_s)
        return
    try:  # elsewhere, or a console / file on Windows: a plain blocking read
        while os.read(fd, 4096):
            pass
    except (OSError, ValueError):
        pass


def _is_pipe_windows(fd: int) -> bool:
    import ctypes
    import msvcrt
    from ctypes import wintypes

    try:
        handle = msvcrt.get_osfhandle(fd)
    except (OSError, ValueError):
        return False
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.GetFileType.argtypes = [wintypes.HANDLE]
    k32.GetFileType.restype = wintypes.DWORD
    return k32.GetFileType(handle) == 3  # FILE_TYPE_PIPE


def _poll_pipe_windows(fd: int, poll_s: float) -> None:
    import ctypes
    import msvcrt
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    peek = k32.PeekNamedPipe
    peek.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, wintypes.LPVOID,
                     ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
    peek.restype = wintypes.BOOL
    try:
        handle = msvcrt.get_osfhandle(fd)
    except (OSError, ValueError):
        return
    avail = wintypes.DWORD()
    # Fails with ERROR_BROKEN_PIPE once the writer is gone.
    while peek(handle, None, 0, None, ctypes.byref(avail), None):
        if avail.value:
            try:
                os.read(fd, avail.value)  # data is waiting, so this can't block
            except OSError:
                return
        else:
            time.sleep(poll_s)


def _watch_parent() -> None:
    wait_for_parent_exit()
    timer = threading.Timer(GRACE_S, os._exit, args=(0,))
    timer.daemon = True
    timer.start()
    try:
        _thread.interrupt_main(signal.SIGINT)
    except Exception:
        os._exit(0)


def is_frozen() -> bool:
    """True in the installed app, where this file is the entry point of the
    bundled backend (packaging/afterglow-backend.spec)."""
    return bool(getattr(sys, "frozen", False))


def main() -> None:
    if is_frozen() and len(sys.argv) > 1 and sys.argv[1] == "--macos-script-host":
        # The Mac backend starts its AppleScript helper as `<this executable>
        # --macos-script-host` (afterglow/platform/macos/applescript.py
        # host_command). It exits by itself when its stdin closes.
        from afterglow.__main__ import run

        run()
        return
    if len(sys.argv) < 2 or sys.argv[1] not in ("backend", "mock"):
        sys.exit("usage: backend_guard.py backend|mock [args...]")
    mode, rest = sys.argv[1], sys.argv[2:]
    if is_frozen():
        # The installed app: the backend is bundled with this exe (it serves
        # the bundled web/ folder and, without --config, uses the per-user
        # config.json). The mock feed is a development tool and not included.
        if mode == "mock":
            sys.exit("The mock feed is not part of the installed app.")
        threading.Thread(target=_watch_parent, name="parent-watch", daemon=True).start()
        from afterglow.__main__ import run

        sys.argv = ["afterglow", *rest]
        run()
        return
    threading.Thread(target=_watch_parent, name="parent-watch", daemon=True).start()
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    if mode == "backend":
        sys.argv = ["afterglow", *rest]
        runpy.run_module("afterglow", run_name="__main__", alter_sys=True)
    else:
        feed = ROOT / "mock" / "feed.py"
        sys.argv = [str(feed), *rest]
        runpy.run_path(str(feed), run_name="__main__")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
