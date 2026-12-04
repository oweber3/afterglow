"""Show what the current media session says it supports, live.

    .venv\\Scripts\\python -m tools.probe_controls [--seconds N] [--json] [--try-seek]
        [--uia] [--try-uia-seek]

Lists every media session Windows knows about (and which one Afterglow would
pick), then prints the picked session's control flags (every `is_*_enabled`),
playback status, rate, shuffle, repeat and timeline properties each time any of
them changes. It listens to the session's change events and also polls once a
second in case a player doesn't raise them.

Read only by default: it never controls the player. `--try-seek` is the one
exception, and only for Apple Music while it is paused (checked immediately
before each call): it asks for a seek about 5 s away, reads the position back,
then seeks back to the exact original position and reads it back again. It
never plays, pauses or skips, and does nothing if Apple Music is playing,
closed, or in any other state.

`--uia` (read only) looks for Apple Music's progress slider through UI
Automation, the path Afterglow seeks Apple Music with (SMTC seeks are ignored),
and prints which slider was found, its value and range (seconds), whether each
Apple Music window is minimised, and how long the lookup took.
`--try-uia-seek` is the same away-and-back test as `--try-seek` but through
that slider, with the same rules: Apple Music only, only while paused.

Output includes the song title (in the terminal only; nothing is written to disk).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from datetime import timedelta
from typing import Any

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
)

from afterglow.smtc import APPLE_MUSIC_MARKER, TICKS_PER_MS, pick_session

try:  # the UI Automation seek helper (Windows only, plain ctypes)
    from afterglow.platform.windows import scrubber
except Exception:  # pragma: no cover
    scrubber = None  # type: ignore[assignment]

STATUS_NAMES = {int(v): v.name for v in Status}
SEEK_STEP_MS = 5_000
SETTLE_S = 2.0


def _ms(td: Any) -> int | None:
    if td is None:
        return None
    try:
        return int(td / timedelta(milliseconds=1))
    except Exception:
        return None


def _ticks(td: timedelta) -> int:
    """A timedelta as WinRT 100 ns ticks (exact to the microsecond)."""
    return (td // timedelta(microseconds=1)) * 10


def _time(dt: Any) -> str | None:
    try:
        return dt.astimezone().strftime("%H:%M:%S.%f")[:-3]
    except Exception:
        return None


def _safe(read: Any) -> Any:
    try:
        return read()
    except Exception as e:
        return f"<unreadable: {e!r}>"


def _is_apple(session: Any) -> bool:
    return APPLE_MUSIC_MARKER in (session.source_app_user_model_id or "").lower()


def _status(session: Any) -> str:
    info = session.get_playback_info()
    if info is None:
        return "NO_INFO"
    return STATUS_NAMES.get(int(info.playback_status), str(info.playback_status))


def describe(session: Any, props: Any = None) -> dict[str, Any]:
    """Everything the probe reports about a session, as plain values."""
    info = session.get_playback_info()
    tl = session.get_timeline_properties()
    out: dict[str, Any] = {"app": session.source_app_user_model_id}
    if props is not None:
        out["title"] = props.title
        out["artist"] = props.artist
    if info is None:
        out["playback_info"] = None
    else:
        out["status"] = STATUS_NAMES.get(int(info.playback_status), str(info.playback_status))
        out["rate"] = _safe(lambda: info.playback_rate)
        out["shuffle"] = _safe(lambda: info.is_shuffle_active)
        repeat = _safe(lambda: info.auto_repeat_mode)
        try:
            repeat = None if repeat is None else int(repeat)
        except (TypeError, ValueError):
            pass
        out["repeat"] = repeat
        c = info.controls
        out["controls"] = None if c is None else {
            name: _safe(lambda n=name: bool(getattr(c, n)))
            for name in sorted(dir(c)) if name.startswith("is_") and name.endswith("_enabled")
        }
    out["timeline"] = None if tl is None else {
        "start_ms": _ms(getattr(tl, "start_time", None)),
        "end_ms": _ms(getattr(tl, "end_time", None)),
        "min_seek_ms": _ms(getattr(tl, "min_seek_time", None)),
        "max_seek_ms": _ms(getattr(tl, "max_seek_time", None)),
        "position_ms": _ms(getattr(tl, "position", None)),
        "last_updated": _time(getattr(tl, "last_updated_time", None)),
    }
    return out


def _line(data: dict[str, Any], as_json: bool, tag: str) -> None:
    stamp = time.strftime("%H:%M:%S")
    if as_json:
        print(json.dumps({"t": time.time(), "k": tag, **data}, default=str), flush=True)
    else:
        print(f"[{stamp}] {tag}: " + json.dumps(data, default=str), flush=True)


async def list_sessions(mgr: Any, as_json: bool) -> Any:
    picked = pick_session(mgr)
    current = mgr.get_current_session()
    sessions = list(mgr.get_sessions())
    if not sessions:
        _line({"sessions": []}, as_json, "sessions")
    for s in sessions:
        _line({"app": s.source_app_user_model_id,
               "picked": picked is not None and s.source_app_user_model_id == picked.source_app_user_model_id,
               "windows_current": current is not None
               and s.source_app_user_model_id == current.source_app_user_model_id,
               "status": _status(s)}, as_json, "session")
    return picked


async def try_seek(session: Any, as_json: bool) -> None:
    """The one control this tool may send. See the module docstring."""

    def guard(step: str) -> bool:
        ok = _is_apple(session) and _status(session) == "PAUSED"
        if not ok:
            _line({"step": step, "skipped": True,
                   "why": f"app={session.source_app_user_model_id!r} status={_status(session)}"},
                  as_json, "try_seek")
        return ok

    if not guard("check"):
        return
    tl = session.get_timeline_properties()
    original = tl.position
    orig_ms = _ms(original) or 0
    end_ms = _ms(getattr(tl, "max_seek_time", None)) or _ms(tl.end_time) or 0
    target_ms = orig_ms + SEEK_STEP_MS
    if end_ms and target_ms > end_ms - 1_000:
        target_ms = max(0, orig_ms - SEEK_STEP_MS)
    _line({"step": "before", "position_ms": orig_ms, "target_ms": target_ms,
           "seek_flag": (describe(session).get("controls") or {}).get("is_playback_position_enabled")},
          as_json, "try_seek")

    if not guard("seek_away"):
        return
    t0 = time.perf_counter()
    ok = await session.try_change_playback_position_async(target_ms * TICKS_PER_MS)
    took = round((time.perf_counter() - t0) * 1000)
    await asyncio.sleep(SETTLE_S)
    after = describe(session)
    _line({"step": "seek_away", "returned": bool(ok), "call_ms": took,
           "position_ms": after["timeline"]["position_ms"], "status": after.get("status"),
           "moved": after["timeline"]["position_ms"] != orig_ms}, as_json, "try_seek")

    if not guard("seek_back"):
        return
    t0 = time.perf_counter()
    ok = await session.try_change_playback_position_async(_ticks(original))
    took = round((time.perf_counter() - t0) * 1000)
    await asyncio.sleep(SETTLE_S)
    back = describe(session)
    _line({"step": "seek_back", "returned": bool(ok), "call_ms": took,
           "position_ms": back["timeline"]["position_ms"], "status": back.get("status"),
           "at_original": back["timeline"]["position_ms"] == orig_ms}, as_json, "try_seek")


def _new_automation() -> Any:
    return scrubber.UIAutomation() if scrubber is not None else None


def _window_states() -> list[dict[str, Any]]:
    import ctypes

    user32 = ctypes.windll.user32
    out = []
    for hwnd in scrubber.apple_music_windows():
        buf = ctypes.create_unicode_buffer(128)
        user32.GetWindowTextW(hwnd, buf, len(buf))
        out.append({"window": buf.value, "visible": bool(user32.IsWindowVisible(hwnd)),
                    "minimised": bool(user32.IsIconic(hwnd))})
    return out


def probe_uia(as_json: bool, automation: Any = None, windows: Any = None) -> Any:
    """Read only: find Apple Music's slider and print what it says. Returns it (or None)."""
    automation = automation if automation is not None else _new_automation()
    if automation is None:
        _line({"found": False, "why": "UI Automation helper unavailable"}, as_json, "uia")
        return None
    t0 = time.perf_counter()
    try:
        slider = automation.find_slider()
    except Exception as e:
        _line({"found": False, "why": repr(e)}, as_json, "uia")
        return None
    took = round((time.perf_counter() - t0) * 1000)
    data: dict[str, Any] = {"found": slider is not None, "find_ms": took,
                            "windows": windows() if windows is not None else _window_states()}
    if slider is not None:
        data.update(slider=slider.automation_id, value_s=_safe(slider.value),
                    max_s=_safe(slider.maximum), read_only=_safe(slider.read_only))
    _line(data, as_json, "uia")
    return slider


