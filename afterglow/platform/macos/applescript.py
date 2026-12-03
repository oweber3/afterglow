"""Run AppleScript in-process (NSAppleScript through PyObjC) and turn its
results into plain Python values.

Why in-process: a spawned `osascript` costs about 70 ms per call, too slow for
the engine's 4-20 reads a second. NSAppleScript is not safe to use from
several threads at once, so every script runs on one dedicated worker thread,
one at a time (`ScriptRunner`). The event loop never waits on Apple events.

`to_python` is pure (no PyObjC needed) so the tests can feed it fake
descriptors.
"""

from __future__ import annotations

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any

log = logging.getLogger(__name__)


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


class ScriptError(Exception):
    def __init__(self, number: int, message: str) -> None:
        super().__init__(f"AppleScript error {number}: {message}")
        self.number = number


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


class ScriptRunner:
    """Compiles each script once and runs scripts one at a time on one thread."""

    def __init__(self) -> None:
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="applescript")
        self._compiled: dict[str, Any] = {}

    def _run_sync(self, source: str, cache: bool) -> Any:
        import objc
        from Foundation import NSAppleScript

        with objc.autorelease_pool():
            script = self._compiled.get(source)
            if script is None:
                script = NSAppleScript.alloc().initWithSource_(source)
                ok, err = script.compileAndReturnError_(None)
                if not ok:
                    raise ScriptError(int((err or {}).get("NSAppleScriptErrorNumber", 0)),
                                      str((err or {}).get("NSAppleScriptErrorMessage", "compile failed")))
                if cache:
                    self._compiled[source] = script
            result, err = script.executeAndReturnError_(None)
            if result is None:
                err = err or {}
                raise ScriptError(int(err.get("NSAppleScriptErrorNumber", 0)),
                                  str(err.get("NSAppleScriptErrorMessage", "")))
            return to_python(result)

    async def run(self, source: str, cache: bool = True) -> Any:
        """Run `source`; its result as Python values. Raises ScriptError."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._pool, self._run_sync, source, cache)
