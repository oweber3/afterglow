"""config.json: host/port, lyrics offset, motion/audio/motion-artwork switches, and the monitor -> view map.

Where the file lives (resolve_config_path): a development copy uses the repo
root; the installed app (a frozen backend) uses %APPDATA%/Afterglow/config.json
on Windows and ~/Library/Application Support/Afterglow/config.json on a Mac;
`--config PATH` or the AFTERGLOW_CONFIG environment variable name another
file. It is created on first run and is safe to edit by hand. Every write
re-reads the file first and changes only the keys it owns, so hand edits made
while Afterglow runs are not thrown away.
"""

from __future__ import annotations

from contextlib import contextmanager, suppress
from copy import deepcopy
import json
import logging
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import viewoptions
from .protocol import GLOW_STYLES, LIGHTS_BEATS, LIGHTS_DEFAULTS, VIEWS
from .viewoptions import VIEW_NAMES, VIEW_OPTION_DEFAULTS, VIEW_OPTIONS

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PATH = ROOT / "config.json"
CONFIG_ENV = "AFTERGLOW_CONFIG"
APP_DIR = "Afterglow"


def user_config_path(env: Any = None, platform: str | None = None) -> Path:
    """The per-user config file of the installed app: %APPDATA%/Afterglow/config.json
    on Windows, ~/Library/Application Support/Afterglow/config.json on a Mac (the
    folder Electron's app.getPath('userData') uses for the app too)."""
    env = os.environ if env is None else env
    platform = sys.platform if platform is None else platform
    if platform == "darwin":
        base = Path(env.get("HOME") or Path.home()) / "Library" / "Application Support"
        return base / APP_DIR / "config.json"
    base = env.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(base) / APP_DIR / "config.json"


def resolve_config_path(arg: str | None = None, env: Any = None, frozen: bool | None = None,
                        platform: str | None = None) -> Path:
    """Which config.json to use: `--config`, else AFTERGLOW_CONFIG, else the
    per-user file for the installed (frozen) backend, else the repo root."""
    env = os.environ if env is None else env
    if frozen is None:
        frozen = bool(getattr(sys, "frozen", False))
    if arg:
        return Path(arg)
    if env.get(CONFIG_ENV):
        return Path(env[CONFIG_ENV])
    if frozen:
        return user_config_path(env, platform)
    return DEFAULT_PATH

