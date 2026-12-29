"""Read and control Apple Music (the Music app) on macOS through AppleScript.

docs/mac-port.md section 2.1, option A. Only the Music app is followed (the
Windows reader's "any player" fallback has no public macOS equivalent).

- Whether Music is running is asked of NSRunningApplication (no Apple event,
  no permission), so a closed Music is never launched or prompted.
- Everything else is Apple events to Music, sent from a helper process
  (applescript.py says why). The first one makes macOS ask once whether the
  app running the backend (Terminal, Electron, the packaged Afterglow) may
  control Music. If the user says no, reads report nothing playing and
  `permission_denied` is True.
- Music answers about one Apple event per screen frame (16.7 ms, measured
  Dec 2026, the same from osascript), so a read asks as little as it can: three
  events (position, state, the current track's whole property record), about
  47 ms. Shuffle and repeat (two more events) are read every MODES_INTERVAL_MS
  and right after a shuffle/repeat control.
- `player position` is an exact (millisecond) position with no timestamp. It
  is the read's first event. A prompt read (about READ_MS) is stamped
  POSITION_LAG_MS after the script started (about half of one event). A slow
  read means Music was busy, and the position may have been read at any
  moment of the wait: it is stamped at the middle of the wait, and
  MediaSnapshot.position_slack_ms says how unsure that is (half the wait).
  A read that doesn't answer at all (Music busy, its whole 2 s Apple event
  timeout used up) raises MediaReadError instead of returning None: it is not
  "nothing playing", and the engine keeps the track it shows (engine.py).
  The clock widens the report by that much, and does not use a playing
  report that is too unsure at all (afterglow/clock.py UNTRUSTED_SLACK_MS):
  stamped at the start, a reply that took a second made the lyrics jump
  ahead and then hold still (tools/mac_clock_sim.py). This source id does not
  contain "applemusic", so it is not read as Apple Music for Windows'
  one-report-stale timer (afterglow/clock.py STALE_PLAYERS).
"""

from __future__ import annotations

import logging
import time
from typing import Any, Awaitable, Callable

from ...protocol import CONTROL_ACTIONS
from ..base import MediaReadError, MediaSnapshot
from .applescript import ERR_NOT_PERMITTED, ERR_NOT_RUNNING, ERR_TIMEOUT, ScriptError, ScriptRunner

log = logging.getLogger(__name__)

BUNDLE_ID = "com.apple.Music"
SOURCE_APP = BUNDLE_ID  # MediaSnapshot.source_app / status.source_app on a Mac
MAX_ART_BYTES = 20 * 1024 * 1024
TIMEOUT_S = 2  # per Apple event; AppleScript's own default is 2 minutes

REPEAT_NAMES = {"off": "none", "one": "track", "all": "list"}

_TELL = f'tell application id "{BUNDLE_ID}"'

# Position first (it is the timing-critical value). Returns {} when nothing is loaded.
READ_SCRIPT = f"""
{_TELL}
  with timeout of {TIMEOUT_S} seconds
    set pPos to player position
    set pState to player state as text
    if pState is "stopped" then return {{}}
    set tp to properties of current track
  end timeout
  set dur to missing value
  try
    set dur to duration of tp
  end try
  return {{pState, pPos, name of tp, artist of tp, album of tp, dur, persistent ID of tp}}
end tell
"""

MODES_SCRIPT = f"""
{_TELL}
  with timeout of {TIMEOUT_S} seconds
    return {{shuffle enabled, song repeat as text}}
  end timeout
end tell
"""
MODES_INTERVAL_MS = 2000
POSITION_LAG_MS = 8
# A prompt READ_SCRIPT run: three events, one per screen frame (measured ~47 ms).
READ_MS = 50

# Album art of the current track, with the id it belongs to so the reader can
# tell that it is still the right track. One script for every track, so it is
# compiled once (a script per track was compiled again on every cover read).
ART_SCRIPT = f"""
{_TELL}
  with timeout of {TIMEOUT_S} seconds
    set trk to current track
    if (count of artworks of trk) is 0 then return {{persistent ID of trk, missing value}}
    return {{persistent ID of trk, raw data of artwork 1 of trk}}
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


def snapshot_from(values: list[Any], stamp_ms: int, shuffle: bool | None = None,
                  repeat: str | None = None, slack_ms: int | None = None) -> MediaSnapshot | None:
    """The read script's result as a MediaSnapshot (None: nothing loaded).
    `shuffle` / `repeat` are MODES_SCRIPT's values (None = not known)."""
    if not values or len(values) < 7:
        return None
    state, pos, title, artist, album, duration, pid = values[:7]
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
        position_slack_ms=slack_ms,
    )


def position_stamp(t0: float, ms: float) -> tuple[int, int]:
    """(stamp, slack) for a read that started at t0 and took ms: when
    `player position` was most likely read, and how unsure that is (+- ms)."""
    wait = max(0.0, ms - READ_MS)
    lag = min(POSITION_LAG_MS, ms)
    return int(t0 + lag + wait / 2), int(wait / 2 + 0.5)


