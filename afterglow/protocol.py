"""WebSocket message format, version 1.

This module is the single source of truth for what goes over the wire.
The README documents the same format for frontend / overlay authors.

Compatibility rule: new message types and new fields may be added later;
existing types and fields are never renamed or removed.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from math import isfinite
from typing import Any, Literal

from .viewoptions import VIEW_OPTION_DEFAULTS

PROTOCOL_VERSION = 1

LyricsStatus = Literal["loading", "synced", "plain", "instrumental", "not_found"]
VIEWS = ("kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass",
         "notifications", "liquid", "map", "eclipse", "vinyl", "album_art", "off")
# Transport actions exposed by the platform media readers.
CONTROL_ACTIONS = ("play_pause", "next", "previous", "seek", "shuffle", "repeat")
REPEAT_MODES = ("none", "track", "list")
GLOW_STYLES = ("orbit", "pulse", "drift", "ambient")
AUDIO_STATES = ("on", "off", "unavailable")
LIGHTS_ACTIONS = ("discover", "pair", "cancel", "forget", "identify")
GOVEE_ACTIONS = ("govee_scan",)
BLUETOOTH_ACTIONS = ("bluetooth_scan", "bluetooth_identify", "bluetooth_set", "bluetooth_forget",
                     "bluetooth_match")
LIGHTS_DEFAULTS: dict[str, Any] = {
    "lights_enabled": False,
    "lights_source": "album",
    "lights_color": "#ff8a3d",
    "lights_brightness": 0.7,
    "lights_speed": "medium",
    "lights_dim_on_pause": True,
    "lights_targets": [],
    # (added) Follow the beat: "off" (colours only), "pulse" (lamps flash on
    # the beat) or "shift" (the colours move one lamp along every bar).
    "lights_beat": "off",
}
LIGHTS_BEATS = ("off", "pulse", "shift")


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
    # (added, optional) Unofficial motion artwork: {"square": url | None,
    # "tall": url | None}. None (the key is left out) when there is none.
    motion: dict[str, str | None] | None = None
    # (added, optional) Clockwise edge colors from each side of the cover art
    # for the "ambient" glow style: {"top", "right", "bottom", "left"}.
    palette_sides: dict[str, list[str]] | None = None
    # (backend only, never sent) The cover's colours for lamps with their share
    # of it: [(#rrggbb, weight)], strongest first (afterglow/color.py).
    lamp_colors: list[tuple[str, float]] | None = None

    def to_dict(self) -> dict[str, Any]:
        # The lyrics module loads platform adapters that use protocol constants.
        from .lyrics import cache_key

        d: dict[str, Any] = {
            "id": self.id,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "duration_ms": self.duration_ms,
            "art_url": self.art_url,
            "color": self.color,
            "palette": list(self.palette),
            "source_app": self.source_app,
            "song_key": cache_key(self.title, self.artist),
        }
        if self.motion and (self.motion.get("square") or self.motion.get("tall")):
            d["motion"] = {"square": self.motion.get("square"), "tall": self.motion.get("tall")}
        if self.palette_sides and all(self.palette_sides.get(k) for k in ("top", "right", "bottom", "left")):
            d["palette_sides"] = {k: list(self.palette_sides[k]) for k in ("top", "right", "bottom", "left")}
        return d


@dataclass
class LyricWord:
    text: str       # trimmed
    start_ms: int
    end_ms: int     # the next word's start; the last word ends at the line's sung_end_ms
    roman: str | None = None


@dataclass
class LyricLine:
    start_ms: int
    end_ms: int     # the next line's start (the song's end for the last line)
    text: str
    # Real per-word timing (word-synced lyrics only); None when the line has none.
    words: list[LyricWord] | None = None
    sung_end_ms: int | None = None  # when the line is actually finished being sung
    translation: str | None = None
    roman: str | None = None
    singer: int | None = None
    bg: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        """Optional keys only when present, so line-only lines are unchanged."""
        d: dict[str, Any] = {"start_ms": self.start_ms, "end_ms": self.end_ms, "text": self.text}
        if self.sung_end_ms is not None:
            d["sung_end_ms"] = self.sung_end_ms
        if self.words:
            d["words"] = [
                {
                    "text": w.text,
                    "start_ms": w.start_ms,
                    "end_ms": w.end_ms,
                    **({"roman": w.roman} if w.roman else {}),
                }
                for w in self.words
            ]
        if self.translation:
            d["translation"] = self.translation
        if self.roman:
            d["roman"] = self.roman
        if self.singer is not None:
            d["singer"] = self.singer
        if self.bg is not None:
            d["bg"] = self.bg
        return d


@dataclass
class Lyrics:
    track_id: str | None
    status: LyricsStatus
    lines: list[LyricLine] = field(default_factory=list)
    plain: str | None = None
    word_synced: bool = False  # lines carry real per-word timing
    source: str | None = None  # the lyric provider, e.g. "lrclib"; None when nothing was found
    translation_lang: str | None = None
    roman_lang: str | None = None


def _msg(type_: str, **body: Any) -> dict[str, Any]:
    return {"v": PROTOCOL_VERSION, "type": type_, **body}


def track_msg(track: Track | None) -> dict[str, Any]:
    return _msg("track", track=track.to_dict() if track else None)


def clamp_volume(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not isfinite(value):
        return None
    return float(max(0, min(1, value)))


def playback_msg(
    track_id: str | None, playing: bool, position_ms: int, sampled_at_ms: int,
    controls: dict[str, bool] | None = None, shuffle: bool | None = None, repeat: str | None = None,
    rate: float = 1.0, reason: str = "", *, volume: float | None = None,
) -> dict[str, Any]:
    """`controls`: which CONTROL_ACTIONS the player supports (all False when
    None); `shuffle` / `repeat` ("none" | "track" | "list"): its current
    state, None when unknown. `rate`: how fast position_ms advances from
    sampled_at_ms (1.0 = real time, 0 while paused). `reason`: why this
    message was sent ("", "play", "pause", "seek", "adjust")."""
    volume = clamp_volume(volume)
    return _msg(
        "playback",
        track_id=track_id,
        playing=playing,
        position_ms=int(position_ms),
        sampled_at_ms=int(sampled_at_ms),
        controls={a: bool((controls or {}).get(a, False)) for a in (*CONTROL_ACTIONS, "volume")},
        shuffle=None if shuffle is None else bool(shuffle),
        repeat=repeat if repeat in REPEAT_MODES else None,
        volume=None if volume is None else round(volume, 2),
        rate=round(float(rate), 4),
        reason=reason,
    )


def duet_fields(singers: Iterable[int | None]) -> dict[str, bool]:
    """Include the duet flag when the source distinguishes singer roles."""
    assigned = [singer for singer in singers if singer is not None]
    return {"duet": assigned.count(2) >= 2} if assigned else {}


def karaoke_msg(available: bool, enabled: bool, state: str, reason: str | None,
                track_id: str | None, delay_ms: int, singer_level: int = 0) -> dict[str, Any]:
    """`singer_level` (added): how loud the singer is, 0 (removed as far as
    possible) to 100 (the normal song)."""
    return _msg("karaoke", available=available, enabled=enabled, state=state,
                reason=reason, track_id=track_id, delay_ms=delay_ms, singer_level=singer_level)


def lyrics_msg(lyrics: Lyrics) -> dict[str, Any]:
    """`word_synced` is sent with `synced` lyrics only; `source` only with a
    found result (`synced`, `plain`, `instrumental`), never with `loading` /
    `not_found`."""
    msg = _msg(
        "lyrics",
        track_id=lyrics.track_id,
        status=lyrics.status,
        lines=[ln.to_dict() for ln in lyrics.lines],
        plain=lyrics.plain,
        translation_lang=lyrics.translation_lang if lyrics.status == "synced" else None,
        roman_lang=lyrics.roman_lang if lyrics.status == "synced" else None,
    )
    if lyrics.status == "synced":
        msg["word_synced"] = bool(lyrics.word_synced)
        msg.update(duet_fields(ln.singer for ln in lyrics.lines))
    if lyrics.source and lyrics.status in ("synced", "plain", "instrumental"):
        msg["source"] = lyrics.source
    return msg


def settings_msg(lyrics_offset_ms: int, reduced_motion: bool = False, *,
                 glow_enabled: bool = True, glow_style: str = "drift", glow_border_px: int = 6,
                 glow_brightness: float = 1.0, glow_beat_sensitivity: float = 0.7,
                 motion_artwork: bool = True, motion_backgrounds: bool = True,
                 bubbles_header: str = "song",
                 bubbles_background: str = "cover", bubbles_place_card: bool = True,
                 lyrics_text_scale: float = 1.0, accent_color: str = "album",
                 bubbles_clock_font: str = "rounded", bubbles_song_font: str = "system",
                 kinetic_background: str = "black", constellation_background: str = "black",
                 ribbon_background: str = "cover", neon_background: str = "black",
                 cascade_background: str = "cover", album_background: str = "color",
                 lyrics_font: str = "view", lyrics_align: str = "view",
                 lens_background: str = "art",
                 bubbles_map_moments: bool = True,
                 glass_background: str = "black",
                 lyrics_extra: str = "off",
                 controlbar_hide: str = "normal", controlbar_position: str = "bottom",
                 controlbar_size: str = "normal",
                 lyrics_text_scale_views: dict[str, float] | None = None,
                 render_quality: str = "auto",
                 song_offsets_ms: dict[str, int] | None = None,
                 lyrics_kpoe: bool = True,
                 lyrics_netease: bool = True,
                 lyrics_full_line: bool = False,
                 **view_options: Any) -> dict[str, Any]:
    """The settings message. Fields after glow_beat_sensitivity were added later (v1 allows
    that); the order here is the order on the wire. view_options: each view's own look
    options (afterglow/viewoptions.py), sent after the others in the list's order; one not
    passed is sent with its default."""
    unknown = set(view_options) - set(VIEW_OPTION_DEFAULTS)
    if unknown:
        raise TypeError(f"settings_msg: unknown fields {sorted(unknown)}")
    return _msg(
        "settings",
        lyrics_offset_ms=int(lyrics_offset_ms),
        song_offsets_ms=dict(song_offsets_ms or {}),
        reduced_motion=bool(reduced_motion),
        glow_enabled=bool(glow_enabled),
        glow_style=glow_style,
        glow_border_px=int(glow_border_px),
        glow_brightness=float(glow_brightness),
        glow_beat_sensitivity=float(glow_beat_sensitivity),
        motion_artwork=bool(motion_artwork),
        motion_backgrounds=bool(motion_backgrounds),
        bubbles_header=bubbles_header,
        bubbles_background=bubbles_background,
        bubbles_place_card=bool(bubbles_place_card),
        lyrics_text_scale=float(lyrics_text_scale),
        accent_color=accent_color,
        bubbles_clock_font=bubbles_clock_font,
        bubbles_song_font=bubbles_song_font,
        kinetic_background=kinetic_background,
        constellation_background=constellation_background,
        ribbon_background=ribbon_background,
        neon_background=neon_background,
        cascade_background=cascade_background,
        album_background=album_background,
        lyrics_font=lyrics_font,
        lyrics_align=lyrics_align,
        lens_background=lens_background,
        bubbles_map_moments=bool(bubbles_map_moments),
        glass_background=glass_background,
        lyrics_extra=lyrics_extra,
        controlbar_hide=controlbar_hide,
        controlbar_position=controlbar_position,
        controlbar_size=controlbar_size,
        lyrics_text_scale_views={k: float(v) for k, v in (lyrics_text_scale_views or {}).items()},
        render_quality=render_quality,
        lyrics_kpoe=bool(lyrics_kpoe),
        lyrics_netease=bool(lyrics_netease),
        lyrics_full_line=bool(lyrics_full_line),
        **{key: view_options.get(key, default) for key, default in VIEW_OPTION_DEFAULTS.items()},
    )


def lights_settings_fields(settings: dict[str, Any]) -> dict[str, Any]:
    """The public settings extension. Never copy provider-owned configuration."""
    fields = {key: settings.get(key, default) for key, default in LIGHTS_DEFAULTS.items()}
    fields["lights_targets"] = list(fields["lights_targets"])
    return fields


def lights_msg(state: str, *, provider: str = "hue", bridges: list[dict[str, Any]] | None = None,
               bridge: dict[str, str] | None = None, targets: list[dict[str, Any]] | None = None,
               error: str | None = None, govee: dict[str, Any] | None = None,
               bluetooth: dict[str, Any] | None = None) -> dict[str, Any]:
    return _msg("lights", provider=provider, state=state, bridges=bridges or [], bridge=bridge,
                targets=(targets or []) if state == "connected" else [], error=error,
                govee=govee or {"state": "idle", "error": None, "devices": []},
                bluetooth=bluetooth or {"state": "idle", "error": None, "devices": []})


_OMIT: Any = object()  # status_msg: an added field that was not passed is left out


def status_msg(source_app: str | None, track_title: str | None, track_artist: str | None,
               lyrics_status: str, audio: str, version: str, *, playing: Any = _OMIT,
               apple_music_open: Any = _OMIT,
               apple_music_installed: Any = _OMIT,
               apple_music_permission: Any = _OMIT,
               audio_reason: Any = _OMIT) -> dict[str, Any]:
    """For the settings and home windows. `audio`: "on" | "off" (config) | "unavailable" (failed).

    Carries `connected: true` as well: web/shared/client.js reports its own
    connection changes as a "status" event shaped {connected}, and keeps this
    message apart from it (it arrives as a "backendStatus" event, and as
    "message"), so code that reads `connected` off either one stays correct.

    Added fields: `playing` (the followed track is playing), `apple_music_open`
    (Apple Music has a media session: it is open with a song loaded; None =
    not known yet) and `apple_music_installed` (None = can't tell). Each is
    included when passed (the engine always passes all three).

    Added later: `apple_music_permission` ("denied" when macOS refused
    Afterglow control of Music; None otherwise, and on Windows, which has no
    such prompt) and `audio_reason` (why `audio` is "unavailable", in words for
    the user; None when audio works). Included when passed: the engine always
    passes both.
    """
    extra: dict[str, Any] = {}
    if playing is not _OMIT:
        extra["playing"] = bool(playing)
    for key, value in (("apple_music_open", apple_music_open),
                       ("apple_music_installed", apple_music_installed)):
        if value is not _OMIT:
            extra[key] = None if value is None else bool(value)
    if apple_music_permission is not _OMIT:
        extra["apple_music_permission"] = None if apple_music_permission is None else str(apple_music_permission)
    if audio_reason is not _OMIT:
        extra["audio_reason"] = None if audio_reason is None else str(audio_reason)
    return _msg("status", source_app=source_app, track_title=track_title,
                track_artist=track_artist, lyrics_status=lyrics_status, audio=audio,
                version=version, connected=True, **extra)


_UNSET: Any = object()


def audio_msg(level: float, beat: bool, spectrum: Iterable[float] | None = None, *,
              tempo: float | None = _UNSET, next_beat_ms: float | None = _UNSET,
              energy: float | None = None) -> dict[str, Any]:
    """System audio level (0..1) and beat flag, about 30 per second.

    ``spectrum`` (added): 24 band levels 0..1, lowest frequency first, rounded
    to two places. Included when passed: `afterglow.audio.audio_stream` always
    passes one (zeros for silence, no device or paused).

    ``tempo``, ``next_beat_ms`` and ``energy`` (added, afterglow/rhythm.py): the
    beat clock's tempo in BPM and the milliseconds to its next beat (both null
    until it has locked on), and how loud this part of the song is, 0..1.
    Included when passed: the stream always passes them.
    """
    msg = _msg("audio", level=round(float(level), 3), beat=bool(beat))
    if spectrum is not None:
        msg["spectrum"] = [round(float(v), 2) for v in spectrum]
    if tempo is not _UNSET:
        msg["tempo"] = None if tempo is None else round(float(tempo), 1)
    if next_beat_ms is not _UNSET:
        msg["next_beat_ms"] = None if next_beat_ms is None else max(0, round(float(next_beat_ms)))
    if energy is not None:
        msg["energy"] = round(float(energy), 3)
    return msg


def monitors_msg(all_enabled: bool, monitors: list[dict[str, Any]]) -> dict[str, Any]:
    return _msg("monitors", all_enabled=all_enabled, monitors=monitors)


def debug_msg(**fields: Any) -> dict[str, Any]:
    """Raw timing data for the test page. Only sent to clients that subscribe."""
    return _msg("debug", **fields)


def audio_capture_msg(on: bool) -> dict[str, Any]:
    """Server -> desktop app on `/audio-in`: capture system audio now (or stop)."""
    return _msg("audio_capture", on=bool(on))
