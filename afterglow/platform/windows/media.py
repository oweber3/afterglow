"""Read now-playing info from Windows' media controls (SMTC).

(Moved here from afterglow/smtc.py, which is now a shim. The platform-neutral
MediaSnapshot and no_controls live in platform/base.py.) Apple Music ignores
seeks sent through SMTC, so for Apple Music a seek goes through its own
progress slider instead (scrubber.py), and `controls.seek` says whether that
slider was found.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
)
from winrt.windows.storage.streams import Buffer, InputStreamOptions

from ...protocol import CONTROL_ACTIONS
from ..base import MediaReadError, MediaSnapshot, no_controls  # noqa: F401  (re-exported: afterglow.smtc is a shim)

log = logging.getLogger(__name__)


def make_seeker() -> Any:
    """Apple Music's own seek path (its progress slider, through UI Automation:
    afterglow/platform/windows/scrubber.py). Tests replace this function."""
    from .scrubber import AppleMusicSeeker

    return AppleMusicSeeker()

APPLE_MUSIC_MARKER = "applemusic"
# Apple Music for Windows is a Store app; Windows keeps a per-user data folder
# for every installed Store app under %LOCALAPPDATA%\Packages, named after its
# package family ("AppleInc.AppleMusicWin_<publisher hash>").
APPLE_MUSIC_PACKAGE_PREFIX = "appleinc.applemusicwin_"
MAX_ART_BYTES = 20 * 1024 * 1024
# The session's media properties (title, artist, album, cover) cost one async
# WinRT round trip per read, while the timeline and playback info are cheap local
# properties. The engine polls four times a second and the properties change
# with the track, so they are reused for this long — never across a change that
# continuous playback can't explain (a jump, the same position reported again
# with a new timestamp, play/pause), which is how a skipped-to song showed the
# previous song's title and cover for up to a second (AG57).
PROPS_INTERVAL_MS = 1000
PROPS_BACKWARD_MS = 1000  # a jump back this far is another song or a seek
PROPS_FORWARD_MS = 1200  # ahead of what the timeline itself reports: a jump
PROPS_SAME_MS = 50  # "the same position", for a timeline reported again

# Windows.Media.MediaPlaybackAutoRepeatMode values. Plain ints work, so the
# winrt-Windows.Media package that holds the enum isn't needed.
REPEAT_NONE, REPEAT_TRACK, REPEAT_LIST = 0, 1, 2
REPEAT_NAMES = {REPEAT_NONE: "none", REPEAT_TRACK: "track", REPEAT_LIST: "list"}
# The repeat control cycles none -> list -> track -> none.
REPEAT_NEXT = {REPEAT_NONE: REPEAT_LIST, REPEAT_LIST: REPEAT_TRACK, REPEAT_TRACK: REPEAT_NONE}
TICKS_PER_MS = 10_000  # WinRT TimeSpan: 100 ns ticks


def _repeat_value(mode: Any) -> int | None:
    if mode is None:
        return None
    try:
        return int(mode)
    except (TypeError, ValueError):
        return None


def read_controls(info: Any) -> tuple[dict[str, bool], bool | None, str | None]:
    """(controls, shuffle, repeat) from a session's playback info."""
    if info is None:
        return no_controls(), None, None
    c = info.controls
    controls = no_controls()
    if c is not None:
        controls = {
            "play_pause": bool(c.is_play_pause_toggle_enabled),
            "next": bool(c.is_next_enabled),
            "previous": bool(c.is_previous_enabled),
            "seek": bool(c.is_playback_position_enabled),
            "shuffle": bool(c.is_shuffle_enabled),
            "repeat": bool(c.is_repeat_enabled),
        }
    shuffle = _optional(lambda: info.is_shuffle_active)
    repeat = _repeat_value(_optional(lambda: info.auto_repeat_mode))
    return (controls, None if shuffle is None else bool(shuffle),
            None if repeat is None else REPEAT_NAMES.get(repeat))


def _optional(read: Any) -> Any:
    """An optional playback-info field, or None if reading it fails.

    auto_repeat_mode's type lives in Windows.Media, a winrt package this
    project doesn't install: a player that reports a repeat mode could make
    the read raise. That must never break reading the track.
    """
    try:
        return read()
    except Exception as e:
        log.debug("playback info field unreadable: %r", e)
        return None


def _ms(td: Any) -> int:
    return int(td.total_seconds() * 1000)


def _epoch_ms(dt: Any, now: int) -> int | None:
    try:
        ms = int(dt.timestamp() * 1000)
    except (OverflowError, OSError, ValueError, AttributeError):
        return None
    # An unset WinRT DateTime is year 1601; anything absurd counts as unset.
    if ms < 1_000_000_000_000 or ms > now + 60_000:
        return None
    return ms