def _now_ms() -> float:
    return time.time() * 1000


class MediaReader:
    """The macOS MediaReader (afterglow/platform/base.py's protocol)."""

    def __init__(self, run: Callable[..., Awaitable[Any]] | None = None,
                 is_running: Callable[[], bool] = music_running,
                 clock: Callable[[], float] = _now_ms) -> None:
        """`run(source, cache=True, timed=False)`: a ScriptRunner.run (tests pass a fake)."""
        self._runner = None if run is not None else ScriptRunner()
        self._run = run or self._runner.run  # type: ignore[union-attr]
        self._is_running = is_running
        self._clock = clock
        # Music is running (open), with or without a song. None until the first read.
        self.apple_music_open: bool | None = None
        # macOS refused the Apple events (the user said no to the Automation prompt).
        self.permission_denied = False
        # Music reports no artwork for many streamed songs whose cover isn't in its
        # local cache (often for the whole song): the engine looks those up online
        # at once instead of waiting (engine.ART_FALLBACK_WAIT_MS), and doesn't ask
        # Music again for that song either (a missing cover doesn't arrive later).
        self.art_fallback_wait_ms = 0
        self.art_missing_is_final = True
        # Last (shuffle, repeat) read and when (ms); 0 = read them at the next read.
        self._modes: tuple[bool | None, str | None] = (None, None)
        self._modes_at = 0.0

    def _failed(self, e: ScriptError, what: str) -> None:
        if e.number == ERR_NOT_PERMITTED:
            if not self.permission_denied:
                log.warning("macOS doesn't allow Afterglow to control Music: allow it in System Settings > "
                            "Privacy & Security > Automation, then restart Afterglow")
            self.permission_denied = True
        elif e.number in ERR_NOT_RUNNING:
            self.apple_music_open = False
        elif what == "artwork":
            log.info("artwork read failed: %s", e)
        else:
            log.debug("%s failed: %s", what, e)

    async def _read_modes(self) -> None:
        now = self._clock()
        if self._modes_at and now - self._modes_at < MODES_INTERVAL_MS:
            return
        self._modes_at = now
        try:
            shuffle, repeat = await self._run(MODES_SCRIPT)
            self._modes = (None if shuffle is None else bool(shuffle), repeat)
        except (ScriptError, TypeError, ValueError) as e:  # keep the last known values
            if isinstance(e, ScriptError):
                self._failed(e, "shuffle/repeat")

    async def read(self) -> MediaSnapshot | None:
        if not self._is_running():
            self.apple_music_open = False
            return None
        self.apple_music_open = True
        try:
            values, t0, ms = await self._run(READ_SCRIPT, timed=True)
        except ScriptError as e:
            self._failed(e, "read")
            if e.number == ERR_TIMEOUT or e.host_failed:
                # No answer in time (Music was busy), or the helper died: either
                # said nothing about what Music is playing, so this is not
                # "nothing playing" (AG19).
                what = ("the AppleScript helper failed" if e.host_failed
                        else f"Music didn't answer in time")
                raise MediaReadError(f"{what} ({e})") from None
            return None
        self.permission_denied = False
        stamp, slack = position_stamp(t0, ms)
        if not isinstance(values, list) or not values:
            return None
        await self._read_modes()
        return snapshot_from(values, stamp, *self._modes, slack_ms=slack)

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
        if action in ("shuffle", "repeat"):
            self._modes_at = 0  # show the new state at the next read
        try:
            return bool(await self._run(source, cache=action != "seek"))
        except ScriptError as e:
            self._failed(e, f"control {action}")
            return False

    async def read_thumbnail(self, thumbnail: Any) -> bytes | None:
        """The current track's artwork, or None when Music confirmed it has none.

        Raises MediaReadError when the read itself failed (a timeout, a helper
        that had to be restarted) or when the answer was about another song:
        neither says this one has no cover, so the engine keeps asking (AG56).
        """
        pid = str(thumbnail or "")
        if not pid or not self._is_running():
            return None
        try:
            value = await self._run(ART_SCRIPT)  # the same source every time: compiled once
        except ScriptError as e:
            self._failed(e, "artwork")
            raise MediaReadError(f"reading the artwork failed ({e})") from None
        if not isinstance(value, list) or len(value) < 2:
            raise MediaReadError("Music's artwork answer was unreadable")
        if str(value[0] or "") != pid:
            raise MediaReadError("the artwork answer was about another song")
        data = value[1]
        if data is None:
            return None  # confirmed: this song has no artwork in Music
        if not isinstance(data, (bytes, bytearray)) or not data or len(data) > MAX_ART_BYTES:
            return None
        return bytes(data)

    async def volume(self, source: str, level: float | None) -> float | None:
        if source != SOURCE_APP or not self._is_running():
            return None
        body = "return sound volume"
        if level is not None:
            body = f"set sound volume to {round(level * 100)}\n{body}"
        try:
            percent = await self._run(_wrap(body), cache=level is None)
        except ScriptError as e:
            self._failed(e, "volume")
            return None
        if type(percent) is int and 0 <= percent <= 100:
            return percent / 100
        return None