DEFAULTS: dict[str, Any] = {
    "host": "127.0.0.1",
    "port": 8765,
    "lyrics_offset_ms": 0,
    "song_offsets_ms": {},
    "all_monitors_enabled": True,
    "reduced_motion": False,
    "audio_enabled": True,
    # Karaoke (Mac): how loud the singer stays, 0 (removed as far as possible) to 100 (the
    # normal song). Sent in the `karaoke` message, not in `settings`.
    "karaoke_singer_level": 0,
    "glow_enabled": True,
    "glow_style": "drift",
    "glow_border_px": 6,
    "glow_brightness": 1.0,
    "glow_beat_sensitivity": 0.7,
    # Unofficial Apple Music motion artwork lookup (afterglow/motion_art.py). On by default;
    # a saved `false` stays false. motion_backgrounds: play it behind the views too.
    "motion_artwork": True,
    "lyrics_kpoe": True,
    "lyrics_netease": True,
    "motion_backgrounds": True,
    # Bubbles view options (set in the settings window).
    "bubbles_header": "song",
    "bubbles_background": "cover",
    "bubbles_place_card": True,
    # With the place card on: also journey and mood maps for lines about leaving, towns,
    # roads, the sea and home (false: only lines naming a real place get a card).
    "bubbles_map_moments": True,
    # Look options used by the views: lyric text size (a factor) and the accent
    # colour ("album" follows the album, or a fixed "#rrggbb").
    "lyrics_text_scale": 1.0,
    "accent_color": "album",
    # Lyric text size per view ({"bubbles": 1.15, ...}, keys from VIEW_NAMES), same range as
    # lyrics_text_scale; a view without an entry uses lyrics_text_scale.
    "lyrics_text_scale_views": {},
    # Font styles: the Bubbles view's clock and song header (see FONT_STYLES).
    "bubbles_clock_font": "rounded",
    "bubbles_song_font": "system",
    # Background behind each view (BACKGROUNDS): black, the blurred album art, soft album
    # colours, or the sharp album art (not Album). The Album view defaults to album colours (its plain black looked bare);
    # Bubbles, Ribbon and Cascade to the sharp cover and Lens to the blurred art, which suit them best.
    "kinetic_background": "black",
    "constellation_background": "black",
    "ribbon_background": "cover",
    "neon_background": "black",
    "cascade_background": "cover",
    "album_background": "color",
    "lens_background": "art",
    "glass_background": "black",
    # Lyric font, alignment, and extra layer (translation/romanisation) for lyric views:
    # "view" keeps each view's own font and layout; otherwise a FONT_STYLES font, and
    # "left" or "center" lines. lyrics_extra: "off" | "translation" | "roman".
    "lyrics_font": "view",
    "lyrics_align": "view",
    "lyrics_extra": "off",
    # Show the line being sung whole, its words gray until each is sung (for singing along).
    "lyrics_full_line": False,
    # The hover player bar (web/shared/controlbar.js): how long it stays after the mouse stops
    # (CONTROLBAR_HIDE), at the bottom or top of the screen, and its size.
    "controlbar_hide": "normal",
    "controlbar_position": "bottom",
    "controlbar_size": "normal",
    # How much the views draw (web/shared/quality.js): "full" as designed, "balanced" (soft
    # effect layers at half resolution, ambient motion at 30 fps), or "auto" (balanced on a
    # high-density Mac screen, full elsewhere; each view decides).
    "render_quality": "auto",
    # Each lyric view's own look options (album_layout, lens_tilt, ...): listed once, with their
    # values and defaults, in web/shared/data/viewoptions.json (afterglow/viewoptions.py).
    **VIEW_OPTION_DEFAULTS,
    **LIGHTS_DEFAULTS,
    "monitors": {},
}

OFFSET_LIMIT_MS = 10_000
REPLACE_RETRIES = 10
REPLACE_RETRY_S = 0.05
READ_RETRIES = 4
READ_RETRY_S = 0.1
BORDER_PX_RANGE = (4, 8)
TEXT_SCALE_RANGE = (0.75, 1.5)
ACCENT_ALBUM = "album"
_HEX_COLOR = re.compile(r"^#[0-9a-f]{6}$")
# Settings sent on the `settings` message, in message order.
SETTINGS_KEYS = ("lyrics_offset_ms", "song_offsets_ms", "reduced_motion", "glow_enabled", "glow_style",
                 "glow_border_px", "glow_brightness", "glow_beat_sensitivity", "motion_artwork",
                 "motion_backgrounds",
                 "bubbles_header", "bubbles_background",
                 "bubbles_place_card", "lyrics_text_scale", "accent_color",
                 "bubbles_clock_font", "bubbles_song_font") + (
                 "kinetic_background", "constellation_background", "ribbon_background",
                 "neon_background", "cascade_background", "album_background") + (
                 "lyrics_font", "lyrics_align", "lens_background") + (
                 "bubbles_map_moments", "glass_background", "lyrics_extra") + (
                 "controlbar_hide", "controlbar_position", "controlbar_size") + (
                 "lyrics_text_scale_views", "render_quality", "lyrics_kpoe", "lyrics_netease",
                 "lyrics_full_line") + tuple(VIEW_OPTIONS)
# What a client may change with set_settings (plus "monitors").
SETTABLE_KEYS = SETTINGS_KEYS + tuple(LIGHTS_DEFAULTS) + ("all_monitors_enabled",)
_BOOL_KEYS = ("reduced_motion", "glow_enabled", "all_monitors_enabled", "motion_artwork", "lyrics_kpoe",
              "lyrics_netease", "motion_backgrounds", "bubbles_place_card", "bubbles_map_moments",
              "lyrics_full_line", "lights_enabled", "lights_dim_on_pause")
