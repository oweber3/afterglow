"""Polls the media session and monitors, keeps state, and pushes messages."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import io
import logging
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Awaitable, Callable

from PIL import Image

from . import __version__
from . import protocol as P
from .clock import PositionClock, WallClockWatch
from .color import FALLBACK_COLOR, extract_cover_details
from .config import Config
from .lights.model import Playback
from .lyrics import DURATION_TOLERANCE_MS, fetch_lyrics, recheck_word_sync
from . import platform as plat
from .platform.base import MediaReadError, MediaSnapshot, no_controls
from .trackinfo import split_artist_album, track_id

if TYPE_CHECKING:
    from .karaoke import Karaoke

log = logging.getLogger(__name__)

# A duration recheck can replace an equal-ranked match from another recording.
LYRICS_RANK = {"loading": -1, "not_found": 0, "instrumental": 1, "plain": 1, "synced": 2}

POLL_INTERVAL_S = 0.25
MONITOR_INTERVAL_S = 3.0
HEARTBEAT_MS = 2000
# Album art can arrive a while after the title changes: re-check it often at
# the start of a track, then occasionally.
ART_FAST_WINDOW_MS = 15_000
ART_FAST_INTERVAL_MS = 1000
ART_SLOW_INTERVAL_MS = 5000
ART_CACHE_KEEP = 300
# A cover read (WinRT stream, AppleScript) that takes longer is given up; the
# next periodic check tries again. Art is fetched in the background, so a slow
# read never holds up a track change, its lyrics or the media poll loop.
ART_READ_TIMEOUT_S = 2.0
# A new track waits this long for its cover, so the usual fast read goes out
# with the track itself (no flash of the fallback colors); a slower one follows
# in a second `track` message.
ART_INLINE_WAIT_S = 0.3
# Right after a skip, Windows' media controls give the new title with the
# previous song's cover for a moment (measured on Apple Music: ~50 ms, and a
# media-properties read taken in that moment keeps returning the old picture).
# So for this long after a change to another album, a cover identical to the
# previous song's is held back and re-read (with fresh media properties) on
# every poll; only if it is still the same after the hold is it accepted, as
# two albums can share a picture. Within ART_INLINE_WAIT_S the track change
# itself re-reads every ART_STALE_RETRY_S, so the usual case still goes out
# with the right cover in the track message.
ART_STALE_HOLD_MS = 3000
ART_STALE_RETRY_S = 0.05
# When the player gives no cover, it is looked up online (afterglow/coverlookup.py)
# once the song has played this long without one. Windows' media controls often
# add the thumbnail a moment after the title; a reader can lower it with an
# `art_fallback_wait_ms` attribute (the Mac reader: Music's "no artwork" lasts).
ART_FALLBACK_WAIT_MS = 2000
# After an online lookup found nothing, that song (track id and length) is
# looked up again only after this long, also when it comes back meanwhile (and
# so logged once per lookup, not on every art check or revisit). Not less than
# coverlookup's MISS_TTL_S and ERROR_TTL_S, so each ask is a real lookup.
ART_ONLINE_RETRY_MS = 120_000
# A confirmed "the player has no cover" stops the five-second retries, but a
# streaming cover can turn up later: one more read is made this long after it
# was confirmed (AG56).
ART_LATE_RETRY_S = 30.0

# A report that disagrees with recent reports by more than this means the
# position really moved. Measured on Apple Music: reports every ~1026 ms with
# about +/-9 ms timestamp jitter; 25 ms scored best on recorded playback
# (see README "Timing").
SEEK_THRESHOLD_MS = 25
# Estimate moves bigger than this are labelled "seek" in events/logs.
SEEK_REPORT_MS = 400
# Players briefly report nothing between tracks; only clear after this long.
NOTHING_PLAYING_GRACE_MS = 2000
# A read that failed (Music busy, its AppleScript helper restarted) keeps the
# song that is shown. A player that keeps failing is not playing: after this
# long of nothing but failed reads the song is cleared, so a stale track can't
# stay "playing" for the rest of the session (AG19).
READ_FAILURE_GRACE_MS = 10_000
# The same song back within this long after "nothing playing" (Apple Music now
# and then gives no timeline for a few seconds mid-song) keeps the playback
# clock's estimate instead of placing the position again from scratch.
SAME_SONG_RETURN_MS = 20_000
# Right after a track change Apple Music can still report the previous track's
# duration under the new title. For this long, a duration equal to the
# previous track's is not believed (nor used for the lyrics lookup) unless it
# persists; a different value is taken at once.
DURATION_HOLD_MS = 3000
LYRICS_DURATION_WAIT_MS = 1500
# After a control the player accepted, poll this often for a while so the
# resulting play/pause/seek reaches clients at once.
FAST_POLL_INTERVAL_S = 0.05
FAST_POLL_WINDOW_MS = 1500
# A control call the player hasn't answered by then is given up (logged at debug).
CONTROL_TIMEOUT_S = 5.0
VOLUME_POLL_INTERVAL_S = 1.0
# A drag the player couldn't take (its audio service was stuck) is sent again on
# the next poll, for this long. Sent later it would undo a change made in the
# Windows mixer meanwhile (AG17).
VOLUME_PENDING_TTL_S = 2.0
# A volume read that differs from the level shown by more than this means
# someone else changed it (the Windows mixer, the player's own slider): a drag
# still waiting to be sent must not overwrite that (AG17).
VOLUME_CHANGED_EPS = 0.02
# `status` goes out at most this often.
STATUS_MIN_INTERVAL_MS = 1000
# How often `status.apple_music_installed` is looked up again (a folder listing).
INSTALL_CHECK_INTERVAL_MS = 60_000

Broadcast = Callable[[dict[str, Any], str | None], Awaitable[None]]
# fetch(title, artist, album, duration_ms, *, cache_dir, refresh, lyrics_kpoe, lyrics_netease) -> object with
# .status, .lines ([{start_ms, end_ms, text}]) and .plain, like lyrics.LyricsResult.
LyricsFetcher = Callable[..., Awaitable[Any]]
# find(title, artist, album, duration_ms) -> object with .square / .tall (file
# names in the motion cache, or None), like motion_art.MotionArt; or None.
MotionFetcher = Callable[[str, str, str, "int | None"], Awaitable[Any]]
# find(key, title, artist, album, duration_ms) -> cover image bytes or None, like
# coverlookup.CoverFinder.find. Never raises (but may be cancelled).
CoverFetcher = Callable[[str, str, str, str, "int | None"], Awaitable["bytes | None"]]


def now_ms() -> int:
    return int(time.time() * 1000)


def _lyrics_length_changed(previous: int | None, current: int | None) -> bool:
    return current is not None and (previous is None or abs(current - previous) > DURATION_TOLERANCE_MS)


def default_cache_dir() -> Path:
    return plat.cache_dir()


class Engine:
    def __init__(self, config: Config, broadcast: Broadcast, cache_dir: Path | None = None,
                 lyrics_fetcher: LyricsFetcher | None = None,
                 motion_fetcher: MotionFetcher | None = None,
                 cover_fetcher: CoverFetcher | None = None,
                 word_rechecker: LyricsFetcher | None = None) -> None:
        self.config = config
        self._broadcast = broadcast
        base = cache_dir or default_cache_dir()
        self.art_dir = base / "art"
        try:
            self.art_dir.mkdir(parents=True, exist_ok=True)
            self._art_cache_ok = True
        except OSError as e:  # e.g. cache/art is a file, or no permission
            log.warning("album art cache %s is unusable (%s); running without it", self.art_dir, e)
            self._art_cache_ok = False
        self.lyrics_dir = base / "lyrics"
        self._fetch_lyrics: LyricsFetcher = lyrics_fetcher or fetch_lyrics
        # Background look for word timing when the lyrics shown are line-synced
        # (lyrics.recheck_word_sync). Off when a test injects its own fetcher.
        self._recheck_words: LyricsFetcher | None = (
            word_rechecker if word_rechecker is not None or lyrics_fetcher is not None
            else recheck_word_sync)
        self._word_task: asyncio.Task[None] | None = None
        self._lyrics_task: asyncio.Task[None] | None = None
        self._lyrics_gen = 0  # bumped whenever a running lookup becomes stale
        self._lyrics_duration_until: int | None = None
        self._lyrics_matched_duration_ms: int | None = None
        self._lyrics_requested_duration_ms: int | None = None
        self._config_listeners: list[Callable[[], None]] = []
        # Motion artwork (unofficial, on by default; a saved false stays off): nothing from
        # afterglow.motion_art is loaded or called while the setting is off.
        self.motion_dir = base / "motion"
        self._motion_finder: Any = None  # motion_art.MotionFinder, made on first use
        self._fetch_motion: MotionFetcher = motion_fetcher or self._default_motion_fetch
        self._motion_task: asyncio.Task[None] | None = None
        self._motion_gen = 0
        self._motion_on = config.motion_artwork
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        # The online cover for songs the player has none for (coverlookup.py).
        self._cover_finder: Any = None  # coverlookup.CoverFinder, made on first use
        self._fetch_cover: CoverFetcher = cover_fetcher or self._default_cover_fetch
        self._cover_task: asyncio.Task[None] | None = None
        self._art_lock = threading.Lock()  # _prune_art, on worker threads
        self._config_listeners.append(self._motion_setting_changed)
        self.reader = plat.create_media_reader()
        self.clock = PositionClock(SEEK_THRESHOLD_MS, SEEK_REPORT_MS)
        # Jumps of the PC's clock: the clock is moved onto the new time (clock.WallClockWatch).
        self.wall_watch = WallClockWatch()

        self.track: P.Track | None = None
        self.karaoke: Karaoke | None = None
        self.lights_playback: Callable[[Playback | None], None] | None = None
        self.lyrics = P.Lyrics(track_id=None, status="not_found")
        self.monitors: list[dict[str, Any]] = []
        self._art_hash: str | None = None
        self._art_task: asyncio.Task[None] | None = None
        # Covers that may still be showing from earlier songs (hash -> that
        # song's album), not believed for the current track until
        # _stale_art_until (time.monotonic(), so clock changes can't stretch
        # it); _art_held: the last read returned one of them.
        self._stale_art: dict[str, str] = {}
        self._stale_art_until = 0.0
        self._art_held = False
        # Where the shown cover came from: "player", "online" or None (none yet).
        self._art_source: str | None = None
        self._player_art_hash: str | None = None  # the current track's cover from the player
        self._art_none_logged = False  # "the player has no cover" logged for this track
        # The current song the player has no cover for at all (the reader says
        # a missing one is final): asking again every few seconds is pointless,
        # except for the one late retry (ART_LATE_RETRY_S) after a confirmed miss.
        self._art_final_for: str | None = None
        # The song whose one late cover retry is scheduled, and when it is due
        # (time.monotonic()).
        self._art_late_for: str | None = None
        self._art_late_at = 0.0
        # When the current run of failed media reads began (clock, now_ms), or
        # None: a read that failed is not "nothing playing", but a player that
        # keeps failing is cleared after READ_FAILURE_GRACE_MS (AG19).
        self._read_failed_since: int | None = None
        # Lookup key (track id|duration) -> time.monotonic() before which it isn't
        # looked up again (it found nothing); survives track changes, like the
        # finder's own memory of the miss.
        self._cover_retry: dict[str, float] = {}
        self._track_announced = False  # the current track's `track` message is out
        self._track_started_ms = 0
        self._next_art_check_ms = 0
        self._last_playback_sent_ms = 0
        self._nothing_since: int | None = None
        self._gone: tuple[str, int] | None = None  # (track id, when) of the song "nothing playing" ended
        self._source_app = ""
        # Duration as last reported for the current track, and a reported
        # value not accepted yet (the previous track's, see DURATION_HOLD_MS).
        self._reported_duration: int | None = None
        self._held_duration: int | None = None
        self._duration_hold_until = 0
        self._lyrics_waiting = False  # lookup deferred until the duration is accepted
        self._config_mtime = self._mtime()
        # Player controls as last read: what it supports, shuffle, repeat.
        self._controls: dict[str, bool] = no_controls()
        self._shuffle: bool | None = None
        self._repeat: str | None = None
        self._volume: float | None = None
        self._volume_source = ""
        self._volume_at = float("-inf")
        self._volume_pending: float | None = None
        # When that drag arrived (time.monotonic()) and whether sending it failed:
        # a failed one is retried while it is fresh (VOLUME_PENDING_TTL_S), and a
        # fresh read first says whether the level changed elsewhere (AG17).
        self._volume_pending_at = 0.0
        self._volume_pending_failed = False
        # Which drag is pending: a newer one replaces an older one, so a retry
        # tells whether the drag it holds is still the one the user asked for.
        self._volume_seq = 0
        self._volume_task: asyncio.Task[None] | None = None
        self._control_tasks: set[asyncio.Task[None]] = set()
        self._wake = asyncio.Event()  # interrupts the media loop's sleep
        self._fast_poll_until = 0
        self._force_playback = False  # send playback on the next poll
        self._jump_reason = ""  # reason for the next reasonless playback message after a clock jump
        # "on" | "off" | "unavailable"; server.create_app wires in the audio pump.
        self.audio_state: Callable[[], str] = lambda: "on" if self.config.audio_enabled else "off"
        # Why `audio_state()` is "unavailable", in words for the user (None when
        # audio works). server.create_app wires it to the pump and the app feed.
        self.audio_reason: Callable[[], str | None] = lambda: None
        self._last_status: dict[str, Any] | None = None
        self._last_status_sent_ms = 0
        # status.apple_music_installed: (value, when it was looked up)
        self._am_installed: tuple[bool | None, int] | None = None
        self.check_apple_music_installed: Callable[[], bool | None] = plat.apple_music_installed

    # -- snapshot for newly connected clients --------------------------------
    def snapshot(self) -> list[dict[str, Any]]:
        messages = [
            P.track_msg(self.track),
            P.lyrics_msg(self.lyrics),
            self._playback(now_ms()),
            self._settings_msg(),
            self._monitors_msg(),
            self._status_msg(),
        ]
        if self.karaoke is not None:
            messages.append(self.karaoke.message)
        return messages

    def _settings_msg(self) -> dict[str, Any]:
        s = self.config.settings
        return P.settings_msg(s.pop("lyrics_offset_ms"), s.pop("reduced_motion"), **s)

    def _status_msg(self) -> dict[str, Any]:
        t = self.track
        return P.status_msg(
            source_app=t.source_app if t else None,
            track_title=t.title if t else None,
            track_artist=t.artist if t else None,
            lyrics_status=self.lyrics.status,
            audio=self.audio_state(),
            version=__version__,
            playing=bool(t) and bool(self.clock.playing),
            apple_music_open=getattr(self.reader, "apple_music_open", None),
            apple_music_installed=self._apple_music_installed(),
            apple_music_permission="denied" if getattr(self.reader, "permission_denied", False) else None,
            audio_reason=self.audio_reason(),
        )

    def _apple_music_installed(self) -> bool | None:
        now = now_ms()
        if self._am_installed is None or now - self._am_installed[1] >= INSTALL_CHECK_INTERVAL_MS:
            try:
                value = self.check_apple_music_installed()
            except Exception:  # never let this break the status message
                value = None
            self._am_installed = (value, now)
        return self._am_installed[0]

    async def maybe_send_status(self, now: int) -> None:
        """Broadcast `status` if it changed, at most once per STATUS_MIN_INTERVAL_MS.
        A change inside that interval goes out on a later call (the media
        loop calls this on every poll)."""
        msg = self._status_msg()
        if msg == self._last_status or now - self._last_status_sent_ms < STATUS_MIN_INTERVAL_MS:
            return
        self._last_status = msg
        self._last_status_sent_ms = now
        await self._broadcast(msg, None)

    def add_config_listener(self, listener: Callable[[], None]) -> None:
        """Call `listener()` after config.json has been re-read (hot reload)."""
        self._config_listeners.append(listener)

    def _playback(self, at: int, reason: str = "") -> dict[str, Any]:
        return P.playback_msg(
            self.track.id if self.track else None,
            self.clock.playing if self.track else False,
            self.clock.position(at) if self.track else 0,
            at,
            {**self._controls, "volume": self._volume is not None},
            self._shuffle,
            self._repeat,
            rate=self.clock.rate(at) if self.track else 0.0,
            reason=reason,
            volume=self._volume,
        )

    async def set_lyrics_offset(self, ms: int) -> None:
        try:
            await asyncio.to_thread(self.config.set_lyrics_offset, ms)
        except OSError as e:  # couldn't save: clients still get the current state
            log.error("set_offset: could not save config.json: %s", e)
        # _config_mtime is deliberately not updated here: recording the mtime
        # after our write could hide another program's write that lands just
        # after it. The monitor loop re-reads our own write once, harmlessly.
        await self._broadcast(self._settings_msg(), None)

    async def set_settings(self, changes: Any) -> None:
        """A client's set_settings: validate and save each key on its own,
        then broadcast the resulting settings and monitors."""
        if not isinstance(changes, dict):
            log.info("set_settings ignored: settings must be an object")
            return
        try:
            rejected = await asyncio.to_thread(self.config.apply_settings, changes)
        except OSError as e:  # couldn't save: clients still get the current state
            log.error("set_settings: could not save config.json: %s", e)
            rejected = []
        if rejected:
            log.info("set_settings: rejected invalid %s", ", ".join(rejected))
        for listener in self._config_listeners:
            try:
                listener()
            except Exception:
                log.exception("config listener failed")
        # As in set_lyrics_offset, the monitor loop re-reads our write once.
        await self._broadcast(self._settings_msg(), None)
        await self._broadcast(self._monitors_msg(), None)

    # -- playback control ------------------------------------------------------
    def request_control(self, action: Any, position_ms: Any = None, *,
                        level: Any = None) -> asyncio.Task[None] | None:
        """Start a player control in the background, or return None if ignored."""
        if action == "volume":
            volume = P.clamp_volume(level)
            if volume is None or self._volume is None:
                return None
            self._volume_seq += 1
            self._volume_pending = volume
            self._volume_pending_at = time.monotonic()
            self._volume_pending_failed = False
            return self._start_volume_job()
        if action not in P.CONTROL_ACTIONS:
            return None
        pos: int | None = None
        if action == "seek":
            if isinstance(position_ms, bool) or not isinstance(position_ms, (int, float)) \
                    or position_ms != position_ms or position_ms in (float("inf"), float("-inf")):
                return None
            pos = max(0, int(position_ms))
            if self.track is not None and self.track.duration_ms:
                pos = min(pos, self.track.duration_ms)
        task = asyncio.create_task(self._control(action, pos), name=f"afterglow-control-{action}")
        self._control_tasks.add(task)
        task.add_done_callback(self._control_tasks.discard)
        return task

    def _start_volume_job(self) -> asyncio.Task[None]:
        if self._volume_task is None or self._volume_task.done():
            self._volume_task = asyncio.create_task(
                self._update_volume(self._volume_source), name="afterglow-volume")
        return self._volume_task

    def _set_volume_source(self, source: str) -> bool:
        if source == self._volume_source:
            return False
        if self._volume_task is not None:
            self._volume_task.cancel()
        self._volume_task = None
        self._volume_pending = None
        self._volume_pending_failed = False
        self._volume_source = source
        self._volume_at = float("-inf")
        changed = self._volume is not None
        self._volume = None
        return changed

    async def _update_volume(self, source: str) -> None:
        # A drag the last pass couldn't send: read the level before sending it
        # again, so a change made elsewhere (the Windows mixer) wins (AG17).
        retry = self._volume_pending_failed
        while True:
            # The drag's level and its arrival time are taken together: a newer
            # slider event arriving during the retry replaces both, and the old
            # level must not look fresh because of it (AG17).
            level, at = self._volume_pending, self._volume_pending_at
            seq = self._volume_seq
            self._volume_pending = None
            self._volume_pending_failed = False
            if level is not None and self._drag_expired(at):
                level = None
            if level is not None and retry:
                wanted = await self._drag_still_wanted(source)
                if wanted is False:
                    return  # a change made in the mixer wins: the drag is dropped
                if wanted is None:
                    # The level couldn't be read (still stuck): writing it now
                    # would overwrite whatever the user did in the mixer
                    # meanwhile, so the drag waits, unless it is too old.
                    if not self._drag_expired(at):
                        self._hold_drag(level)
                    return
                if self._volume_seq != seq:
                    # A newer drag arrived while the level was read: it is what the
                    # user wants now, so the old level is dropped unsent.
                    retry = False
                    continue
                if self._drag_expired(at):
                    # Reading the level took time too: the drag can go stale
                    # while it runs (AG17).
                    return
            retry = False
            try:
                result = await self.reader.volume(source, level)
            except Exception as exc:
                # A timeout or a failed operation says nothing about whether the
                # player has a volume: keep the slider (and the level it shows),
                # and try the requested level again on the next poll instead of
                # dropping the drag.
                log.debug("volume operation failed: %r", exc)
                self._hold_drag(level)
                return
            volume = P.clamp_volume(result)
            if volume is not None:
                volume = round(volume, 2)
            if volume != self._volume:
                self._volume = volume
                self._force_playback = True
                self._wake.set()
            # Drag events received during an operation collapse to the latest level.
            if self._volume_pending is None:
                return

    def _drag_expired(self, at: float) -> bool:
        """Whether the drag that arrived at `at` is too old to send any more: sent
        later it would undo a change the user made in the Windows mixer meanwhile
        (AG17). The drag's own arrival time counts, so a newer drag can't make an
        older level look fresh."""
        age = time.monotonic() - at
        if age <= VOLUME_PENDING_TTL_S:
            return False
        log.debug("dropping a volume drag %.0f s old: the player never took it", age)
        return True

    def _hold_drag(self, level: float | None) -> None:
        """Keep a drag the player couldn't take for the next poll."""
        if level is not None and self._volume_pending is None:
            self._volume_pending = level
            self._volume_pending_failed = True

    async def _drag_still_wanted(self, source: str) -> bool | None:
        """Whether a drag the last pass couldn't send should still be sent: False
        if the player's volume changed meanwhile, None when it couldn't be read
        (a failed read is no reason to write) (AG17)."""
        try:
            seen = P.clamp_volume(await self.reader.volume(source, None))
        except Exception as exc:  # still stuck: the drag waits for the next poll
            log.debug("could not read the volume before retrying a drag: %r", exc)
            return None
        if seen is None or self._volume is None:
            return True  # nothing to compare: send it
        seen = round(seen, 2)
        if abs(seen - self._volume) <= VOLUME_CHANGED_EPS:
            return True  # unchanged since the drag: it is still what the user wants
        log.info("the volume changed outside Afterglow (%.2f); dropping the waiting drag", seen)
        self._volume = seen
        self._force_playback = True
        self._wake.set()
        return False

    async def _control(self, action: str, pos: int | None) -> None:
        try:
            ok = await asyncio.wait_for(self.reader.control(action, pos), CONTROL_TIMEOUT_S)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # WinRT errors, timeouts: a control just didn't happen
            log.debug("control %s failed: %r", action, e)
            return
        if not ok:
            log.debug("control %s not accepted by the player", action)
            return
        log.debug("control %s%s", action, f" to {pos} ms" if pos is not None else "")
        # Poll fast for a moment and push a fresh playback at once.
        self._fast_poll_until = now_ms() + FAST_POLL_WINDOW_MS
        self._force_playback = True
        self._wake.set()

    # -- main loops ----------------------------------------------------------
    async def run(self) -> None:
        try:
            await asyncio.gather(self._media_loop(), self._monitor_loop())
        finally:
            self._cancel_lyrics()
            self._cancel_motion()
            self._set_volume_source("")
            self._cancel_art()
            for task in list(self._control_tasks) + list(self._bg_tasks):
                task.cancel()
            for finder in (self._motion_finder, self._cover_finder):
                if finder is not None:
                    with contextlib.suppress(Exception):
                        await finder.aclose()

    async def _media_loop(self) -> None:
        while True:
            try:
                await self.poll_media()
                await self.maybe_send_status(now_ms())
            except asyncio.CancelledError:
                raise
            except Exception:  # keep running whatever the media session does
                log.exception("media poll failed")
                await asyncio.sleep(1)
            fast = now_ms() < self._fast_poll_until
            try:
                await asyncio.wait_for(self._wake.wait(), FAST_POLL_INTERVAL_S if fast else POLL_INTERVAL_S)
            except asyncio.TimeoutError:
                pass
            self._wake.clear()

    async def _monitor_loop(self) -> None:
        while True:
            try:
                detected = await asyncio.to_thread(plat.detect_monitors)
                await self.sync_monitors(detected)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("monitor detection failed")
            await asyncio.sleep(MONITOR_INTERVAL_S)

    async def sync_monitors(self, detected: list[dict[str, Any]]) -> None:
        """Pick up config.json edits and monitor changes; broadcast if any."""
        # Record the mtime BEFORE reading the file. If another program (the
        # Electron hotkeys) writes while we reload, the next pass sees a
        # newer mtime and reloads again instead of missing that write.
        mtime = self._mtime()
        config_changed = mtime != self._config_mtime
        old_settings = self._settings_msg()
        if config_changed:
            self._config_mtime = mtime
            await asyncio.to_thread(self.config.reload)
            await self._config_adopted(old_settings)
            old_settings = self._settings_msg()
        unsaved = bool(self.config.unsaved_monitors)
        if detected != self.monitors or config_changed or unsaved:
            before = self._monitors_msg()
            known = set(self.config.data["monitors"])
            if unsaved or any(m["id"] not in known for m in detected):
                # Our own write; the next pass re-reads it once, harmlessly.
                old = self.config.data
                await asyncio.to_thread(self.config.register_monitors, detected)
                # A file that could not be read until now brings its own settings along.
                if {**self.config.data, "monitors": None} != {**old, "monitors": None}:
                    await self._config_adopted(old_settings)
            if detected != self.monitors:
                log.info("monitors: %s", ", ".join(
                    f"{m['name']} {m['width']}x{m['height']} @{m['x']},{m['y']}" for m in detected))
            changed = detected != self.monitors or config_changed
            self.monitors = detected
            if changed or self._monitors_msg() != before:  # not on every retry of a save
                await self._broadcast(self._monitors_msg(), None)

    async def _config_adopted(self, old_settings: dict[str, Any]) -> None:
        for listener in self._config_listeners:
            try:
                listener()
            except Exception:
                log.exception("config listener failed")
        if self._settings_msg() != old_settings:
            await self._broadcast(self._settings_msg(), None)

    def _mtime(self) -> float:
        try:
            return self.config.path.stat().st_mtime
        except OSError:
            return 0.0

    def _monitors_msg(self) -> dict[str, Any]:
        cfg = self.config.data
        all_on = cfg["all_monitors_enabled"]
        out = []
        for m in self.monitors:
            entry = cfg["monitors"].get(m["id"], {})
            view = entry.get("view", "off")
            enabled = entry.get("enabled", True)
            out.append({**m, "view": view, "enabled": enabled,
                        "active": all_on and enabled and view != "off"})
        return P.monitors_msg(all_on, out)

    # -- media ---------------------------------------------------------------
    async def poll_media(self) -> None:
        try:
            snap = await self.reader.read()
        except MediaReadError as e:
            if self.karaoke is not None:
                await self.karaoke.media(None, permission_denied=getattr(self.reader, "permission_denied", False))
            # The player couldn't be read this time (its AppleScript timed out,
            # say): that is not "nothing playing", so keep what is shown. A
            # player that keeps failing is cleared after a while instead of
            # showing the same song as playing forever (AG19).
            now = now_ms()
            if self._read_failed_since is None:
                self._read_failed_since = now
            log.debug("media read failed: %s", e)
            if self.track is not None and now - self._read_failed_since >= READ_FAILURE_GRACE_MS:
                log.warning("the player hasn't answered for %.0f s; clearing the song",
                            (now - self._read_failed_since) / 1000)
                await self._clear_track(now)
            return
        self._read_failed_since = None
        now = now_ms()
        jump = self.wall_watch.check()
        if jump:
            log.info("the PC's clock jumped %+d ms", jump)
            self.clock.shift_time(jump)
            self._shift_deadlines(jump)
            # Views re-anchor on the new clock at once. Their Date.now() jumped
            # too, so after a jump ahead the next message moves their position
            # back: a "seek", or the client's guard would hold it there.
            self._force_playback = True
            self._jump_reason = "seek" if jump > SEEK_REPORT_MS else "adjust"
        if snap is None:
            if self.karaoke is not None:
                await self.karaoke.media(None, permission_denied=getattr(self.reader, "permission_denied", False))
            volume_changed = self._set_volume_source("")
            if self._nothing_since is None:
                self._nothing_since = now
            if self.track is not None and now - self._nothing_since >= NOTHING_PLAYING_GRACE_MS:
                log.info("nothing playing")
                await self._clear_track(now)
            elif volume_changed and self._track_announced and self.track is not None:
                await self._send_playback(now)
            return
        self._nothing_since = None
        volume_changed = self._set_volume_source(snap.source_app)
        monotonic_now = time.monotonic()
        if (self._volume_source and callable(getattr(self.reader, "volume", None))
                and (self._volume_task is None or self._volume_task.done())
                and monotonic_now - self._volume_at >= VOLUME_POLL_INTERVAL_S):
            self._volume_at = monotonic_now
            self._start_volume_job()
        controls = (dict(snap.controls), snap.shuffle, snap.repeat)
        controls_changed = volume_changed or controls != (self._controls, self._shuffle, self._repeat)
        self._controls, self._shuffle, self._repeat = controls
        if snap.source_app != self._source_app:
            self._source_app = snap.source_app
            # Named, so the clock reads a known player (Apple Music) right
            # from the first report instead of learning it at a track start.
            self.clock.forget_player(snap.source_app)

        artist, album = split_artist_album(snap.artist, snap.album)
        tid = track_id(snap.title, artist, album)
        karaoke_track = tid if snap.playing and snap.source_app == "com.apple.Music" else None
        if self.karaoke is not None:
            await self.karaoke.media(karaoke_track)

        if self.track is None or tid != self.track.id:
            gone, self._gone = self._gone, None
            # (Back paused: it stopped somewhere in the gap; start over from the report.)
            same_song = (self.track is None and gone is not None and gone[0] == tid and snap.playing
                         and 0 <= now - gone[1] <= SAME_SONG_RETURN_MS)
            await self._new_track(snap, tid, artist, album, now, keep_clock=same_song)
            return

        meta_changed = False
        accepted, duration = self._accept_duration(snap.duration_ms, now)
        if accepted and duration != self.track.duration_ms:
            log.info("duration update: %s -> %s", self.track.duration_ms, duration)
            self.track.duration_ms = duration
            self.clock.duration_ms = duration
            meta_changed = True
            if not self._lyrics_waiting and self._lyrics_duration_until is None:
                self._lyrics_duration_changed()
            self._cover_duration_changed()
        if accepted and self._lyrics_waiting:
            self._lyrics_waiting = False
            if self._lyrics_task is None:
                self._start_lyrics()
            self._start_motion()
        if (self._lyrics_duration_until is not None
                and (self.track.duration_ms is not None or now >= self._lyrics_duration_until)):
            self._start_lyrics()
        if now >= self._next_art_check_ms or self._holding_art():
            self._start_art_check(snap, now)
        if meta_changed:
            await self._broadcast(P.track_msg(self.track), None)

        upd = self.clock.update(snap.position_ms, self.wall_watch.stamp(snap.position_ms, snap.updated_at_ms),
                                snap.playing, now,
                                slack_ms=snap.position_slack_ms)
        if self.karaoke is not None and karaoke_track is not None and upd.reason == "seek":
            await self.karaoke.media(karaoke_track, restart=True)
        if upd.new_sample:
            await self._broadcast(P.debug_msg(
                source_app=snap.source_app,
                playing=snap.playing,
                reported_pos_ms=snap.position_ms,
                reported_age_ms=now - snap.updated_at_ms,
                reported_live_ms=upd.reported_live_ms,
                predicted_ms=upd.predicted_ms,
                drift_ms=upd.drift_ms,
                event=upd.reason,
                seek_threshold_ms=self.clock.tolerance_ms,
                at_ms=now,
            ), "debug")
            log.debug("sample drift=%+dms event=%s", upd.drift_ms, upd.reason or "-")
        if upd.changed and upd.reason != "adjust":
            log.info("%s at %.1fs (drift %+dms)", upd.reason, self.clock.position(now) / 1000, upd.drift_ms)
        if (upd.changed or controls_changed or self._force_playback
                or now - self._last_playback_sent_ms >= HEARTBEAT_MS):
            # Heartbeats and control-forced sends carry no reason.
            await self._send_playback(now, upd.reason if upd.changed else "")

    async def _clear_track(self, now: int) -> None:
        """Nothing is playing any more (or the player stopped answering): drop
        the song and tell the clients."""
        assert self.track is not None
        self._gone = (self.track.id, now)
        self.track = None
        self._art_hash = None
        self._stale_art, self._art_held = {}, False
        self._cancel_art()
        self._cancel_lyrics()
        self._cancel_motion()
        self.lyrics = P.Lyrics(track_id=None, status="not_found")
        self._held_duration = None
        self._lyrics_waiting = False
        self._controls, self._shuffle, self._repeat = no_controls(), None, None
        # The clock is left as it is (views see no track): if the same song
        # comes back soon, it carries on from its estimate.
        await self._send_track_change(now)

    def _accept_duration(self, reported: int | None, now: int) -> tuple[bool, int | None]:
        """(accepted, duration) for the current track's reported duration.
        Not accepted while it is still the previous track's value within
        DURATION_HOLD_MS of the track change. Within that time a missing
        duration doesn't end the hold, and the old value isn't taken back
        after a new one arrived."""
        self._reported_duration = reported
        if self._held_duration is not None:
            if now < self._duration_hold_until:
                if reported is None or reported == self._held_duration:
                    return False, None
                return True, reported
            self._held_duration = None
        return True, reported

    async def _new_track(self, snap: MediaSnapshot, tid: str, artist: str, album: str, now: int,
                         keep_clock: bool = False) -> None:
        """`keep_clock`: the same song back shortly after "nothing playing":
        the playback clock carries on from its estimate (fed this report)."""
        # The previous track's last reported duration (none after "nothing playing").
        prev_duration = self._reported_duration if self.track is not None else None
        first_seen = self.track is None  # Afterglow just started, or after "nothing playing"
        self._reported_duration = snap.duration_ms
        duration = snap.duration_ms
        self._held_duration = None
        if duration is not None and duration == prev_duration:
            # Probably still the previous track's length: wait for the real one.
            self._held_duration = duration
            self._duration_hold_until = now + DURATION_HOLD_MS
            duration = None
            log.debug("duration %s held: same as the previous track's", snap.duration_ms)
        self._lyrics_waiting = self._held_duration is not None
        self._note_stale_art(album)
        self.track = P.Track(
            id=tid, title=snap.title.strip(), artist=artist, album=album,
            duration_ms=duration, art_url=None, color=FALLBACK_COLOR,
            palette=[FALLBACK_COLOR] * 3, source_app=snap.source_app,
        )
        self._art_hash = None
        self._cancel_art()
        self._track_started_ms = now
        self.clock.duration_ms = duration
        stamp = self.wall_watch.stamp(snap.position_ms, snap.updated_at_ms)
        if keep_clock:
            log.info("same song back after a gap: keeping the playback clock")
            self.clock.update(snap.position_ms, stamp, snap.playing, now, slack_ms=snap.position_slack_ms)
        else:
            self.clock.reset(snap.position_ms, stamp, snap.playing, now, slack_ms=snap.position_slack_ms,
                             first_seen=first_seen)
        self._cancel_lyrics()
        if snap.duration_ms is None:
            # A fresh report may supply the length needed to match the recording.
            self._lyrics_duration_until = now + LYRICS_DURATION_WAIT_MS
        self._cancel_motion()
        self.lyrics = P.Lyrics(track_id=tid, status="loading")
        self._lyrics_matched_duration_ms = None
        # The cover, in the background. A fast read lands in the track message
        # below; a slow one is announced on its own when it arrives.
        self._track_announced = False
        self._start_art_check(snap, now)
        await self._inline_art_wait(tid)
        if self.track is None or self.track.id != tid:
            return
        log.info("track: %s — %s — %s [%s]", self.track.title, artist, album, snap.source_app)
        self._track_announced = True  # set first: the art may land during the sends
        await self._send_track_change(now)
        # Started after `loading` is out, so a cached result can't overtake it.
        if (self.track is not None and self.track.id == tid and self._lyrics_task is None
                and not self._lyrics_waiting):
            if self._lyrics_duration_until is None:
                self._start_lyrics()
            self._start_motion()

    # -- lyrics --------------------------------------------------------------
    def _start_lyrics(self, refresh: bool = False) -> None:
        """Look up the current track's lyrics in the background."""
        assert self.track is not None
        self._cancel_lyrics()
        gen = self._lyrics_gen
        t = self.track
        self._lyrics_requested_duration_ms = t.duration_ms
        self._lyrics_task = asyncio.create_task(
            self._lyrics_job(gen, t.id, t.title, t.artist, t.album, t.duration_ms, refresh,
                             self.config.lyrics_kpoe, self.config.lyrics_netease),
            name="afterglow-lyrics")

    def _cancel_lyrics(self) -> None:
        """Clear the duration wait and stop any running lookup."""
        self._lyrics_duration_until = None
        self._lyrics_gen += 1
        for task in (self._lyrics_task, self._word_task):
            if task is not None and not task.done() and task is not asyncio.current_task():
                task.cancel()
        self._lyrics_task = self._word_task = None

    def _should_retry_lyrics(self, duration_ms: int | None) -> bool:
        # If a rematch failed, keep the displayed lyrics and wait for a
        # materially different duration before asking the providers again.
        return (self.lyrics.status != "synced"
                or (_lyrics_length_changed(self._lyrics_matched_duration_ms, duration_ms)
                    and _lyrics_length_changed(self._lyrics_requested_duration_ms, duration_ms)))

    def _lyrics_duration_changed(self) -> None:
        """Try again if the previous lookup missed or may have matched another recording."""
        if self._lyrics_task is not None or self.track is None:
            return
        if self._should_retry_lyrics(self.track.duration_ms):
            log.info("duration changed; looking up lyrics again")
            self._start_lyrics(refresh=True)

    async def _lyrics_job(self, gen: int, tid: str, title: str, artist: str, album: str,
                          duration_ms: int | None, refresh: bool, lyrics_kpoe: bool = False,
                          lyrics_netease: bool = False) -> None:
        try:
            result = await self._fetch_lyrics(title, artist, album, duration_ms,
                                              cache_dir=self.lyrics_dir, refresh=refresh,
                                              lyrics_kpoe=lyrics_kpoe,
                                              lyrics_netease=lyrics_netease)
            lyrics = _to_lyrics(tid, result)
        except asyncio.CancelledError:
            raise
        except Exception:  # fetch_lyrics shouldn't raise; never let lyrics break the engine
            log.exception("lyrics lookup failed")
            lyrics = P.Lyrics(track_id=tid, status="not_found")
        if gen != self._lyrics_gen or self.track is None or self.track.id != tid:
            log.debug("dropping stale lyrics for %s", tid)
            return
        self._lyrics_task = None
        rank = LYRICS_RANK[lyrics.status]
        old_rank = LYRICS_RANK[self.lyrics.status]
        rematched = _lyrics_length_changed(self._lyrics_matched_duration_ms, duration_ms)
        if refresh and (rank < old_rank or (rank == old_rank and not rematched)):
            log.info("lyrics re-check: still %s", self.lyrics.status)
        else:
            changed = lyrics != self.lyrics
            self.lyrics = lyrics
            self._lyrics_matched_duration_ms = duration_ms
            if changed:
                log.info("lyrics: %s%s%s%s", lyrics.status,
                         f" ({len(lyrics.lines)} lines)" if lyrics.lines else "",
                         ", word-synced" if lyrics.word_synced else "",
                         f", from {lyrics.source}" if lyrics.source else "")
                await self._broadcast(P.lyrics_msg(lyrics), None)
            if (lyrics.status == "synced" and not lyrics.word_synced
                    and self._recheck_words is not None and self._word_task is None
                    and gen == self._lyrics_gen):
                self._word_task = asyncio.create_task(
                    self._word_recheck_job(gen, tid, title, artist, album, duration_ms,
                                           lyrics_kpoe, lyrics_netease),
                    name="afterglow-lyrics-words")
        # The duration may have arrived during the lookup or its broadcast.
        if (gen == self._lyrics_gen and self.track is not None and self.track.id == tid
                and self.track.duration_ms != duration_ms and self._lyrics_task is None
                and self._should_retry_lyrics(self.track.duration_ms)):
            log.info("duration changed during lookup; looking up lyrics again")
            self._start_lyrics(refresh=True)

    async def _word_recheck_job(self, gen: int, tid: str, title: str, artist: str, album: str,
                                duration_ms: int | None, lyrics_kpoe: bool,
                                lyrics_netease: bool) -> None:
        """Swap line-synced lyrics for word-synced ones if a source has them now."""
        assert self._recheck_words is not None
        try:
            result = await self._recheck_words(title, artist, album, duration_ms,
                                               cache_dir=self.lyrics_dir,
                                               lyrics_kpoe=lyrics_kpoe,
                                               lyrics_netease=lyrics_netease)
        except asyncio.CancelledError:
            raise
        except Exception:  # never let the recheck break the engine
            log.exception("lyrics word recheck failed")
            result = None
        if gen != self._lyrics_gen or self.track is None or self.track.id != tid:
            return
        self._word_task = None
        if result is None:
            return
        lyrics = _to_lyrics(tid, result)
        if lyrics.status != "synced" or not lyrics.word_synced or self.lyrics.word_synced:
            return
        self.lyrics = lyrics
        log.info("lyrics: now word-synced (%d lines), from %s", len(lyrics.lines), lyrics.source)
        await self._broadcast(P.lyrics_msg(lyrics), None)

    # -- motion artwork (unofficial, optional) -----------------------------------
    async def _default_motion_fetch(self, title: str, artist: str, album: str,
                                    duration_ms: int | None) -> Any:
        return await self._motion().find_motion(title, artist, album, duration_ms)

    def _motion(self) -> Any:
        if self._motion_finder is None:
            from .motion_art import MotionFinder
            self._motion_finder = MotionFinder(self.motion_dir)
        return self._motion_finder

    def motion_file(self, name: str) -> Path | None:
        """A cached motion artwork file to serve, or None (setting off, not a
        plain file name listed in the cache index, or missing)."""
        if not self.config.motion_artwork:
            return None
        try:
            return self._motion().file_path(name)
        except Exception:
            log.exception("motion artwork: cache lookup failed")
            return None

    def _start_motion(self) -> None:
        """Look up the current track's motion artwork in the background, if
        the setting is on. The result is sent as a fresh `track` message."""
        if not self.config.motion_artwork or self.track is None:
            return
        self._cancel_motion()
        t = self.track
        self._motion_task = asyncio.create_task(
            self._motion_job(self._motion_gen, t.id, t.title, t.artist, t.album, t.duration_ms),
            name="afterglow-motion")

    def _cancel_motion(self) -> None:
        self._motion_gen += 1
        task, self._motion_task = self._motion_task, None
        if task is not None and not task.done() and task is not asyncio.current_task():
            task.cancel()

    async def _motion_job(self, gen: int, tid: str, title: str, artist: str, album: str,
                          duration_ms: int | None) -> None:
        try:
            art = await self._fetch_motion(title, artist, album, duration_ms)
        except asyncio.CancelledError:
            raise
        except Exception:  # find_motion shouldn't raise; never let it break the engine
            log.exception("motion artwork lookup failed")
            art = None
        if (gen != self._motion_gen or self.track is None or self.track.id != tid
                or not self.config.motion_artwork):
            log.debug("dropping stale motion artwork for %s", tid)
            return
        self._motion_task = None
        square, tall = getattr(art, "square", None), getattr(art, "tall", None)
        if not square and not tall:
            return
        self.track.motion = {"square": f"/motion/{square}" if square else None,
                             "tall": f"/motion/{tall}" if tall else None}
        await self._broadcast(P.track_msg(self.track), None)

    def _motion_setting_changed(self) -> None:
        """Config listener: start a lookup when turned on; when turned off,
        stop and send the track again without `motion`."""
        on = self.config.motion_artwork
        if on == self._motion_on:
            return
        self._motion_on = on
        log.info("motion artwork (unofficial): %s", "on" if on else "off")
        if on:
            if self.track is not None and not self._lyrics_waiting:
                self._start_motion()
            return
        self._cancel_motion()
        resend = False
        if self._cover_task is not None:
            # It may be asking the catalog through motion artwork's token: stop
            # it; the next art check looks the cover up without the catalog.
            # If it had already set the cover and was only sending it, send again.
            self._cover_task.cancel()
            self._cover_task = None
            resend = self._art_source == "online" and self._track_announced
        if self.track is not None and self.track.motion:
            self.track.motion = None
            resend = True
        if self.track is not None and resend:
            task = asyncio.get_running_loop().create_task(self._broadcast(P.track_msg(self.track), None))
            self._bg_tasks.add(task)
            task.add_done_callback(self._bg_tasks.discard)

    async def _send_track_change(self, now: int) -> None:
        await self._broadcast(P.track_msg(self.track), None)
        await self._broadcast(P.lyrics_msg(self.lyrics), None)
        await self._send_playback(now)

    def _shift_deadlines(self, jump: int) -> None:
        """The PC's clock jumped: keep the poll loop's own timers (all on the
        wall clock) running as if it hadn't."""
        for name in ("_track_started_ms", "_next_art_check_ms", "_last_playback_sent_ms", "_duration_hold_until", "_fast_poll_until",
                     "_last_status_sent_ms"):
            setattr(self, name, getattr(self, name) + jump)
        if self._lyrics_duration_until is not None:
            self._lyrics_duration_until += jump
        if self._nothing_since is not None:
            self._nothing_since += jump
        if self._gone is not None:
            self._gone = (self._gone[0], self._gone[1] + jump)

    async def _send_playback(self, now: int, reason: str = "") -> None:
        """`reason`: the clock's label for the change ("play", "pause",
        "seek", "adjust"); "" for heartbeats, track changes and forced sends."""
        self._last_playback_sent_ms = now
        self._force_playback = False
        if self._jump_reason == "seek" and reason in ("", "adjust"):
            reason = "seek"
        reason, self._jump_reason = reason or self._jump_reason, ""
        self._notify_lights()
        await self._broadcast(self._playback(now, reason), None)

    def _notify_lights(self) -> None:
        if self.lights_playback is not None:
            t = self.track
            self.lights_playback(
                Playback(t.id, self.clock.playing, t.color, tuple(t.palette),
                         tuple(t.lamp_colors or ())) if t else None)

    # -- album art -----------------------------------------------------------
    def _start_art_check(self, snap: MediaSnapshot, now: int, keep_schedule: bool = False) -> None:
        """Check the cover in the background (one check at a time)."""
        if self.track is None or (self._art_task is not None and not self._art_task.done()):
            return
        if self._art_final_for == self.track.id and not self._late_retry_due():
            return  # the player has no cover for this song, and won't add one
        if not keep_schedule:
            fast = now - self._track_started_ms < ART_FAST_WINDOW_MS
            self._next_art_check_ms = now + (ART_FAST_INTERVAL_MS if fast else ART_SLOW_INTERVAL_MS)
        self._art_task = asyncio.get_running_loop().create_task(self._art_job(snap, self.track.id))

    def _late_retry_due(self) -> bool:
        """Whether the one late cover read after a confirmed miss is due now
        (streaming covers turn up late). Taken once (AG56)."""
        if self._art_late_for is None or time.monotonic() < self._art_late_at:
            return False
        self._art_late_at = float("inf")  # used: one late retry per song
        return True

    def _note_stale_art(self, album: str) -> None:
        """At a track change to `album`: remember the player's covers that may
        still be showing in its media controls (the previous song's, or, if
        the player never gave it one and it was still within its hold, the
        ones it was holding back), except those of the same album. An online
        cover (coverlookup.py) never comes from the player, so it is not one
        of them and doesn't push out the covers held back before it."""
        prev = self.track
        stale: dict[str, str] = {}
        if prev is not None and self._player_art_hash is not None:
            stale = {self._player_art_hash: prev.album}
        elif prev is not None and time.monotonic() < self._stale_art_until:
            stale = dict(self._stale_art)
        key = album.strip().casefold()
        self._stale_art = {h: a for h, a in stale.items()
                           if not key or a.strip().casefold() != key}
        self._stale_art_until = time.monotonic() + ART_STALE_HOLD_MS / 1000
        self._art_held = False

    def _holding_art(self) -> bool:
        """A cover read was held back as stale and the hold is still on."""
        return self._art_held and time.monotonic() < self._stale_art_until

    async def _inline_art_wait(self, tid: str) -> None:
        """Wait up to ART_INLINE_WAIT_S for the new track's cover (never
        cancels the read). A stale read is retried with fresh media properties
        meanwhile; a read showing another song stops the retries (the next
        poll handles that change)."""
        deadline = time.monotonic() + ART_INLINE_WAIT_S
        while (task := self._art_task) is not None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            await asyncio.wait({task}, timeout=remaining)
            if not task.done() or not self._holding_art():
                return
            await asyncio.sleep(min(ART_STALE_RETRY_S, max(0.0, deadline - time.monotonic())))
            if time.monotonic() >= deadline:
                return
            try:
                fresh = await asyncio.wait_for(self.reader.read(), deadline - time.monotonic())
            except asyncio.TimeoutError:
                return
            except MediaReadError:
                return
            if fresh is None or self.track is None or self.track.id != tid:
                return
            artist, album = split_artist_album(fresh.artist, fresh.album)
            if track_id(fresh.title, artist, album) != tid:
                return
            self._start_art_check(fresh, now_ms(), keep_schedule=True)

    def _cancel_art(self) -> None:
        """Stop the cover reads and lookups (at a track change, "nothing
        playing" and shutdown); the next track starts afresh."""
        if self._art_task is not None:
            self._art_task.cancel()
            self._art_task = None
        if self._cover_task is not None:
            self._cover_task.cancel()
            self._cover_task = None
        self._art_source = None
        self._player_art_hash = None
        self._art_none_logged = False
        self._art_final_for = None
        self._art_late_for = None
        self._art_late_at = 0.0

    async def _art_job(self, snap: MediaSnapshot, tid: str) -> None:
        try:
            if await self._refresh_art(snap, tid) and self._track_announced:
                assert self.track is not None
                self._notify_lights()
                await self._broadcast(P.track_msg(self.track), None)
        except asyncio.CancelledError:
            raise
        except Exception:  # never lose the poll loop over album art
            log.exception("album art read failed")

    async def _refresh_art(self, snap: MediaSnapshot, tid: str) -> bool:
        """Re-read the cover; if it changed (and the track is still `tid`),
        update art_url and colors."""
        try:
            data = await asyncio.wait_for(self.reader.read_thumbnail(snap.thumbnail), ART_READ_TIMEOUT_S)
        except asyncio.TimeoutError:
            log.debug("album art read timed out after %.1f s", ART_READ_TIMEOUT_S)
            return False  # not a miss: the next check reads again
        except MediaReadError as e:
            log.debug("album art read failed: %s", e)
            return False  # not a miss either (the song changed, or the read failed)
        if self.track is None or self.track.id != tid:
            return False
        if not data:
            if getattr(self.reader, "art_missing_is_final", False):
                # This reader never has a cover for this song (Music's "no
                # artwork" for a streamed song lasts): ask it on the usual
                # checks no more (AG56) — but a streaming cover can turn up
                # later, so one late read is still made.
                self._art_final_for = tid
                if self._art_late_for != tid:
                    self._art_late_for = tid
                    self._art_late_at = time.monotonic() + ART_LATE_RETRY_S
            self._player_gave_no_art(tid)
            return False
        digest = hashlib.sha1(data).hexdigest()[:12]
        if digest == self._art_hash:
            self._art_held = False
            return False
        if digest in self._stale_art and time.monotonic() < self._stale_art_until:
            # Probably still the previous song's cover: not published; the
            # next poll (or the track change's inline wait) reads again.
            if not self._art_held:
                log.debug("album art %s looks like the previous song's; holding it back", digest)
            self._art_held = True
            return False
        self._art_held = False
        try:
            stored, color, palette, palette_sides, lamp_colors = await asyncio.to_thread(
                self._store_art, data, digest)
        except Exception:
            log.exception("could not process album art")
            return False
        if self.track is None or self.track.id != tid:  # the song changed meanwhile
            return False
        first = self._art_hash is None
        if self._art_source == "online":
            log.info("album art: the player's own cover arrived for %s; using it", self.track.title)
            first = True
        elif self._art_none_logged and first:
            log.info("album art: the player's cover arrived for %s", self.track.title)
        if self._cover_task is not None:  # the player's cover always wins
            self._cover_task.cancel()
            self._cover_task = None
        self._art_source = "player"
        self._art_hash = self._player_art_hash = digest
        self.track.art_url = f"/art/{digest}.jpg" if stored else None
        self.track.color = color
        self.track.palette = palette
        self.track.palette_sides = palette_sides
        self.track.lamp_colors = lamp_colors
        if not first:
            log.info("album art changed; color now %s", color)
        return True

    # -- the online cover, when the player has none ----------------------------
    async def _default_cover_fetch(self, key: str, title: str, artist: str, album: str,
                                   duration_ms: int | None) -> bytes | None:
        if self._cover_finder is None:
            from .coverlookup import CoverFinder
            self._cover_finder = CoverFinder(catalog=self._catalog_songs)
        return await self._cover_finder.find(key, title, artist, album, duration_ms)

    async def _catalog_songs(self, title: str, artist: str, album: str,
                             duration_ms: int | None) -> list[dict[str, Any]] | None:
        """The cover lookup's second source: Apple Music's catalog, through the
        motion artwork module's web player token. Only while that (unofficial)
        setting is on; None means "can't ask", and the lookup goes on without it."""
        if not self.config.motion_artwork:
            return None
        songs = await self._motion().catalog_songs(title, artist, album, duration_ms)
        return songs if self.config.motion_artwork else None  # switched off meanwhile

    def _player_gave_no_art(self, tid: str) -> None:
        """The player has no cover for the current track `tid`: log it once,
        and look one up online unless the player's own cover is showing, a
        lookup is running, or the reader's wait since the track start isn't
        over (the next art check tries again)."""
        t = self.track
        if t is None or t.id != tid or self._art_source == "player":
            return
        if not self._art_none_logged:
            self._art_none_logged = True
            log.info("album art: no artwork from the player for %s — %s", t.title, t.artist)
        if self._art_source == "online" or (self._cover_task is not None and not self._cover_task.done()):
            return
        wait = getattr(self.reader, "art_fallback_wait_ms", ART_FALLBACK_WAIT_MS)
        if not isinstance(wait, (int, float)):
            wait = ART_FALLBACK_WAIT_MS
        if now_ms() - self._track_started_ms < wait:
            return
        if time.monotonic() < self._cover_retry.get(self._cover_key(t), 0.0):
            return
        if self._lyrics_waiting:
            # The reported duration is still the previous song's (held): a lookup
            # now could match the wrong recording. Asked once it is settled.
            return
        self._cover_task = asyncio.get_running_loop().create_task(
            self._cover_job(tid, t.title, t.artist, t.album, t.duration_ms))

    @staticmethod
    def _cover_key(t: P.Track) -> str:
        return f"{t.id}|{t.duration_ms}"

    def _cover_duration_changed(self) -> None:
        """The current track's duration changed: an online cover (or a running
        lookup) was matched on the old one, so look it up again (cached by
        track and duration). The cover on show stays until a new one is found."""
        if self._cover_task is not None:
            self._cover_task.cancel()
            self._cover_task = None
        if self._art_source == "online":
            self._art_source = None

    async def _cover_job(self, tid: str, title: str, artist: str, album: str,
                         duration_ms: int | None) -> None:
        try:
            key = f"{tid}|{duration_ms}"
            data = await self._fetch_cover(key, title, artist, album, duration_ms)
            if not data:
                # The finder remembers the miss whether or not the song is still
                # on, so the retry time is kept for this song either way.
                now = time.monotonic()
                self._cover_retry = {k: t for k, t in self._cover_retry.items() if t > now}
                self._cover_retry[key] = now + ART_ONLINE_RETRY_MS / 1000
            if not self._online_cover_wanted(tid):
                return
            if not data:
                log.info("album art: no cover online either for %s — %s (asked again later)", title, artist)
                return
            digest = hashlib.sha1(data).hexdigest()[:12]
            if digest == self._art_hash:  # looked up again (new duration): the same picture
                self._art_source = "online"
                return
            if digest in self._stale_art and time.monotonic() < self._stale_art_until:
                log.info("album art: the online cover for %s looks like the previous song's; not used", title)
                return
            stored, color, palette, palette_sides, lamp_colors = await asyncio.to_thread(
                self._store_art, data, digest)
            if not self._online_cover_wanted(tid):  # the song changed, or the player's cover came
                return
            assert self.track is not None
            self._art_source = "online"
            self._art_hash = digest
            self.track.art_url = f"/art/{digest}.jpg" if stored else None
            self.track.color = color
            self.track.palette = palette
            self.track.palette_sides = palette_sides
            self.track.lamp_colors = lamp_colors
            log.info("album art: using the online cover for %s — %s", title, artist)
            if self._track_announced:
                self._notify_lights()
                await self._broadcast(P.track_msg(self.track), None)
        except asyncio.CancelledError:
            raise
        except Exception:  # never lose the poll loop over album art
            log.exception("online album art failed")

    def _online_cover_wanted(self, tid: str) -> bool:
        """Still the same song, and no cover from the player meanwhile."""
        return self.track is not None and self.track.id == tid and self._art_source is None

    def _store_art(self, data: bytes, digest: str) -> tuple[
            bool, str, list[str], dict[str, list[str]] | None, list[tuple[str, float]] | None]:
        """(stored in the art cache, color, palette, palette_sides, lamp_colors). Without a
        usable art cache the colors are still taken from the cover."""
        if not self._art_cache_ok:
            return (False, *extract_cover_details(data))
        path = self.art_dir / f"{digest}.jpg"
        try:
            cached = path.stat().st_size > 0
        except OSError:
            cached = False
        if cached:
            # Mark it recently used, so _prune_art never removes a cover on show.
            with contextlib.suppress(OSError):
                os.utime(path)
        else:
            img = Image.open(io.BytesIO(data)).convert("RGB")
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=92)
            # The player's and the online cover jobs may store at once, and a
            # cancelled job's worker thread runs on: each write goes to its own
            # temporary file and lands whole (os.replace), so a late or second
            # write of the same picture is harmless. Landing a file and pruning
            # share one lock: on Windows, replacing a cover that another job's
            # prune is deleting at that moment fails with "access denied".
            fd, tmp_name = tempfile.mkstemp(prefix=f"{digest}.", suffix=".tmp", dir=self.art_dir)
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(buf.getvalue())
                with self._art_lock:
                    try:
                        os.replace(tmp_name, path)
                    except PermissionError:
                        # Windows: the identical file is there and open (being
                        # served); it is the same picture, so use that one.
                        if not path.is_file():
                            raise
                    self._prune_art()
            finally:
                with contextlib.suppress(OSError):
                    os.unlink(tmp_name)
        return (True, *extract_cover_details(data))

    def _prune_art(self) -> None:
        files = sorted(self.art_dir.glob("*.jpg"), key=lambda p: p.stat().st_mtime)
        for old in files[:-ART_CACHE_KEEP]:
            try:
                old.unlink()
            except OSError:
                pass


