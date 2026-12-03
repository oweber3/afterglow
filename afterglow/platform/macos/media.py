"""Read and control Apple Music (the Music app) on macOS through AppleScript.

docs/mac-port.md section 2.1, option A. Only the Music app is followed (the
Windows reader's "any player" fallback has no public macOS equivalent).

- Whether Music is running is asked of NSRunningApplication (no Apple event,
  no permission), so a closed Music is never launched or prompted.
- Everything else is Apple events to Music, in-process (applescript.py). The
  first one makes macOS ask once whether the app running the backend (Terminal,
  Electron, the packaged Afterglow) may control Music. If the user says no,
  reads report nothing playing and `permission_denied` is True.
- `player position` is an exact (millisecond) position with no timestamp. The
  read script asks for it first, and the reader stamps it with the middle of
  the time the position request could have been answered in. The clock takes
  exact players at face value (+-50 ms), and this source id does not contain
  "applemusic", so it is not read as Apple Music for Windows' one-report-stale
  timer (afterglow/clock.py STALE_PLAYERS).
"""

from __future__ import annotations

import logging
import time
from typing import Any, Awaitable, Callable

from ...protocol import CONTROL_ACTIONS
from ..base import MediaSnapshot
from .applescript import ERR_NOT_PERMITTED, ERR_NOT_RUNNING, ScriptError, ScriptRunner

log = logging.getLogger(__name__)

BUNDLE_ID = "com.apple.Music"
SOURCE_APP = BUNDLE_ID  # MediaSnapshot.source_app / status.source_app on a Mac
MAX_ART_BYTES = 20 * 1024 * 1024
TIMEOUT_S = 2  # per Apple event; AppleScript's own default is 2 minutes

REPEAT_NAMES = {"off": "none", "one": "track", "all": "list"}

_TELL = f'tell application id "{BUNDLE_ID}"'

# One call: position first (it is the timing-critical value), then the rest.
# Returns {} when nothing is loaded.
READ_SCRIPT = f"""
{_TELL}
  with timeout of {TIMEOUT_S} seconds
    set pState to player state as text
    if pState is "stopped" then return {{}}
    set pPos to player position
    set trk to current track
    set dur to missing value
    try
      set dur to duration of trk
    end try
    set shuf to missing value
    set rep to missing value
    try
      set shuf to shuffle enabled
      set rep to song repeat as text
    end try
    return {{pState, pPos, name of trk, artist of trk, album of trk, dur, shuf, rep, persistent ID of trk}}
  end timeout
end tell
"""

# Album art of the current track, if it is still the track `pid`.
ART_SCRIPT = f"""
{_TELL}
  with timeout of {TIMEOUT_S} seconds
    set trk to current track
    if persistent ID of trk is not "%s" then return missing value
    if (count of artworks of trk) is 0 then return missing value
    return raw data of artwork 1 of trk
  end timeout
end tell
"""

CONTROL_SCRIPTS = {
    "play_pause": "playpause",
    "next": "next track",
    # What Music's own back button and the keyboard's back key do: to the
    # start of the song, or to the previous song when already near the start.
    "previous": "back track",
    "shuffle": "set shuffle enabled to not shuffle enabled",
    "repeat": ('set rep to song repeat as text\n'
               'if rep is "off" then\nset song repeat to all\n'
               'else if rep is "all" then\nset song repeat to one\n'
               'else\nset song repeat to off\nend if'),
}


def _wrap(body: str) -> str:
    return f"{_TELL}\nwith timeout of {TIMEOUT_S} seconds\n{body}\nend timeout\nend tell\nreturn true"


def seek_script(position_ms: int) -> str:
    # AppleScript source always uses "." decimals, whatever the user's locale.
    return _wrap(f"set player position to {max(0, int(position_ms)) / 1000:.3f}")


def music_running() -> bool:
    from AppKit import NSRunningApplication

    return len(NSRunningApplication.runningApplicationsWithBundleIdentifier_(BUNDLE_ID)) > 0