_UNIT_KEYS = ("glow_brightness", "glow_beat_sensitivity")  # 0..1
# Font styles for bubbles_clock_font / bubbles_song_font: "system" is the OS font (SF Pro on a Mac, Segoe
# on Windows); the others are fonts bundled with the views (web/shared/fonts).
FONT_STYLES = ("system", "rounded", "clean", "thin", "serif", "condensed", "heros")
# View backgrounds: "black", "art" (the album art, blurred and darkened), "color" (soft album colours),
# "cover" (the album art itself, sharp, filling the screen; any <view>_background but Album's, whose
# own sharp cover sits in front of its background already).
BACKGROUNDS = ("black", "art", "color", "pools", "cover")
ALBUM_BACKGROUNDS = ("black", "art", "color", "pools")
VIEW_BACKGROUND_KEYS = ("kinetic_background", "constellation_background", "ribbon_background",
                        "neon_background", "cascade_background", "album_background",
                        "lens_background", "glass_background")
RENDER_QUALITIES = ("auto", "full", "balanced")
# Keys with a fixed set of values.
CHOICES: dict[str, tuple[str, ...]] = {
    "glow_style": GLOW_STYLES,
    "bubbles_header": ("song", "clock", "both", "none"),
    "bubbles_background": BACKGROUNDS,
    "bubbles_clock_font": FONT_STYLES,
    "bubbles_song_font": FONT_STYLES,
    **{key: BACKGROUNDS for key in VIEW_BACKGROUND_KEYS},
    "album_background": ALBUM_BACKGROUNDS,
    "lyrics_font": ("view",) + FONT_STYLES,
    "lyrics_align": ("view", "left", "center"),
    "lyrics_extra": ("off", "translation", "roman"),
    "controlbar_hide": ("fast", "normal", "slow", "never"),
    "controlbar_position": ("bottom", "top"),
    "controlbar_size": ("normal", "compact"),
    "render_quality": RENDER_QUALITIES,
    "lights_source": ("album", "accent", "fixed"),
    "lights_speed": ("slow", "medium", "fast"),
    "lights_beat": LIGHTS_BEATS,
}


def _number(value: Any) -> float | None:
    """A finite JSON number (not a bool), else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or value in (float("inf"), float("-inf")):
        return None
    try:
        return float(value)
    except OverflowError:  # a JSON integer too big for a float: the biggest float, so ranges clamp or reject it
        return sys.float_info.max if value > 0 else -sys.float_info.max


SONG_OFFSET_LIMIT_MS = 5000
SONG_OFFSET_STEP_MS = 100
MAX_SONG_OFFSETS = 2000


def _song_offset(value: Any) -> int | None:
    if value is None:
        return 0
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and _number(value) is None:
        return None
    clamped = max(-SONG_OFFSET_LIMIT_MS, min(SONG_OFFSET_LIMIT_MS, value))
    return round(clamped / SONG_OFFSET_STEP_MS) * SONG_OFFSET_STEP_MS


def merge_song_offsets(current: dict[str, int], patch: dict[str, int | None]) -> dict[str, int]:
    # Touched songs move to the end, so the cap drops the least recently nudged.
    merged = {k: v for k, v in current.items() if k not in patch} | patch
    offsets = {key: ms for key, ms in merged.items() if ms}
    return dict(list(offsets.items())[-MAX_SONG_OFFSETS:])


def _text_scale(value: Any) -> float | None:
    """A lyric text size in range, else None."""
    n = _number(value)
    return n if n is not None and TEXT_SCALE_RANGE[0] <= n <= TEXT_SCALE_RANGE[1] else None


def merge_text_scale_views(current: dict[str, float], patch: dict[str, float | None]) -> dict[str, float]:
    """lyrics_text_scale_views after a set_settings patch: the views in the patch change, None
    removes a view's entry (it then follows lyrics_text_scale), the others stay."""
    merged = {k: v for k, v in current.items() if k not in patch} | patch
    return {view: merged[view] for view in VIEW_NAMES if merged.get(view) is not None}


