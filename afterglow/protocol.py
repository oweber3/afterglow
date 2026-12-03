"""WebSocket message format, version 1.

This module is the single source of truth for what goes over the wire.
The README documents the same format for frontend / overlay authors.

Compatibility rule: new message types and new fields may be added later;
existing types and fields are never renamed or removed.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

PROTOCOL_VERSION = 1

LyricsStatus = Literal["loading", "synced", "plain", "instrumental", "not_found"]
VIEWS = ("kinetic", "bubbles", "constellation", "ribbon", "neon", "album_art", "off")


@dataclass
class Track:
    id: str
    title: str
    artist: str
    album: str
    duration_ms: int | None
    art_url: str | None
    color: str
    palette: list[str]
    source_app: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "duration_ms": self.duration_ms,
            "art_url": self.art_url,
            "color": self.color,
            "palette": list(self.palette),
            "source_app": self.source_app,
        }


@dataclass
class LyricLine:
    start_ms: int
    end_ms: int
    text: str


@dataclass
class Lyrics:
    track_id: str | None
    status: LyricsStatus
    lines: list[LyricLine] = field(default_factory=list)
    plain: str | None = None


def _msg(type_: str, **body: Any) -> dict[str, Any]:
    return {"v": PROTOCOL_VERSION, "type": type_, **body}


def track_msg(track: Track | None) -> dict[str, Any]:
    return _msg("track", track=track.to_dict() if track else None)


def playback_msg(
    track_id: str | None, playing: bool, position_ms: int, sampled_at_ms: int
) -> dict[str, Any]:
    return _msg(
        "playback",
        track_id=track_id,
        playing=playing,
        position_ms=int(position_ms),
        sampled_at_ms=int(sampled_at_ms),
    )


def lyrics_msg(lyrics: Lyrics) -> dict[str, Any]:
    return _msg(
        "lyrics",
        track_id=lyrics.track_id,
        status=lyrics.status,
        lines=[
            {"start_ms": ln.start_ms, "end_ms": ln.end_ms, "text": ln.text}
            for ln in lyrics.lines
        ],
        plain=lyrics.plain,
    )


def settings_msg(lyrics_offset_ms: int, reduced_motion: bool = False) -> dict[str, Any]:
    return _msg("settings", lyrics_offset_ms=int(lyrics_offset_ms), reduced_motion=bool(reduced_motion))


def audio_msg(level: float, beat: bool) -> dict[str, Any]:
    """System audio level (0..1) and beat flag, about 30 per second."""
    return _msg("audio", level=round(float(level), 3), beat=bool(beat))


def monitors_msg(all_enabled: bool, monitors: list[dict[str, Any]]) -> dict[str, Any]:
    return _msg("monitors", all_enabled=all_enabled, monitors=monitors)


def debug_msg(**fields: Any) -> dict[str, Any]:
    """Raw timing data for the test page. Only sent to clients that subscribe."""
    return _msg("debug", **fields)
