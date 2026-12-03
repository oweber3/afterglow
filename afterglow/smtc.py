"""Read now-playing info from Windows' media controls (SMTC)."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
)
from winrt.windows.storage.streams import Buffer, InputStreamOptions

log = logging.getLogger(__name__)

APPLE_MUSIC_MARKER = "applemusic"
MAX_ART_BYTES = 20 * 1024 * 1024


@dataclass
class MediaSnapshot:
    source_app: str
    title: str
    artist: str
    album: str
    duration_ms: int | None
    position_ms: int
    updated_at_ms: int  # wall-clock ms when the session last reported position
    playing: bool
    thumbnail: Any  # IRandomAccessStreamReference or None


def _ms(td: Any) -> int:
    return int(td.total_seconds() * 1000)


def _epoch_ms(dt: Any, fallback: int) -> int:
    try:
        ms = int(dt.timestamp() * 1000)
    except (OverflowError, OSError, ValueError, AttributeError):
        return fallback
    # Unset WinRT DateTime is year 1601; treat anything absurd as "now".
    if ms < 1_000_000_000_000 or ms > fallback + 60_000:
        return fallback
    return ms


class MediaReader:
    def __init__(self) -> None:
        self._mgr: SessionManager | None = None

    async def start(self) -> None:
        self._mgr = await SessionManager.request_async()

    def _pick_session(self) -> Session | None:
        assert self._mgr is not None
        sessions = list(self._mgr.get_sessions())
        for s in sessions:
            if APPLE_MUSIC_MARKER in (s.source_app_user_model_id or "").lower():
                return s
        return self._mgr.get_current_session()

    async def read(self) -> MediaSnapshot | None:
        if self._mgr is None:
            await self.start()
        session = self._pick_session()
        if session is None:
            return None
        now = int(time.time() * 1000)
        props = await session.try_get_media_properties_async()
        timeline = session.get_timeline_properties()
        info = session.get_playback_info()
        if props is None or not (props.title or "").strip():
            return None
        duration = _ms(timeline.end_time) - _ms(timeline.start_time)
        return MediaSnapshot(
            source_app=session.source_app_user_model_id or "",
            title=props.title or "",
            artist=props.artist or "",
            album=props.album_title or "",
            duration_ms=duration if duration > 0 else None,
            position_ms=max(0, _ms(timeline.position)),
            updated_at_ms=_epoch_ms(timeline.last_updated_time, now),
            playing=info is not None and info.playback_status == Status.PLAYING,
            thumbnail=props.thumbnail,
        )

    @staticmethod
    async def read_thumbnail(thumbnail: Any) -> bytes | None:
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
        except OSError as e:
            log.debug("thumbnail read failed: %s", e)
            return None