def validate_setting(key: str, value: Any) -> tuple[bool, Any]:
    """Strict check for a client's set_settings value: (ok, normalized value).

    lyrics_offset_ms is clamped to +-10000 like set_offset. Per-song offsets
    are clamped and rounded to a step; other out-of-range values are rejected.
    """
    if key == "lyrics_offset_ms":
        n = _number(value)
        if n is None:
            return False, None
        return True, max(-OFFSET_LIMIT_MS, min(OFFSET_LIMIT_MS, int(round(n))))
    if key == "song_offsets_ms":
        if not isinstance(value, dict):
            return False, None
        offsets = {}
        for song, ms in value.items():
            offset = _song_offset(ms)
            if not isinstance(song, str) or not song or offset is None:
                return False, None
            offsets[song] = offset
        return True, offsets
    if key in _BOOL_KEYS:
        return isinstance(value, bool), value
    if key in CHOICES:
        return isinstance(value, str) and value in CHOICES[key], value
    if key == "glow_border_px":
        n = _number(value)
        if n is None or n != int(n) or not BORDER_PX_RANGE[0] <= n <= BORDER_PX_RANGE[1]:
            return False, None
        return True, int(n)
    if key in _UNIT_KEYS:
        n = _number(value)
        if n is None or not 0.0 <= n <= 1.0:
            return False, None
        return True, n
    if key == "lyrics_text_scale":
        n = _text_scale(value)
        return (False, None) if n is None else (True, n)
    if key == "lyrics_text_scale_views":
        # a patch: {view: size} sets a view's size, {view: None} removes it; one bad entry rejects it
        if not isinstance(value, dict) or not value:
            return False, None
        patch: dict[str, float | None] = {}
        for view, size in value.items():
            if view not in VIEW_NAMES or (size is not None and _text_scale(size) is None):
                return False, None
            patch[view] = None if size is None else _text_scale(size)
        return True, patch
    if key == "accent_color":
        ok = isinstance(value, str) and (value == ACCENT_ALBUM or bool(_HEX_COLOR.match(value)))
        return ok, value
    if key == "lights_color":
        return isinstance(value, str) and bool(_HEX_COLOR.fullmatch(value)), value
    if key == "lights_brightness":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0.1 <= value <= 1.0:
            return False, None
        return True, float(value)
    if key == "lights_targets":
        if not isinstance(value, list) or len(value) > 50 or not all(isinstance(i, str) and 0 < len(i) <= 128 for i in value):
            return False, None
        return True, list(value)
    if key in VIEW_OPTIONS:
        return viewoptions.validate(key, value)
    return False, None


def _lenient_glow(key: str, value: Any) -> Any:
    """A hand-edited glow value: numbers are clamped into range, anything
    else invalid falls back to the default."""
    ok, v = validate_setting(key, value)
    if ok:
        return v
    n = _number(value)
    if key == "glow_border_px" and n is not None:
        return max(BORDER_PX_RANGE[0], min(BORDER_PX_RANGE[1], int(round(n))))
    if key in _UNIT_KEYS and n is not None:
        return max(0.0, min(1.0, n))
    return DEFAULTS[key]


def default_view(monitor: dict[str, Any]) -> str:
    """Initial view for a monitor seen for the first time.

    Matches the intended setup: main screen = kinetic, portrait screen =
    bubbles, any other screen = album art.
    """
    if monitor.get("primary"):
        return "kinetic"
    if monitor.get("orientation") == "portrait":
        return "bubbles"
    return "album_art"