async def try_uia_seek(session: Any, as_json: bool, automation: Any = None) -> None:
    """--try-seek through Apple Music's slider. Same guard: Apple Music, paused."""

    def guard(step: str) -> bool:
        ok = _is_apple(session) and _status(session) == "PAUSED"
        if not ok:
            _line({"step": step, "skipped": True,
                   "why": f"app={session.source_app_user_model_id!r} status={_status(session)}"},
                  as_json, "try_uia_seek")
        return ok

    if not guard("check"):
        return
    slider = probe_uia(as_json, automation, windows=None if automation is None else (lambda: []))
    if slider is None:
        _line({"step": "check", "skipped": True, "why": "slider not found"}, as_json, "try_uia_seek")
        return
    original_s = float(slider.value())
    end_s = float(slider.maximum())
    target_s = original_s + SEEK_STEP_MS / 1000
    if target_s > end_s - 1:
        target_s = max(0.0, original_s - SEEK_STEP_MS / 1000)
    before = describe(session)["timeline"]["position_ms"]
    _line({"step": "before", "slider_s": original_s, "position_ms": before, "target_s": target_s},
          as_json, "try_uia_seek")

    for step, value in (("seek_away", target_s), ("seek_back", original_s)):
        if not guard(step):
            return
        t0 = time.perf_counter()
        slider.set_value(value)
        took = round((time.perf_counter() - t0) * 1000)
        await asyncio.sleep(SETTLE_S)
        after = describe(session)
        _line({"step": step, "set_s": value, "call_ms": took, "slider_s": _safe(slider.value),
               "position_ms": after["timeline"]["position_ms"], "status": after.get("status")},
              as_json, "try_uia_seek")