def _to_lyrics(tid: str, result: Any) -> P.Lyrics:
    """A fetcher result (lyrics.LyricsResult) as the protocol's Lyrics."""
    status = getattr(result, "status", "not_found")
    source = getattr(result, "source", None)
    source = source if isinstance(source, str) and source else None
    if status == "synced":
        lines = [_to_line(ln) for ln in result.lines]
        word_synced = bool(getattr(result, "word_synced", False)) and any(ln.words for ln in lines)
        tlang = getattr(result, "translation_lang", None)
        rlang = getattr(result, "roman_lang", None)
        return P.Lyrics(
            track_id=tid,
            status="synced",
            lines=lines,
            word_synced=word_synced,
            source=source,
            translation_lang=tlang if isinstance(tlang, str) and tlang else None,
            roman_lang=rlang if isinstance(rlang, str) and rlang else None,
        )
    if status == "plain" and isinstance(result.plain, str):
        return P.Lyrics(track_id=tid, status="plain", plain=result.plain, source=source)
    if status == "instrumental":
        return P.Lyrics(track_id=tid, status="instrumental", source=source)
    return P.Lyrics(track_id=tid, status="not_found")


def _to_line(ln: dict[str, Any]) -> P.LyricLine:
    """One fetcher line; `words`, `sung_end_ms`, `translation`, `roman`, `singer`, `bg` are passed through when present."""
    words = None
    if ln.get("words"):
        words = [
            P.LyricWord(
                str(w["text"]),
                int(w["start_ms"]),
                int(w["end_ms"]),
                roman=str(w["roman"]) if isinstance(w.get("roman"), str) and w["roman"] else None,
            )
            for w in ln["words"]
        ]
    sung = ln.get("sung_end_ms")
    tr = ln.get("translation")
    ro = ln.get("roman")
    return P.LyricLine(
        int(ln["start_ms"]),
        int(ln["end_ms"]),
        str(ln["text"]),
        words=words,
        sung_end_ms=None if sung is None else int(sung),
        translation=str(tr) if isinstance(tr, str) and tr else None,
        roman=str(ro) if isinstance(ro, str) and ro else None,
        singer=_singer(ln.get("singer")),
        bg=_bg(ln.get("bg")),
    )


def _singer(value: Any) -> int | None:
    """0 (group), 1 or 2; anything else is dropped."""
    return value if type(value) is int and value in (0, 1, 2) else None


def _bg(value: Any) -> dict[str, Any] | None:
    """Backing vocals `{text, start_ms, end_ms, words?}`; malformed data is dropped."""
    if not isinstance(value, dict) or not isinstance(value.get("text"), str) or not value["text"]:
        return None
    try:
        bg: dict[str, Any] = {
            "text": value["text"],
            "start_ms": int(value["start_ms"]),
            "end_ms": int(value["end_ms"]),
        }
        words = value.get("words")
        if words:
            bg["words"] = [
                {"text": str(w["text"]), "start_ms": int(w["start_ms"]), "end_ms": int(w["end_ms"])}
                for w in words
            ]
    except (KeyError, TypeError, ValueError):
        return None
    return bg