def _normalize(data: dict[str, Any]) -> dict[str, Any]:
    out = {**DEFAULTS, **data}
    if not isinstance(out.get("monitors"), dict) or out["monitors"] is DEFAULTS["monitors"]:
        # A file without "monitors" must not share (and then change) the default's dict:
        # the change would also land in self.data, look like "nothing changed" and never be saved.
        out["monitors"] = {}
    # A hand-edited entry that isn't an object (null, a string, a list) is
    # dropped: the monitor is then treated as new and gets its default view.
    out["monitors"] = {k: v for k, v in out["monitors"].items() if isinstance(v, dict)}
    for entry in out["monitors"].values():
        if entry.get("view") not in VIEWS:
            entry["view"] = "off"
        entry["enabled"] = bool(entry.get("enabled", True))
    try:
        off = int(out["lyrics_offset_ms"])
    except (TypeError, ValueError):
        off = 0
    out["lyrics_offset_ms"] = max(-OFFSET_LIMIT_MS, min(OFFSET_LIMIT_MS, off))
    stored = out["song_offsets_ms"]
    out["song_offsets_ms"] = merge_song_offsets({}, {
        song: _song_offset(ms) for song, ms in stored.items() if song
    }) if isinstance(stored, dict) else {}
    for key in ("all_monitors_enabled", "reduced_motion", "audio_enabled", "glow_enabled"):
        out[key] = bool(out[key])
    level = out["karaoke_singer_level"]  # a whole number is clamped, anything else: the default
    out["karaoke_singer_level"] = max(0, min(100, level)) if type(level) is int else 0
    # Unofficial feature: a missing key means the default (on), but a hand-edited oddity ("false",
    # 0, ...) is not a real `true`, so it stays off. motion_backgrounds: an oddity means the default.
    out["motion_artwork"] = out["motion_artwork"] is True
    for key in ("lyrics_kpoe", "lyrics_netease"):  # on by default; a malformed value means the default
        if not isinstance(out[key], bool):
            out[key] = True
    if not isinstance(out["motion_backgrounds"], bool):
        out["motion_backgrounds"] = DEFAULTS["motion_backgrounds"]
    for key in ("glow_style", "glow_border_px") + _UNIT_KEYS:
        out[key] = _lenient_glow(key, out[key])
    for key in ("bubbles_header", "bubbles_background", "bubbles_clock_font", "bubbles_song_font",
                *VIEW_BACKGROUND_KEYS, "lyrics_font", "lyrics_align", "lyrics_extra",
                "controlbar_hide", "controlbar_position", "controlbar_size",
                "render_quality"):  # anything else: the default
        if not (isinstance(out[key], str) and out[key] in CHOICES[key]):
            out[key] = DEFAULTS[key]
    for key in ("bubbles_place_card", "bubbles_map_moments", "lyrics_full_line"):
        if not isinstance(out[key], bool):
            out[key] = DEFAULTS[key]
    n = _number(out["lyrics_text_scale"])  # a number is clamped, anything else: the default
    out["lyrics_text_scale"] = (DEFAULTS["lyrics_text_scale"] if n is None
                                else max(TEXT_SCALE_RANGE[0], min(TEXT_SCALE_RANGE[1], n)))
    out["lyrics_text_scale_views"] = _normalize_text_scale_views(data)
    accent = out["accent_color"]
    if isinstance(accent, str) and accent.lower() != accent and _HEX_COLOR.match(accent.lower()):
        accent = accent.lower()  # a hand-typed "#FFAA00" is fine
    out["accent_color"] = accent if validate_setting("accent_color", accent)[0] else DEFAULTS["accent_color"]
    for key in VIEW_OPTIONS:  # anything invalid: the default
        out[key] = viewoptions.lenient(key, out[key])
    for key, default in LIGHTS_DEFAULTS.items():
        ok, value = validate_setting(key, out[key])
        out[key] = value if ok else ([] if key == "lights_targets" else default)
    return out


# The retired album_lyrics_size, as a lyric size for the Album view (album.css had these factors).
ALBUM_LYRICS_SIZES = {"small": 0.8, "large": 1.25}