def apple_music_installed() -> bool | None:
    """Is the Music app present? (It ships with macOS, but can be missing.)"""
    try:
        from AppKit import NSWorkspace

        return NSWorkspace.sharedWorkspace().URLForApplicationWithBundleIdentifier_(BUNDLE_ID) is not None
    except Exception as e:  # pragma: no cover - PyObjC missing or broken
        log.debug("Music app lookup failed: %r", e)
        return None


def snapshot_from(values: list[Any], stamp_ms: int) -> MediaSnapshot | None:
    """The read script's result as a MediaSnapshot (None: nothing loaded)."""
    if not values or len(values) < 9:
        return None
    state, pos, title, artist, album, duration, shuffle, repeat, pid = values[:9]
    if not (title or "").strip():
        return None
    duration_ms = int(round(duration * 1000)) if isinstance(duration, (int, float)) and duration > 0 else None
    controls = {a: True for a in CONTROL_ACTIONS}
    controls["seek"] = duration_ms is not None  # a radio stream can't seek
    if shuffle is None:
        controls["shuffle"] = controls["repeat"] = False
    return MediaSnapshot(
        source_app=SOURCE_APP,
        title=title or "",
        artist=artist or "",
        album=album or "",
        duration_ms=duration_ms,
        position_ms=max(0, int(round((pos or 0) * 1000))),
        updated_at_ms=stamp_ms,
        playing=state in ("playing", "fast forwarding", "rewinding"),
        thumbnail=pid or None,
        controls=controls,
        shuffle=None if shuffle is None else bool(shuffle),
        repeat=REPEAT_NAMES.get(repeat) if repeat is not None else None,
    )


def _now_ms() -> float:
    return time.time() * 1000


class MediaReader:
    """The macOS MediaReader (afterglow/platform/base.py's protocol)."""

    def __init__(self, run: Callable[..., Awaitable[Any]] | None = None,
                 is_running: Callable[[], bool] = music_running,
                 clock: Callable[[], float] = _now_ms) -> None:
        self._runner = None if run is not None else ScriptRunner()
        self._run = run or self._runner.run  # type: ignore[union-attr]
        self._is_running = is_running
        self._clock = clock
        # Music is running (open), with or without a song. None until the first read.
        self.apple_music_open: bool | None = None
        # macOS refused the Apple events (the user said no to the Automation prompt).
        self.permission_denied = False

    def _failed(self, e: ScriptError, what: str) -> None:
        if e.number == ERR_NOT_PERMITTED:
            if not self.permission_denied:
                log.warning("macOS doesn't allow Afterglow to control Music: allow it in System Settings > "
                            "Privacy & Security > Automation, then restart Afterglow")
            self.permission_denied = True
        elif e.number in ERR_NOT_RUNNING:
            self.apple_music_open = False
        else:
            log.debug("%s failed: %s", what, e)

    async def read(self) -> MediaSnapshot | None:
        if not self._is_running():
            self.apple_music_open = False
            return None
        self.apple_music_open = True
        start = self._clock()
        try:
            values = await self._run(READ_SCRIPT)
        except ScriptError as e:
            self._failed(e, "read")
            return None
        end = self._clock()
        self.permission_denied = False
        # The position was the call's second Apple event of about ten; it was
        # read somewhere in the first part of the call.
        stamp = int(start + (end - start) * 0.2)
        return snapshot_from(values if isinstance(values, list) else [], stamp)

    async def control(self, action: str, position_ms: int | None = None) -> bool:
        if action not in CONTROL_ACTIONS or (action == "seek" and position_ms is None):
            return False
        if not self._is_running():
            return False
        if action == "seek":
            assert position_ms is not None
            source = seek_script(position_ms)
        else:
            source = _wrap(CONTROL_SCRIPTS[action])
        try:
            return bool(await self._run(source, cache=action != "seek"))
        except ScriptError as e:
            self._failed(e, f"control {action}")
            return False

    async def read_thumbnail(self, thumbnail: Any) -> bytes | None:
        pid = str(thumbnail or "")
        if not pid or not pid.isalnum() or not self._is_running():
            return None
        try:
            data = await self._run(ART_SCRIPT % pid, cache=False)
        except ScriptError as e:
            self._failed(e, "artwork")
            return None
        if not isinstance(data, (bytes, bytearray)) or not data or len(data) > MAX_ART_BYTES:
            return None
        return bytes(data)