def _continuous(position: int, last_position: int, reported_at: int | None,
                last_reported_at: int | None) -> bool:
    """Whether the timeline moved the way playback alone would move it.

    A jump back, a jump ahead of what the timeline's own timestamp says, or the
    same position reported again at a new time means the song (or the position)
    changed, so the cached media properties may still describe the previous
    song (AG57).
    """
    moved = position - last_position
    if moved < -PROPS_BACKWARD_MS:
        return False
    advanced = (0 if reported_at is None or last_reported_at is None
                else max(0, reported_at - last_reported_at))
    if moved > advanced + PROPS_FORWARD_MS:
        return False
    return not (abs(moved) <= PROPS_SAME_MS and reported_at is not None
                and last_reported_at is not None and reported_at != last_reported_at)


def apple_music_installed(local_appdata: str | None = None) -> bool | None:
    """Is Apple Music for Windows installed for this user? None = can't tell.

    Read-only and cheap: looks for the app's package data folder in the
    Packages folder of %LOCALAPPDATA% (no admin rights, no account, no WinRT
    call). Best effort: a reset or removed app may leave the folder behind.
    """
    base = local_appdata if local_appdata is not None else os.environ.get("LOCALAPPDATA")
    if not base:
        return None
    try:
        with os.scandir(os.path.join(base, "Packages")) as it:
            return any(e.name.lower().startswith(APPLE_MUSIC_PACKAGE_PREFIX) and e.is_dir() for e in it)
    except OSError:
        return None


def is_apple_music(app_id: str | None) -> bool:
    return APPLE_MUSIC_MARKER in (app_id or "").lower()


def pick_session(mgr: Any) -> Session | None:
    """The session Afterglow follows: Apple Music if it has one, else Windows' current."""
    for s in list(mgr.get_sessions()):
        if is_apple_music(s.source_app_user_model_id):
            return s
    return mgr.get_current_session()


