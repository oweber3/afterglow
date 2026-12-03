"""A helper process that runs AppleScript on its own main thread.

Why a separate process: measured on a Mac (Dec 2026), NSAppleScript run from a
background thread lost about 1 reply in 60 (the call then waits out its whole
timeout), while the same calls on a main thread lost none in 334. The backend's
main thread is its asyncio loop, which must not wait on Music. So the backend
starts this process once (applescript.ScriptRunner) and sends it one request
per line on stdin; answers come back one per line on stdout.

Request:  {"id": 1, "source": "...", "cache": true}
Answer:   {"id": 1, "ok": true, "value": ..., "t0": <wall ms before the run>, "ms": <run time>}
          {"id": 1, "ok": false, "number": -1743, "message": "..."}
Bytes in a value (album art) travel as {"$bytes": "<base64>"}.

It exits when stdin closes, so it never outlives the backend.

Run it as `python -m afterglow.platform.macos.script_host`, or, in a frozen
(PyInstaller) build, as `<backend executable> --macos-script-host`
(afterglow/__main__.py).
"""

from __future__ import annotations

import base64
import json
import sys
import time
from typing import Any

FLAG = "--macos-script-host"


def encode(value: Any) -> Any:
    if isinstance(value, (bytes, bytearray)):
        return {"$bytes": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, list):
        return [encode(v) for v in value]
    return value


def decode(value: Any) -> Any:
    if isinstance(value, dict) and set(value) == {"$bytes"}:
        return base64.b64decode(value["$bytes"])
    if isinstance(value, list):
        return [decode(v) for v in value]
    return value


def serve(stdin: Any = None, stdout: Any = None) -> None:
    from .applescript import ScriptError, run_script

    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    compiled: dict[str, Any] = {}
    for line in stdin:
        if not line.strip():
            continue
        try:
            req = json.loads(line)
            rid = req.get("id")
        except ValueError:
            continue
        t0 = time.time() * 1000
        start = time.perf_counter()
        try:
            value = run_script(req["source"], compiled if req.get("cache", True) else None)
            out = {"id": rid, "ok": True, "value": encode(value), "t0": t0,
                   "ms": (time.perf_counter() - start) * 1000}
        except ScriptError as e:
            out = {"id": rid, "ok": False, "number": e.number, "message": str(e)}
        except Exception as e:  # never die over one request
            out = {"id": rid, "ok": False, "number": 0, "message": repr(e)}
        try:
            stdout.write(json.dumps(out) + "\n")
            stdout.flush()
        except (BrokenPipeError, ValueError):  # the backend went away: so do we
            return


def main() -> None:
    import contextlib
    import os

    with contextlib.suppress(KeyboardInterrupt):
        serve()
    # Don't let interpreter shutdown complain about flushing a closed pipe.
    with contextlib.suppress(OSError):
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())


if __name__ == "__main__":
    main()