def _normalize_text_scale_views(data: dict[str, Any]) -> dict[str, float]:
    """A hand-edited lyrics_text_scale_views: known views only, numbers clamped, anything else
    dropped. A file from before it existed takes the Album view's size from album_lyrics_size."""
    stored = data.get("lyrics_text_scale_views")
    out: dict[str, float] = {}
    if isinstance(stored, dict):
        for view in VIEW_NAMES:
            n = _number(stored.get(view))
            if n is not None:
                out[view] = max(TEXT_SCALE_RANGE[0], min(TEXT_SCALE_RANGE[1], n))
    elif ("lyrics_text_scale_views" not in data and isinstance(data.get("album_lyrics_size"), str)
          and data["album_lyrics_size"] in ALBUM_LYRICS_SIZES):
        out["album"] = ALBUM_LYRICS_SIZES[data["album_lyrics_size"]]
    return out


@contextmanager
def _config_write_lock(path: Path):
    """Hold the same OS-backed write lock as Electron for the whole edit.

    The sidecar contains no settings. It must stay in place so every writer
    locks the same file, and SQLite releases its lock if the process exits.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = None
    try:
        conn = sqlite3.connect(f"{path}.write-lock", timeout=2.0)
        conn.execute("BEGIN IMMEDIATE")
    except sqlite3.Error as exc:
        if conn is not None:
            conn.close()
        raise OSError(f"could not lock config.json: {exc}") from exc
    try:
        yield
    finally:
        conn.close()


def _add_monitors(data: dict[str, Any], monitors: list[dict[str, Any]]) -> None:
    entries = data.setdefault("monitors", {})
    for m in monitors:
        entry = entries.get(m["id"])
        if entry is None:
            entries[m["id"]] = {"name": m["name"], "view": default_view(m), "enabled": True}
        else:
            entry["name"] = m["name"]


class Config:
    def __init__(self, path: Path = DEFAULT_PATH) -> None:
        self.path = path
        self._lock = threading.Lock()
        # Screens known in memory only, because saving them failed (register_monitors).
        self.unsaved_monitors: list[dict[str, Any]] = []
        existed = self._exists()
        self.data = self._read()
        if existed and not self._migrate_motion_default():
            return
        try:
            with _config_write_lock(self.path):
                existed_now = self._exists()
                self.data = self._read_strict()  # never write over a file that cannot be read
                if not existed_now or self._migrate_motion_default():
                    self._write(self.data)
        except OSError:
            # A full disk or a read-only folder must not stop the app: run on what is in
            # memory (defaults on a first start). The next change tries to save again.
            log.exception("could not save %s", "the live album art default" if existed else "the first config.json")

    def _exists(self) -> bool:
        """A path that may not even be looked at counts as there: reads then use what is in
        memory and writes refuse, instead of taking it for a first start."""
        try:
            return self.path.exists()
        except OSError:
            return True

    def _migrate_motion_default(self) -> bool:
        """Once: a file from before `motion_backgrounds` existed has `motion_artwork: false` only
        because that was the old default, so live album art is switched on and both keys are
        written out. After that (the key is there) a saved false stays false."""
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return False
        if not isinstance(raw, dict) or "motion_backgrounds" in raw:
            return False
        self.data["motion_artwork"] = True
        self.data["motion_backgrounds"] = True
        return True

    def _read_file(self) -> dict[str, Any]:
        """Parse the file as it is on disk. Raises OSError or ValueError."""
        raw = json.loads(self.path.read_text(encoding="utf-8-sig"))
        if not isinstance(raw, dict):
            raise ValueError("top level must be an object")
        if "motion_backgrounds" not in raw:
            # A file from before motion_backgrounds: its motion_artwork false was only the old
            # default (see _migrate_motion_default). Applied on every read, so a later write
            # carries the switch-on even if the startup write failed.
            raw = {**raw, "motion_artwork": True}
        return _normalize(raw)

    def _read(self) -> dict[str, Any]:
        """Lenient read for startup and reload. An unreadable file is backed
        up (the first backup is kept) and the last good settings are used
        (defaults if there are none yet). The file itself is left alone."""
        if not self._exists():
            return _normalize({})
        try:
            return self._read_file()
        except (OSError, ValueError) as e:
            backup = self.path.with_suffix(".json.bad")
            try:
                if backup.exists():
                    saved = f"kept the earlier copy {backup.name}"
                else:
                    shutil.copyfile(self.path, backup)
                    saved = f"saved a copy to {backup.name}"
            except OSError as be:
                saved = f"could not save a copy ({be})"
            log.error("config.json is invalid (%s); %s and using %s", e, saved,
                      "the current settings" if hasattr(self, "data") else "defaults")
            return getattr(self, "data", None) or _normalize({})

    def _write(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)  # %APPDATA%\Afterglow on a first run
        fd, tmp = tempfile.mkstemp(prefix=f"{self.path.name}.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                output.write(json.dumps(data, indent=2) + "\n")
            # Windows may refuse a rename while an editor or OneDrive has the
            # file open, even though the app's own writers are serialized.
            for attempt in range(REPLACE_RETRIES):
                try:
                    os.replace(tmp, self.path)
                    return
                except PermissionError:
                    if attempt == REPLACE_RETRIES - 1:
                        raise
                    time.sleep(REPLACE_RETRY_S)
        finally:
            with suppress(OSError):
                os.unlink(tmp)

    def _read_strict(self) -> dict[str, Any]:
        """Read for a write. A missing file means defaults; one that exists
        but cannot be read or parsed (empty or locked mid-save, a bad edit)
        raises OSError so nothing is written over it."""
        if not self._exists():
            return _normalize({})
        err: Exception | None = None
        for attempt in range(READ_RETRIES):
            try:
                return self._read_file()
            except (OSError, ValueError) as e:
                err = e
                if attempt < READ_RETRIES - 1:
                    time.sleep(READ_RETRY_S)
        raise OSError(f"config.json cannot be read ({err}); not overwriting it")

    def update(self, change: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
        """Re-read the file, apply `change`, save, and return the new data."""
        with self._lock, _config_write_lock(self.path):
            data = self._read_strict()
            previous = deepcopy(data)
            _add_monitors(data, self.unsaved_monitors)  # or this save would drop them
            change(data)
            data = _normalize(data)
            if data != previous or not self._exists():
                self._write(data)
            self.data = data
            self.unsaved_monitors = []
            return data

    # -- convenience ---------------------------------------------------------
    @property
    def lyrics_offset_ms(self) -> int:
        return self.data["lyrics_offset_ms"]

    @property
    def reduced_motion(self) -> bool:
        return self.data["reduced_motion"]

    @property
    def audio_enabled(self) -> bool:
        return self.data["audio_enabled"]

    @property
    def motion_artwork(self) -> bool:
        return self.data["motion_artwork"]

    @property
    def lyrics_kpoe(self) -> bool:
        return self.data["lyrics_kpoe"]

    @property
    def lyrics_netease(self) -> bool:
        return self.data["lyrics_netease"]

    @property
    def motion_backgrounds(self) -> bool:
        return self.data["motion_backgrounds"]

    @property
    def settings(self) -> dict[str, Any]:
        """The fields of the `settings` message."""
        return {k: self.data[k] for k in SETTINGS_KEYS}

    def save_hue_pairing(self, pairing: dict[str, str] | None) -> None:
        """Only the backend pairing flow can set or clear Hue credentials."""
        def change(data: dict[str, Any]) -> None:
            if pairing is None:
                data.pop("hue", None)
            else:
                data["hue"] = pairing

        self.update(change)

    def save_govee_devices(self, devices: list[dict[str, str]]) -> None:
        """Only the backend's Govee scan sets the remembered Govee lights."""
        def change(data: dict[str, Any]) -> None:
            if devices:
                data["govee"] = {"devices": devices}
            else:
                data.pop("govee", None)

        self.update(change)

    def save_bluetooth_devices(self, devices: list[dict[str, str]]) -> None:
        """Only the backend's Bluetooth scan sets the remembered Bluetooth strips."""
        def change(data: dict[str, Any]) -> None:
            if devices:
                data["bluetooth"] = {"devices": devices}
            else:
                data.pop("bluetooth", None)

        self.update(change)

    def apply_settings(self, changes: dict[str, Any]) -> list[str]:
        """Apply a client's set_settings: any subset of SETTABLE_KEYS plus
        `monitors: {id: {"view", "enabled"}}`, each validated on its own.

        Saves only if something changed; unknown keys (and keys this file
        doesn't own) are left alone. Returns the rejected keys, e.g.
        ["glow_border_px", "monitors.X.view"]. Unknown top-level keys are
        ignored, not rejected.
        """
        rejected: list[str] = []
        accepted: dict[str, Any] = {}
        for key, value in changes.items():
            if key in SETTABLE_KEYS:
                ok, v = validate_setting(key, value)
                if ok:
                    accepted[key] = v
                else:
                    rejected.append(key)
        monitors = changes.get("monitors")
        if "monitors" in changes and not isinstance(monitors, dict):
            rejected.append("monitors")
            monitors = None
        song_offsets = accepted.pop("song_offsets_ms", None)
        text_scales = accepted.pop("lyrics_text_scale_views", None)

        def change(d: dict[str, Any]) -> None:
            if song_offsets is not None:
                d["song_offsets_ms"] = merge_song_offsets(d["song_offsets_ms"], song_offsets)
            if text_scales is not None:
                d["lyrics_text_scale_views"] = merge_text_scale_views(d["lyrics_text_scale_views"], text_scales)
            d.update(accepted)
            entries = d.get("monitors")
            for mid, patch in (monitors or {}).items():
                entry = entries.get(mid) if isinstance(entries, dict) else None
                if not isinstance(entry, dict) or not isinstance(patch, dict):
                    rejected.append(f"monitors.{mid}")  # unknown monitor id
                    continue
                if "view" in patch:
                    if patch["view"] in VIEWS:
                        entry["view"] = patch["view"]
                    else:
                        rejected.append(f"monitors.{mid}.view")
                if "enabled" in patch:
                    if isinstance(patch["enabled"], bool):
                        entry["enabled"] = patch["enabled"]
                    else:
                        rejected.append(f"monitors.{mid}.enabled")

        self.update(change)
        return rejected

    def set_lyrics_offset(self, ms: int) -> int:
        def change(d: dict[str, Any]) -> None:
            d["lyrics_offset_ms"] = int(ms)

        return self.update(change)["lyrics_offset_ms"]

    def set_karaoke_singer_level(self, level: int) -> None:
        def change(d: dict[str, Any]) -> None:
            d["karaoke_singer_level"] = int(level)

        self.update(change)

    def register_monitors(self, monitors: list[dict[str, Any]]) -> dict[str, Any]:
        """Add newly seen monitors with a default view; refresh stored names. If the file
        cannot be saved they are kept in memory, so the screens still show, and stay in
        `unsaved_monitors` for the next save."""
        try:
            return self.update(lambda d: _add_monitors(d, monitors))
        except OSError as e:
            with self._lock:
                if not self.unsaved_monitors:  # said once, not on every retry
                    log.error("could not save the screens (%s); using them unsaved", e)
                data = deepcopy(self.data)
                _add_monitors(data, monitors)
                self.data = _normalize(data)
                self.unsaved_monitors = monitors
                return self.data

    def reload(self) -> dict[str, Any]:
        with self._lock:
            data = deepcopy(self._read())
            _add_monitors(data, self.unsaved_monitors)  # the file does not have them yet
            self.data = data
            return self.data