class MediaReader:
    def __init__(self, *, volume: Any = None) -> None:
        self.volume = volume
        self._mgr: SessionManager | None = None
        # For players that don't timestamp their reports: when the reported
        # position last changed.
        self._pos_seen: tuple[str, str, str, str, int, int] | None = None
        # The last full metadata read: (session and timeline it belongs to,
        # monotonic ms when it was read, the position read then, the properties).
        # See PROPS_INTERVAL_MS.
        self._props: tuple[tuple[str, int, int, bool], float, int, int | None, Any] | None = None
        # Did Apple Music have a media session at the last read()? None until
        # the first read. (Apple Music registers one while it is open with a
        # song loaded, playing or paused.)
        self.apple_music_open: bool | None = None
        # Seeks Apple Music through its progress slider; made on first need.
        self._seeker: Any = None

    def _apple_seeker(self) -> Any:
        if self._seeker is None:
            try:
                self._seeker = make_seeker()
            except Exception as e:  # ctypes/COM unavailable: Apple Music just can't seek
                log.warning("Apple Music seek helper unavailable: %r", e)
                self._seeker = False
        return self._seeker or None

    def close(self) -> None:
        if self._seeker:
            self._seeker.close()
        self._seeker = None

    async def start(self) -> None:
        self._mgr = await SessionManager.request_async()
        self._props = None  # a different manager reports its own sessions

    def _release(self, error: BaseException) -> None:
        """Drop the session manager after a WinRT failure (it can go bad after
        sleep, or when a player updates) so the next read asks for a fresh one
        instead of failing for the rest of the session."""
        log.debug("releasing the media session manager: %r", error)
        self._mgr = None
        self._props = None

    def _pick_session(self) -> Session | None:
        assert self._mgr is not None
        return pick_session(self._mgr)

    async def read(self) -> MediaSnapshot | None:
        if self._mgr is None:
            await self.start()
        try:
            return await self._read()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # a stale manager fails every read: start over
            self._release(e)
            raise

    async def _read(self) -> MediaSnapshot | None:
        session = self._pick_session()
        self.apple_music_open = session is not None and is_apple_music(session.source_app_user_model_id)
        if session is None:
            return None
        now = int(time.time() * 1000)
        timeline = session.get_timeline_properties()
        info = session.get_playback_info()
        playing = info is not None and info.playback_status == Status.PLAYING
        reported_at = None if timeline is None else _epoch_ms(timeline.last_updated_time, now)
        props = None
        if timeline is not None:
            props = await self._media_properties(session, timeline, playing, reported_at)
        # Apple Music now and then gives no timeline for one poll, mid-song.
        # Skip that poll; the engine waits a grace period before "nothing playing".
        if props is None or timeline is None or not (props.title or "").strip():
            return None
        controls, shuffle, repeat = read_controls(info)
        if self.apple_music_open and not controls["seek"]:
            # Apple Music says "no seek" to Windows' media controls but seeks
            # through its own slider (answered from the last check, never blocks).
            seeker = self._apple_seeker()
            controls["seek"] = bool(seeker is not None and seeker.available())
        duration = _ms(timeline.end_time) - _ms(timeline.start_time)
        position = max(0, _ms(timeline.position))
        app = session.source_app_user_model_id or ""
        updated_at = reported_at
        if updated_at is None:
            key = (app, props.title or "", props.artist or "", props.album_title or "", position)
            if self._pos_seen is None or self._pos_seen[:5] != key:
                self._pos_seen = (*key, now)
            updated_at = self._pos_seen[5]
        return MediaSnapshot(
            source_app=app,
            title=props.title or "",
            artist=props.artist or "",
            album=props.album_title or "",
            duration_ms=duration if duration > 0 else None,
            position_ms=position,
            updated_at_ms=updated_at,
            playing=playing,
            thumbnail=props.thumbnail,
            controls=controls,
            shuffle=shuffle,
            repeat=repeat,
        )

    async def _media_properties(self, session: Session, timeline: Any, playing: bool,
                               reported_at: int | None) -> Any:
        """The session's media properties: the title, artist, album and cover
        in one async WinRT round trip. Reused while the same timeline keeps
        moving as playback alone would (see PROPS_INTERVAL_MS): a skip or a
        jump can leave the same start, end and position, and reusing the old
        read then showed the previous song with the new timeline (AG57)."""
        position = max(0, _ms(timeline.position))
        key = (session.source_app_user_model_id or "", _ms(timeline.start_time),
               _ms(timeline.end_time), playing)
        read_at = time.monotonic() * 1000
        last = self._props
        if last is not None:
            last_key, last_read_at, last_position, last_reported_at, props = last
            if (last_key == key and read_at - last_read_at < PROPS_INTERVAL_MS
                    and _continuous(position, last_position, reported_at, last_reported_at)):
                self._props = (last_key, last_read_at, position, reported_at, props)
                return props
        props = await session.try_get_media_properties_async()
        self._props = (key, read_at, position, reported_at, props)
        return props

    async def control(self, action: str, position_ms: int | None = None) -> bool:
        """Ask the current session to do `action` (one of CONTROL_ACTIONS).

        `position_ms` is the seek target (the caller clamps it to the track).
        True if the session accepted. Unknown actions, no session, and calls
        the player refuses are False; WinRT errors propagate to the caller.
        """
        if action not in CONTROL_ACTIONS or (action == "seek" and position_ms is None):
            return False
        if self._mgr is None:
            await self.start()
        session = self._pick_session()
        if session is None:
            return False
        if action == "play_pause":
            op = session.try_toggle_play_pause_async()
        elif action == "next":
            op = session.try_skip_next_async()
        elif action == "previous":
            op = session.try_skip_previous_async()
        elif action == "seek":
            assert position_ms is not None
            seeker = self._apple_seeker() if is_apple_music(session.source_app_user_model_id) else None
            if seeker is not None and await seeker.seek(max(0, int(position_ms))):
                return True
            op = session.try_change_playback_position_async(max(0, int(position_ms)) * TICKS_PER_MS)
        elif action == "shuffle":
            info = session.get_playback_info()
            active = _optional(lambda: info.is_shuffle_active) if info is not None else None
            op = session.try_change_shuffle_active_async(not bool(active))
        else:  # repeat
            info = session.get_playback_info()
            mode = _repeat_value(_optional(lambda: info.auto_repeat_mode)) if info is not None else None
            op = session.try_change_auto_repeat_mode_async(REPEAT_NEXT.get(mode or REPEAT_NONE, REPEAT_NONE))
        return bool(await op)

    @staticmethod
    async def read_thumbnail(thumbnail: Any) -> bytes | None:
        """The cover, or None when the session has none.

        Raises MediaReadError when reading it failed (a WinRT failure, a stream
        the player closed): that says nothing about the song having a cover, so
        the engine keeps asking instead of writing the song off (AG56).
        """
        if thumbnail is None:
            return None
        try:
            stream = await thumbnail.open_read_async()
            size = int(stream.size)
            if size <= 0 or size > MAX_ART_BYTES:
                return None
            buf = Buffer(size)
            result = await stream.read_async(buf, size, InputStreamOptions.READ_AHEAD)
            return bytes(memoryview(result))[: result.length]
        except Exception as e:  # any WinRT failure is a failed read, not "no art"
            log.debug("thumbnail read failed: %s", e)
            raise MediaReadError(f"reading the cover failed ({e!r})") from None