async def watch(mgr: Any, session: Any, seconds: float | None, as_json: bool) -> None:
    loop = asyncio.get_running_loop()
    changed = asyncio.Event()
    reasons: set[str] = set()

    def on(reason: str):
        def handler(*_args: Any) -> None:
            def mark() -> None:
                reasons.add(reason)
                changed.set()
            loop.call_soon_threadsafe(mark)
        return handler

    tokens = [
        (session.remove_playback_info_changed, session.add_playback_info_changed(on("playback_info"))),
        (session.remove_timeline_properties_changed,
         session.add_timeline_properties_changed(on("timeline"))),
        (session.remove_media_properties_changed, session.add_media_properties_changed(on("media"))),
    ]
    last: str | None = None
    deadline = None if seconds is None else time.monotonic() + seconds
    try:
        while deadline is None or time.monotonic() < deadline:
            props = await session.try_get_media_properties_async()
            data = describe(session, props)
            key = json.dumps(data, default=str)
            why = ",".join(sorted(reasons)) or "poll"
            reasons.clear()
            if key != last:
                _line({"why": why, **data}, as_json, "state")
                last = key
            changed.clear()
            timeout = 1.0
            if deadline is not None:
                timeout = max(0.0, min(timeout, deadline - time.monotonic()))
            try:
                await asyncio.wait_for(changed.wait(), timeout)
            except asyncio.TimeoutError:
                pass
    finally:
        for remove, token in tokens:
            try:
                remove(token)
            except Exception:
                pass


async def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seconds", type=float, default=None, help="stop after this many seconds")
    ap.add_argument("--json", action="store_true", help="one JSON object per line")
    ap.add_argument("--try-seek", action="store_true",
                    help="Apple Music only, only while paused: seek ~5 s away and back once")
    ap.add_argument("--uia", action="store_true",
                    help="read only: look for Apple Music's progress slider (UI Automation)")
    ap.add_argument("--try-uia-seek", action="store_true",
                    help="like --try-seek, through Apple Music's own slider (paused only)")
    args = ap.parse_args(argv)

    mgr = await SessionManager.request_async()
    deadline = None if args.seconds is None else time.monotonic() + args.seconds
    session = await list_sessions(mgr, args.json)
    if session is None:
        _line({"picked": None, "note": "no media session; waiting for one"}, args.json, "result")
        while session is None and (deadline is None or time.monotonic() < deadline):
            await asyncio.sleep(1.0)
            if pick_session(mgr) is not None:
                session = await list_sessions(mgr, args.json)
        if session is None:
            _line({"picked": None, "note": "no media session appeared"}, args.json, "result")
            return 0
    if args.uia and not args.try_uia_seek:
        probe_uia(args.json)
    if args.try_seek:
        await try_seek(session, args.json)
    if args.try_uia_seek:
        await try_uia_seek(session, args.json)
    left = None if deadline is None else max(0.0, deadline - time.monotonic())
    await watch(mgr, session, left, args.json)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(0)
