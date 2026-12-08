"""Run AppleScript (NSAppleScript through PyObjC) and turn its results into
plain Python values.

Why not `osascript`: a spawned `osascript` costs about 70 ms per call, too slow
for the engine's 4-20 reads a second. Why not a worker thread: NSAppleScript
on a background thread lost about 1 reply in 60 (measured; the call then waits
out its whole timeout), never on a main thread. So the scripts run on the main
thread of a small helper process (script_host.py), which `ScriptRunner` starts
once and talks to over a pipe. The backend's event loop never waits on Music.

`to_python` is pure (no PyObjC needed) so the tests can feed it fake
descriptors.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import sys
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

PACKAGE_ROOT = Path(__file__).resolve().parents[3]  # the folder holding afterglow/
# Each Apple event in a script has a 2 s timeout; a script has a handful.
REPLY_TIMEOUT_S = 12.0
MAX_REPLY_BYTES = 64 * 1024 * 1024  # base64 album art comes back on one line


def fourcc(code: str) -> int:
    """'list' -> 0x6C697374 (Apple event type codes are four characters)."""
    b = code.encode("mac_roman")
    assert len(b) == 4, code
    return int.from_bytes(b, "big")


T_LIST = fourcc("list")
T_TEXT = (fourcc("utxt"), fourcc("TEXT"), fourcc("utf8"))
T_TRUE, T_FALSE, T_BOOL = fourcc("true"), fourcc("fals"), fourcc("bool")
T_INTS = (fourcc("long"), fourcc("shor"), fourcc("comp"), fourcc("magn"))
T_FLOATS = (fourcc("doub"), fourcc("sing"), fourcc("ldbl"))
T_TYPE, MISSING_VALUE, T_NULL = fourcc("type"), fourcc("msng"), fourcc("null")

# AppleScript error numbers the reader treats specially.
ERR_NOT_PERMITTED = -1743  # the user declined (or hasn't answered) the Automation prompt
ERR_NOT_RUNNING = (-600, -609)  # the app quit, or quit mid-call
ERR_TIMEOUT = -1712
# Not an AppleScript error number (0 is none): the helper process died, or
# answered something unreadable, so the script never ran to its end. A helper
# that exits is a restart (usually quick), not Music using up an Apple event's
# timeout, so the two are told apart (AG19).
ERR_HOST_FAILED = 0


class ScriptError(Exception):
    def __init__(self, number: int, message: str, host_failed: bool = False) -> None:
        super().__init__(f"AppleScript error {number}: {message}")
        self.number = number
        # The helper process failed, rather than Music answering with an error.
        self.host_failed = host_failed


def to_python(desc: Any) -> Any:
    """An NSAppleEventDescriptor as list / str / bool / int / float / None / bytes."""
    if desc is None:
        return None
    t = desc.descriptorType()
    if t == T_LIST:
        return [to_python(desc.descriptorAtIndex_(i)) for i in range(1, desc.numberOfItems() + 1)]
    if t in T_TEXT:
        return desc.stringValue()
    if t in (T_TRUE, T_FALSE, T_BOOL):
        return bool(desc.booleanValue())
    if t in T_INTS:
        return int(desc.int32Value())
    if t in T_FLOATS:
        return float(desc.doubleValue())
    if t == T_NULL or (t == T_TYPE and desc.typeCodeValue() == MISSING_VALUE):
        return None
    data = desc.data()
    return bytes(data) if data is not None else None


def run_script(source: str, compiled: dict[str, Any] | None = None) -> Any:
    """Compile (or reuse from `compiled`) and run `source` on this thread; its
    result as Python values. Raises ScriptError. Call it from a main thread
    (script_host.py does)."""
    import objc
    from Foundation import NSAppleScript

    with objc.autorelease_pool():
        script = compiled.get(source) if compiled is not None else None
        if script is None:
            script = NSAppleScript.alloc().initWithSource_(source)
            ok, err = script.compileAndReturnError_(None)
            if not ok:
                err = err or {}
                raise ScriptError(int(err.get("NSAppleScriptErrorNumber", 0)),
                                  str(err.get("NSAppleScriptErrorMessage", "compile failed")))
            if compiled is not None:
                compiled[source] = script
        result, err = script.executeAndReturnError_(None)
        if result is None:
            err = err or {}
            raise ScriptError(int(err.get("NSAppleScriptErrorNumber", 0)),
                              str(err.get("NSAppleScriptErrorMessage", "")))
        return to_python(result)


def host_command() -> list[str]:
    """How to start script_host.py from this interpreter (or frozen build)."""
    from .script_host import FLAG

    if getattr(sys, "frozen", False):
        return [sys.executable, FLAG]
    return [sys.executable, "-m", "afterglow.platform.macos.script_host"]


class ScriptRunner:
    """Runs scripts one at a time in the helper process (started on first use,
    restarted if it dies or stops answering)."""

    def __init__(self, command: list[str] | None = None, reply_timeout_s: float = REPLY_TIMEOUT_S) -> None:
        self._command = command
        self._reply_timeout_s = reply_timeout_s
        self._proc: asyncio.subprocess.Process | None = None
        self._lock: asyncio.Lock | None = None
        self._next_id = 0

    async def _start(self) -> asyncio.subprocess.Process:
        if self._proc is None or self._proc.returncode is not None:
            self._proc = await asyncio.create_subprocess_exec(
                *(self._command or host_command()), cwd=str(PACKAGE_ROOT),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                limit=MAX_REPLY_BYTES)
        return self._proc

    async def close(self) -> None:
        proc, self._proc = self._proc, None
        if proc is not None and proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()

    async def run(self, source: str, cache: bool = True, timed: bool = False) -> Any:
        """Run `source`; its result as Python values (with `timed`: (value,
        wall ms just before it ran, run time in ms)). Raises ScriptError."""
        from .script_host import decode

        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            self._next_id += 1
            rid = self._next_id
            try:
                proc = await self._start()
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write((json.dumps({"id": rid, "source": source, "cache": cache}) + "\n").encode())
                await proc.stdin.drain()
                while True:
                    line = await asyncio.wait_for(proc.stdout.readline(), self._reply_timeout_s)
                    if not line:
                        raise ConnectionError("script host exited")
                    reply = json.loads(line)
                    if reply.get("id") == rid:
                        break
            except asyncio.TimeoutError as e:
                log.warning("AppleScript helper didn't answer (%r); restarting it", e)
                await self.close()
                raise ScriptError(ERR_TIMEOUT, f"script host: {e!r}") from None
            except (ConnectionError, OSError, ValueError) as e:
                # The helper couldn't be started (its interpreter is gone), died,
                # or wrote something unreadable: not Music being busy, so the
                # reader can say which of the two it was (AG19).
                log.warning("AppleScript helper failed (%r); restarting it", e)
                await self.close()
                raise ScriptError(ERR_HOST_FAILED, f"script host: {e!r}", host_failed=True) from None
        if not reply.get("ok"):
            raise ScriptError(int(reply.get("number", 0)), str(reply.get("message", "")))
        value = decode(reply.get("value"))
        return (value, float(reply.get("t0", 0)), float(reply.get("ms", 0))) if timed else value
