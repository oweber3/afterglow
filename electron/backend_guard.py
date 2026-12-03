"""Run the Afterglow backend (or the mock) as a child of the Electron app.

    python backend_guard.py backend [--port N]
    python backend_guard.py mock [--port N]

The backend runs in this same process. A thread reads stdin, which is a pipe
from Electron: when it closes (Electron quit normally, or crashed and Windows
closed its handles) the backend is asked to stop like Ctrl+C, and the process
exits at the latest 3 seconds later. Windows does not stop child processes when
their parent dies, so without this a crashed app would leave the backend
holding the port.
"""

from __future__ import annotations

import _thread
import os
import runpy
import signal
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GRACE_S = 3.0


def _watch_parent() -> None:
    try:
        while sys.stdin.buffer.read(4096):
            pass
    except (OSError, ValueError):
        pass
    timer = threading.Timer(GRACE_S, os._exit, args=(0,))
    timer.daemon = True
    timer.start()
    try:
        _thread.interrupt_main(signal.SIGINT)
    except Exception:
        os._exit(0)


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in ("backend", "mock"):
        sys.exit("usage: backend_guard.py backend|mock [args...]")
    mode, rest = sys.argv[1], sys.argv[2:]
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
