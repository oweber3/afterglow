"""Mock Afterglow server: speaks message format v1 with made-up music.

Same host, port and paths as the real backend (127.0.0.1:8765, /ws, /art/<id>.jpg)
and it serves the repo's web/ folder at / the same way, so a view is at
http://127.0.0.1:8765/views/<name>/ and shared modules at /shared/... Stop the
real backend first (same port).

    python mock/feed.py
    python mock/feed.py --track 1 --position 20000 --paused --port 8766
    python mock/feed.py --motion     (tracks carry a made-up motion artwork video; needs ffmpeg)

Keys (when run in a terminal): space pause/resume, left/right seek -/+10 s,
n next track, b previous track, q quit.
Control for tests: POST /mock/control with JSON, GET /mock/state. See mock/README.md.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(ROOT))

from afterglow.config import merge_song_offsets, merge_text_scale_views, validate_setting as validate_backend_setting
from afterglow.lights.discovery import lan_host
from afterglow.lyrics import cache_key
from afterglow.protocol import LIGHTS_DEFAULTS, clamp_volume, duet_fields, lights_msg, lights_settings_fields
from afterglow.viewoptions import VIEW_OPTION_DEFAULTS, VIEW_OPTIONS

WEB_DIR = ROOT / "web"
ART_NAME = re.compile(r"^[0-9a-f]{12}\.jpg$")
STATUSES = ("loading", "synced", "plain", "instrumental", "not_found")
AUDIO_HZ = 30
AUDIO_BANDS = 24  # `spectrum` in the audio message: as many bands as the backend sends
BEAT_EVERY_MS = 500
HEARTBEAT_MS = 2000
MAX_OFFSET_MS = 10000
STATUS_MIN_INTERVAL_MS = 1000
VERSION = "mock"
MOCK_SOURCE_APP = "Mock Feed"  # status/track source_app until /mock/control sets another
MAX_DISCONNECT_MS = 120_000  # /mock/control disconnect_ms upper bound
VIEWS = ("kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass", "notifications", "liquid", "map", "eclipse", "album_art", "off")
CONTROL_ACTIONS = ("play_pause", "next", "previous", "seek", "shuffle", "repeat", "volume")
REPEAT_NEXT = {"none": "list", "list": "track", "track": "none"}  # the repeat control's cycle
GLOW_STYLES = ("orbit", "pulse", "drift", "ambient")
GLOW_DEFAULTS = {"glow_enabled": True, "glow_style": "orbit", "glow_border_px": 6,
                 "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7}
# The bubbles view's options (settings window), with their allowed values.
# (The clock and song font styles are carried here too: same kind of choice.)
FONT_STYLES = ("system", "rounded", "clean", "thin", "serif", "condensed", "heros")
# (So are the other views' backgrounds, *_background: black, blurred album art, album colours or the
# sharp album art, "cover", which the Album view does not have.)
BACKGROUNDS = ("black", "art", "color", "cover")
ALBUM_BACKGROUNDS = ("black", "art", "color")
VIEW_BACKGROUND_DEFAULTS = {"kinetic_background": "black", "constellation_background": "black",
                            "ribbon_background": "black", "neon_background": "black",
                            "cascade_background": "black", "album_background": "color",
                            "lens_background": "black", "glass_background": "black"}
# (And the lyric font, alignment and extra layer of every lyric view: "view" = each view's own.)
LYRICS_FONTS = ("view",) + FONT_STYLES
LYRICS_ALIGNS = ("view", "left", "center")
LYRICS_EXTRAS = ("off", "translation", "roman")
LYRIC_STYLE_DEFAULTS = {"lyrics_font": "view", "lyrics_align": "view", "lyrics_extra": "off"}
# (And the hover player bar's look: how long it stays, where it sits, how big it is.)
CONTROLBAR_CHOICES = {"controlbar_hide": ("fast", "normal", "slow", "never"),
                      "controlbar_position": ("bottom", "top"), "controlbar_size": ("normal", "compact")}
CONTROLBAR_DEFAULTS = {"controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal"}
# (And the render quality: auto, full or balanced; the views resolve auto themselves.)
RENDER_QUALITIES = ("auto", "full", "balanced")
RENDER_DEFAULTS = {"render_quality": "auto"}
BUBBLES_DEFAULTS = {"bubbles_header": "song", "bubbles_background": "black",
                    "bubbles_clock_font": "rounded", "bubbles_song_font": "system",
                    **VIEW_BACKGROUND_DEFAULTS, **LYRIC_STYLE_DEFAULTS, **CONTROLBAR_DEFAULTS,
                    **RENDER_DEFAULTS}
BUBBLES_CHOICES = {"bubbles_header": ("song", "clock", "both", "none"),
                   "bubbles_background": BACKGROUNDS,
                   "bubbles_clock_font": FONT_STYLES, "bubbles_song_font": FONT_STYLES,
                   **{key: BACKGROUNDS for key in VIEW_BACKGROUND_DEFAULTS},
                   "album_background": ALBUM_BACKGROUNDS,
                   "lyrics_font": LYRICS_FONTS, "lyrics_align": LYRICS_ALIGNS,
                   "lyrics_extra": LYRICS_EXTRAS, **CONTROLBAR_CHOICES,
                   "render_quality": RENDER_QUALITIES}
# Look options (settings window); the views use them, the mock just carries them.
# Each view's own look options (album_layout, lens_tilt, ...) too: the same list and rules as the
# backend (web/shared/data/viewoptions.json, read by afterglow/viewoptions.py).
# lyrics_text_scale_views: the lyric size per view ({"bubbles": 1.15}); a set_settings patch merges
# into it (None removes a view), as in the backend.
LOOK_DEFAULTS = {"bubbles_place_card": True, "lyrics_text_scale": 1.0, "accent_color": "album",
                 "bubbles_map_moments": True, "lyrics_text_scale_views": {}, **VIEW_OPTION_DEFAULTS}
TEXT_SCALE_RANGE = (0.75, 1.5)
HEX_COLOR = re.compile(r"^#[0-9a-f]{6}$")
# Made-up "motion artwork" (the real backend's optional, unofficial feature):
# a few seconds of a colour-cycling gradient, made once with ffmpeg. Never a
# real Apple video.
MOTION_DIR = Path(tempfile.gettempdir()) / "afterglow-mock-motion"
MOTION_FILES = {"square": ("mock-square.mp4", 320, 320), "tall": ("mock-tall.mp4", 240, 320)}

# --- made-up tracks, original lyrics ------------------------------------------
# Each track: instrumental intro (first line starts late), a gap line (""),
# a fast section (short lines), and a line naming a real city.
# lines: (start_seconds, text); "" is an instrumental gap. A line ends where the
# next starts; the last ends at the track's end.
# word_times (tracks 1 and 2: word-synced; track 0 stays line-only, like a song
# LRCLIB has no word timing for): line start -> (start of each word, end of the
# sung line), in seconds, hand-written. On slow lines the singing ends well
# before the next line.

TRACKS: list[dict[str, Any]] = [
    {
        "id": "a1c0de000001", "title": "Paper Lanterns", "artist": "The Quiet Engines",
        "album": "Static Gardens", "duration_ms": 64000, "color": "#8a4fff",
        "palette": ["#8a4fff", "#4b2a99", "#d9b8ff"],
        "palette_sides": {
            "top": ["#9b62ff", "#8a4fff", "#7942e6", "#6636cc", "#572eb3", "#4b2a99"],
            "right": ["#4b2a99", "#5c34b0", "#7648cc", "#9666e3", "#b88ef2", "#d9b8ff"],
            "bottom": ["#d9b8ff", "#c79ef7", "#b07fe8", "#9a63db", "#8a4fff", "#7a44e0"],
            "left": ["#7a44e0", "#8e59f2", "#a577fa", "#b890ff", "#a775ff", "#9b62ff"],
        },
        "lines": [
            (6.0, "Paper lanterns on the water tonight"),
            (10.5, "Drifting slowly out of reach"),
            (15.0, "Every little flame a borrowed light"),
            (19.5, "Whispering along the beach"),
            (24.0, ""),
            (27.0, "We left Lisbon on the morning train"),
            (32.0, "Counting rooftops in the rain"),
            (36.0, "Hold on hold on the tide is turning"),
            (37.5, "Run run run we are not done burning"),
            (39.0, "Light it up and let it go"),
            (40.2, "Faster than the river flows"),
            (41.4, "Never slow never slow"),
            (42.6, "Spark and ember spin and glow"),
            (43.8, "Dancing in the dark below"),
            (46.0, "Morning will find us somewhere new"),
            (51.0, "Wearing the glow of what we knew"),
            (57.0, "Paper lanterns fading through"),
        ],
    },
    {
        "id": "a1c0de000002", "title": "Neon Weather", "artist": "Marlow Vance",
        "album": "Low Orbit", "duration_ms": 70000, "color": "#ff9f1c",
        "palette": ["#ff9f1c", "#c4470a", "#ffe0a3"],
        "palette_sides": {
            "top": ["#ff9f1c", "#ff8d17", "#f27512", "#e05c0d", "#cf4f0b", "#c4470a"],
            "right": ["#c4470a", "#d65d18", "#e87c32", "#f59d56", "#fcc07e", "#ffe0a3"],
            "bottom": ["#ffe0a3", "#ffd082", "#ffbf5e", "#ffb03d", "#ff9f1c", "#f58e18"],
            "left": ["#f58e18", "#ff9f1c", "#ffb245", "#ffc66e", "#ffb347", "#ff9f1c"],
        },
        "lines": [
            (8.0, "Rain on the signs turns the street electric"),
            (13.0, "Puddles are painting the night in pink"),
            (18.0, "Nobody's rushing nobody's restless"),
            (23.0, "We're just two shadows learning to blink"),
            (28.0, ""),
            (31.0, "Last night in Tokyo the sky ran slow"),
            (36.0, "Every crossing hummed a different tune"),
            (41.0, "Stay for the weather stay for the glow"),
            (43.0, "Flicker flash and flicker flash"),
            (44.2, "Taxi lights in a silver splash"),
            (45.4, "Drip drop sparkle pop"),
            (46.6, "Turn the corner never stop"),
            (47.8, "Buzz and hum and spin and spin"),
            (49.0, "Let the whole bright city in"),
            (52.0, "Everything's softer when the lights hang low"),
            (58.0, "Neon weather don't let go"),
        ],
        "word_times": {
            8.0: ([8.00, 8.42, 8.66, 8.84, 9.40, 9.82, 10.04, 10.48], 11.90),
            13.0: ([13.00, 13.62, 13.90, 14.55, 14.78, 15.30, 15.52], 16.60),
            18.0: ([18.00, 18.75, 19.60, 20.35], 21.50),
            23.0: ([23.00, 23.38, 23.70, 24.10, 24.80, 25.40, 25.62], 26.90),
            31.0: ([31.00, 31.40, 31.80, 32.00, 32.70, 32.92, 33.40, 33.80], 35.10),
            36.0: ([36.00, 36.55, 37.20, 37.75, 37.95, 38.70], 39.80),
            41.0: ([41.00, 41.22, 41.38, 41.55, 41.95, 42.15, 42.30, 42.48], 42.95),
            43.0: ([43.00, 43.30, 43.55, 43.70, 43.95], 44.15),
            44.2: ([44.20, 44.45, 44.70, 44.82, 44.92, 45.15], 45.38),
            45.4: ([45.40, 45.65, 45.90, 46.25], 46.55),
            46.6: ([46.60, 46.85, 47.00, 47.30, 47.52], 47.78),
            47.8: ([47.80, 48.00, 48.12, 48.35, 48.48, 48.68, 48.80], 48.98),
            49.0: ([49.00, 49.25, 49.40, 49.75, 50.10, 50.55], 51.20),
            52.0: ([52.00, 52.80, 53.45, 53.70, 53.90, 54.40, 54.85], 56.20),
            58.0: ([58.00, 58.60, 59.30, 59.70, 60.10], 62.50),
        },
    },
    {
        "id": "a1c0de000003", "title": "Slow Cartography", "artist": "Ines Calloway",
        "album": "Fold Lines", "duration_ms": 66000, "color": "#2ec4b6",
        "palette": ["#2ec4b6", "#0b6e6a", "#bff5ee"],
        "palette_sides": {
            "top": ["#2ec4b6", "#25b2a6", "#1d9f96", "#168d86", "#107c77", "#0b6e6a"],
            "right": ["#0b6e6a", "#1f8580", "#42a19b", "#6cc0b9", "#97dcd4", "#bff5ee"],
            "bottom": ["#bff5ee", "#a1eae0", "#7fded2", "#5ed2c5", "#40c9ba", "#2ec4b6"],
            "left": ["#2ec4b6", "#44cfc2", "#65dcd0", "#4ecfc2", "#39c8ba", "#2ec4b6"],
        },
        "lines": [
            (10.0, "I drew a map with a trembling hand"),
            (15.0, "Rivers where the creases bend"),
            (20.0, "Every road led back to you"),
            (25.0, ""),
            (28.0, "From Chicago wind to desert sand"),
            (33.0, "I carried every town I planned"),
            (37.0, "Left right left right on we go"),
            (38.3, "Over hills and through the snow"),
            (39.6, "Quick quick step by step"),
            (40.9, "Count the miles the ones we kept"),
            (42.2, "Skip and stride and run and roam"),
            (43.5, "Every road is leading home"),
            (46.0, "Fold the paper small and keep it near"),
            (52.0, "The only place on earth is here"),
            (58.0, "Slow cartography"),
        ],
        "word_times": {
            10.0: ([10.00, 10.25, 10.60, 10.75, 11.20, 11.45, 11.60, 12.30], 13.40),
            15.0: ([15.00, 15.70, 16.10, 16.35, 17.10], 18.20),
            20.0: ([20.00, 20.60, 21.00, 21.35, 21.80, 22.05], 23.40),
            28.0: ([28.00, 28.30, 29.10, 29.60, 29.80, 30.50], 31.70),
            33.0: ([33.00, 33.25, 33.85, 34.40, 35.00, 35.25], 36.20),
            37.0: ([37.00, 37.18, 37.36, 37.54, 37.75, 37.92, 38.05], 38.28),
            38.3: ([38.30, 38.55, 38.80, 38.95, 39.20, 39.32], 39.58),
            39.6: ([39.60, 39.85, 40.10, 40.40, 40.55], 40.88),
            40.9: ([40.90, 41.15, 41.28, 41.55, 41.68, 41.88, 42.00], 42.18),
            42.2: ([42.20, 42.42, 42.55, 42.85, 42.98, 43.18, 43.30], 43.48),
            43.5: ([43.50, 43.85, 44.15, 44.30, 44.75], 45.40),
            46.0: ([46.00, 46.40, 46.60, 47.20, 47.70, 47.90, 48.30, 48.50], 49.60),
            52.0: ([52.00, 52.25, 52.70, 53.20, 53.45, 53.90, 54.15], 55.60),
            58.0: ([58.00, 58.80], 61.50),
        },
    },
    {
        "id": "a1c0de000004", "title": "夜の駅", "artist": "Mina Kuroda",
        "album": "Midnight Timetable", "duration_ms": 66000, "color": "#e05a9a",
        "palette": ["#e05a9a", "#7b2654", "#ffd1e6"],
        "palette_sides": {
            "top": ["#e05a9a", "#cb4f8b", "#b6447d", "#a1396f", "#8d2f61", "#7b2654"],
            "right": ["#7b2654", "#943f6d", "#b05f8b", "#cb84ab", "#e5aad0", "#ffd1e6"],
            "bottom": ["#ffd1e6", "#f8b9d6", "#f19fc5", "#eb86b5", "#e56ea6", "#e05a9a"],
            "left": ["#e05a9a", "#e872ab", "#ef8cbd", "#ea78af", "#e568a3", "#e05a9a"],
        },
        "translation_lang": "en",
        "roman_lang": "ja-Latn",
        "lines": [
            (7.0, "白い 息が 空へ 消える"),
            (12.0, "遠い 時計 静かに 鳴る"),
            (17.0, "誰も いない ホームの 端"),
            (22.0, ""),
            (25.0, "京都 発の 最終 列車"),
            (30.0, "窓の 灯り 近づく 音"),
            (35.0, "急げ 急げ 風が 吹く"),
            (36.4, "走れ 走れ 星の 下"),
            (37.7, "光 揺れて ベルが 響く"),
            (39.0, "ドアが 開く 今 乗ろう"),
            (40.3, "街の 灯が 流れて ゆく"),
            (44.0, "新しい 朝を 乗せて"),
            (51.0, "夜の 駅は 遠くなる"),
            (57.0, "静かな 風の 中へ"),
        ],
        "word_times": {
            7.0: ([7.00, 7.70, 8.40, 9.20], 10.40),
            12.0: ([12.00, 12.70, 13.50, 14.40], 15.60),
            17.0: ([17.00, 17.70, 18.40, 19.30], 20.50),
            25.0: ([25.00, 25.80, 26.60, 27.50], 28.80),
            30.0: ([30.00, 30.80, 31.60, 32.50], 33.70),
            35.0: ([35.00, 35.35, 35.70, 36.05], 36.35),
            36.4: ([36.40, 36.72, 37.04, 37.36], 37.65),
            37.7: ([37.70, 38.02, 38.34, 38.66], 38.95),
            39.0: ([39.00, 39.32, 39.64, 39.96], 40.25),
            40.3: ([40.30, 40.65, 41.00, 41.38], 41.75),
            44.0: ([44.00, 45.20, 46.50], 48.20),
            51.0: ([51.00, 52.10, 53.30], 55.20),
            57.0: ([57.00, 58.30, 59.80], 62.50),
        },
        "translations": {
            7.0: "White breath fades into the sky",
            12.0: "A distant clock rings quietly",
            17.0: "At the edge of an empty platform",
            25.0: "The last train out of Kyoto",
            30.0: "Window lights and the approaching sound",
            35.0: "Hurry hurry the wind blows",
            36.4: "Run run beneath the stars",
            37.7: "Lights shimmer and the bell rings out",
            39.0: "The doors open let us board now",
            40.3: "The city lights drift past",
            44.0: "Carrying a brand new morning",
            51.0: "The night station grows far behind",
            57.0: "Into the quiet wind",
        },
        "romans": {
            7.0: "shiroi iki ga sora e kieru",
            12.0: "tooi tokei shizuka ni naru",
            17.0: "dare mo inai hoomu no hashi",
            25.0: "Kyouto hatsu no saishuu ressha",
            30.0: "mado no akari chikazuku oto",
            35.0: "isoge isoge kaze ga fuku",
            36.4: "hashire hashire hoshi no shita",
            37.7: "hikari yurete beru ga hibiku",
            39.0: "doa ga hiraku ima norou",
            40.3: "machi no hi ga nagarete yuku",
            44.0: "atarashii asa o nosete",
            51.0: "yoru no eki wa tooku naru",
            57.0: "shizuka na kaze no naka e",
        },
        "word_romans": {
            7.0: ["shiroi", "iki ga", "sora e", "kieru"],
            12.0: ["tooi", "tokei", "shizuka ni", "naru"],
            17.0: ["dare mo", "inai", "hoomu no", "hashi"],
            25.0: ["Kyouto", "hatsu no", "saishuu", "ressha"],
            30.0: ["mado no", "akari", "chikazuku", "oto"],
            35.0: ["isoge", "isoge", "kaze ga", "fuku"],
            36.4: ["hashire", "hashire", "hoshi no", "shita"],
            37.7: ["hikari", "yurete", "beru ga", "hibiku"],
            39.0: ["doa ga", "hiraku", "ima", "norou"],
            40.3: ["machi no", "hi ga", "nagarete", "yuku"],
            44.0: ["atarashii", "asa o", "nosete"],
            51.0: ["yoru no", "eki wa", "tooku naru"],
            57.0: ["shizuka na", "kaze no", "naka e"],
        },
    },
    {
        "id": "a1c0de000005", "title": "The Folded Dawn", "artist": "Juniper Vale & Silver Loom",
        "album": "Small Hours", "duration_ms": 42000, "color": "#9368dc",
        "palette": ["#9368dc", "#206c80", "#bce7e8"],
        "palette_sides": {
            "top": ["#9368dc", "#7b69c9", "#626ab6", "#4a6aa3", "#336b91", "#206c80"],
            "right": ["#206c80", "#3a8395", "#589cab", "#78b6c0", "#9acfd5", "#bce7e8"],
            "bottom": ["#bce7e8", "#b4cde5", "#acb3e2", "#a399e0", "#9b80de", "#9368dc"],
            "left": ["#9368dc", "#8478d6", "#7487cf", "#7e7ed5", "#8972d9", "#9368dc"],
        },
        "lines": [
            (6.0, "I stitched a paper sun"),
            (10.0, "Kept it in my sleeve"),
            (15.0, "I'll pin it to the sky"),
            (20.0, "We can wake the blue"),
            (25.0, ""),
            (29.0, "Save a seam for rain"),
            (30.4, "Button up the clouds"),
            (31.8, "Bilbao rain rolls in"),
            (33.2, "Keep one corner dry"),
            (34.6, "We'll fold the dawn again"),
        ],
        "singers": {6.0: 1, 10.0: 1, 15.0: 2, 20.0: 0, 29.0: 2,
                    30.4: 1, 31.8: 2, 33.2: 1, 34.6: 0},
        "word_times": {
            6.0: ([6.0, 6.3, 6.7, 7.1, 7.5], 8.7),
            10.0: ([10.0, 10.4, 10.8, 11.3, 11.8], 13.5),
            15.0: ([15.0, 15.3, 15.7, 16.0, 16.3, 16.7], 18.7),
            20.0: ([20.0, 20.4, 20.9, 21.5, 22.0], 23.7),
            29.0: ([29.0, 29.2, 29.4, 29.7, 29.9], 30.3),
            30.4: ([30.4, 30.7, 31.0, 31.2], 31.7),
            31.8: ([31.8, 32.1, 32.4, 32.7], 33.1),
            33.2: ([33.2, 33.4, 33.7, 34.0], 34.5),
            34.6: ([34.6, 35.0, 35.3, 35.7, 36.0], 38.5),
        },
        "background": {
            15.0: [("Higher", 16.2, 17.2), ("still", 17.5, 19.3)],
            34.6: [("Fold", 35.7, 36.3), ("the", 36.3, 36.6), ("light", 36.6, 39.0)],
        },
    },
]

def _run(start: float, count: int, step: float) -> list[float]:
    """Evenly spaced word starts, in seconds (the fast bursts of the track below)."""
    return [round(start + i * step, 3) for i in range(count)]


# A fast made-up song for judging smooth word-by-word motion (the Lens wheel): bursts of five to
# seven short words a second, a line change in the middle of a burst, and slower lines between.
TRACKS.append({
    "id": "a1c0de000005", "title": "Metronome Heart", "artist": "Fast Lane Choir",
    "album": "Quarter Notes", "duration_ms": 40000, "color": "#ff7a3d",
    "palette": ["#ff7a3d", "#8c3410", "#ffd2b8"],
    "palette_sides": {
        "top": ["#ff7a3d", "#e86b33", "#d05d2a", "#b94f21", "#a24118", "#8c3410"],
        "right": ["#8c3410", "#a44f2c", "#bc6d4c", "#d38e6f", "#eab093", "#ffd2b8"],
        "bottom": ["#ffd2b8", "#ffc09e", "#ffae85", "#ff9b6c", "#ff8a54", "#ff7a3d"],
        "left": ["#ff7a3d", "#ff8d57", "#ffa274", "#ff9460", "#ff864e", "#ff7a3d"],
    },
    "lines": [
        (6.0, "Slow tide under a silver moon"),
        (10.0, "we go go go now on and on"),
        (11.3, "run run run to the top of the hill"),
        (12.6, "and we do it all again and again"),
        (13.85, "hey hey hey we say yes yes yes"),
        (16.0, "Hold the light and let it ring"),
        (20.0, ""),
        (23.0, "tick tock tick tock stop and go"),
        (24.3, "up we go and on we roll"),
        (25.5, "Tokyo trains go by so fast"),
        (26.8, "ba da ba da ba da dee"),
        (28.2, "Slow it down and let it fade"),
    ],
    "word_times": {
        6.0: ([6.0, 6.6, 7.2, 7.6, 8.2, 8.7], 9.6),
        10.0: (_run(10.0, 8, 0.15), 11.2),
        11.3: (_run(11.3, 9, 0.14), 12.55),
        12.6: (_run(12.6, 8, 0.15), 13.8),
        13.85: (_run(13.85, 8, 0.14), 15.0),
        16.0: ([16.0, 16.5, 17.0, 17.3, 17.8, 18.1, 18.5], 19.2),
        23.0: (_run(23.0, 7, 0.16), 24.1),
        24.3: (_run(24.3, 7, 0.17), 25.45),
        25.5: (_run(25.5, 6, 0.2), 26.7),
        26.8: (_run(26.8, 7, 0.14), 27.8),
        28.2: ([28.2, 28.8, 29.2, 29.7, 30.1, 30.4, 30.8], 31.6),
    },
})

MONITORS = [
    {"id": "ACR1202-2e552a", "name": "XV275U F5", "primary": True, "x": 0, "y": 0,
     "width": 2560, "height": 1440, "rotation": 0, "orientation": "landscape", "scale": 1.0,
     "view": "kinetic", "enabled": True, "active": True},
    {"id": "GSM5CE4-863495", "name": "LG ULTRAGEAR", "primary": False, "x": -2560, "y": 0,
     "width": 2560, "height": 1440, "rotation": 0, "orientation": "landscape", "scale": 1.0,
     "view": "album_art", "enabled": True, "active": True},
    {"id": "AUS2489-401af5", "name": "VG249Q3A", "primary": False, "x": 2560, "y": 92,
     "width": 1080, "height": 1920, "rotation": 270, "orientation": "portrait", "scale": 1.0,
     "view": "bubbles", "enabled": True, "active": True},
]


def _ms(seconds: float) -> int:
    return int(round(seconds * 1000))


def build_lines(spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Lines as in the `lyrics` message. Word-synced tracks also get, per sung
    line, `words` ([{text, start_ms, end_ms, roman?}]) and `sung_end_ms`.
    Tracks with translations or romanisations also carry `translation` and `roman`."""
    rows = [(_ms(s), text) for s, text in spec["lines"]]
    times = spec.get("word_times", {})
    translations = spec.get("translations", {})
    romans = spec.get("romans", {})
    word_romans = spec.get("word_romans", {})
    singers = spec.get("singers", {})
    background = spec.get("background", {})
    out = []
    for i, ((start, text), (start_s, _)) in enumerate(zip(rows, spec["lines"])):
        end = rows[i + 1][0] if i + 1 < len(rows) else spec["duration_ms"]
        line: dict[str, Any] = {"start_ms": start, "end_ms": end, "text": text}
        if text and start_s in times:
            starts, sung_end = times[start_s]
            words = text.split()
            assert len(words) == len(starts), f"word_times for {text!r}"
            ends = [_ms(s) for s in starts[1:]] + [_ms(sung_end)]
            line["sung_end_ms"] = _ms(sung_end)
            w_romans = word_romans.get(start_s)
            if w_romans is not None:
                assert len(w_romans) == len(words), f"word_romans for {text!r}"
            line["words"] = [
                {
                    "text": w,
                    "start_ms": _ms(s),
                    "end_ms": e,
                    **({"roman": r} if r else {}),
                }
                for w, s, e, r in zip(words, starts, ends, w_romans or [None] * len(words))
            ]
        if text:
            if start_s in translations and translations[start_s]:
                line["translation"] = translations[start_s]
            if start_s in romans and romans[start_s]:
                line["roman"] = romans[start_s]
            if start_s in singers:
                line["singer"] = singers[start_s]
            if start_s in background:
                bg = background[start_s]
                line["bg"] = {
                    "text": " ".join(w for w, _, _ in bg),
                    "start_ms": _ms(bg[0][1]), "end_ms": _ms(bg[-1][2]),
                    "words": [{"text": w, "start_ms": _ms(s), "end_ms": _ms(e)} for w, s, e in bg],
                }
        out.append(line)
    return out


def word_synced(spec: dict[str, Any]) -> bool:
    return bool(spec.get("word_times"))


def plain_text(spec: dict[str, Any]) -> str:
    return "\n".join(t for _, t in spec["lines"] if t)


_art_cache: dict[str, bytes] = {}


def make_motion_videos(out_dir: Path = MOTION_DIR) -> str | None:
    """Make the test videos (once). Returns None when ready, else why not."""
    if all((out_dir / f).is_file() for f, _, _ in MOTION_FILES.values()):
        return None
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return "ffmpeg is not on PATH, so the mock cannot make its test video; motion stays off"
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, w, h in MOTION_FILES.values():
        tmp = out_dir / f"tmp-{name}"
        # A two-colour gradient whose hue turns once in 4 s: loops seamlessly.
        src = (f"gradients=s={w}x{h}:d=4:r=30:speed=0.00001:nb_colors=2:c0=0x8a4fff:c1=0xff9f1c"
               f":x0=0:y0=0:x1={w}:y1={h},hue=H=2*PI*t/4,format=yuv420p")
        cmd = [ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", src, "-an", "-c:v", "libx264",
               "-preset", "veryfast", "-crf", "28", "-movflags", "+faststart", str(tmp)]
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=60)
            os.replace(tmp, out_dir / name)
        except (OSError, subprocess.SubprocessError) as e:
            return f"ffmpeg could not make the test video ({type(e).__name__}); motion stays off"
    return None


def art_jpeg(track_id: str) -> bytes | None:
    spec = next((t for t in TRACKS if t["id"] == track_id), None)
    if spec is None:
        return None
    if track_id not in _art_cache:
        buf = io.BytesIO()
        Image.new("RGB", (600, 600), spec["color"]).save(buf, "JPEG", quality=90)
        _art_cache[track_id] = buf.getvalue()
    return _art_cache[track_id]


def fake_spectrum(elapsed_ms: float, since_beat_ms: float) -> list[float]:
    """A made-up 24-band spectrum (bass first) that moves like a song: a kick
    on the low bands at every beat, a slow swell that rolls across the middle
    and shimmer on top, each band out of phase with its neighbours."""
    spectrum = []
    kick = math.exp(-since_beat_ms / 160.0)
    for i in range(AUDIO_BANDS):
        swell = .5 + .5 * math.sin(elapsed_ms / 520.0 - i * .42)
        shimmer = .5 + .5 * math.sin(elapsed_ms / 210.0 + i * 1.1)
        value = .08 + .52 * swell * math.exp(-i / 14.0) + .70 * kick * math.exp(-i / 4.0)
        value += .30 * shimmer * (i / AUDIO_BANDS) ** 1.5
        spectrum.append(round(max(0.0, min(1.0, value)), 2))
    return spectrum


def now_ms() -> int:
    return int(time.time() * 1000)


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def validate_setting(key: str, value: Any) -> tuple[bool, Any]:
    """set_settings rules, same as the backend's: offset clamped, other
    out-of-range or wrongly typed values rejected."""
    if key == "lyrics_offset_ms":
        n = _number(value)
        return (False, None) if n is None else (True, max(-MAX_OFFSET_MS, min(MAX_OFFSET_MS, int(round(n)))))
    if key in ("reduced_motion", "glow_enabled", "all_monitors_enabled", "bubbles_place_card",
               "bubbles_map_moments"):
        return isinstance(value, bool), value
    if key == "glow_style":
        return value in GLOW_STYLES, value
    if key in BUBBLES_CHOICES:
        return isinstance(value, str) and value in BUBBLES_CHOICES[key], value
    if key == "glow_border_px":
        n = _number(value)
        return (True, int(n)) if n is not None and n == int(n) and 4 <= n <= 8 else (False, None)
    if key in ("glow_brightness", "glow_beat_sensitivity"):
        n = _number(value)
        return (True, n) if n is not None and 0 <= n <= 1 else (False, None)
    if key == "lyrics_text_scale":
        n = _number(value)
        return (True, n) if n is not None and TEXT_SCALE_RANGE[0] <= n <= TEXT_SCALE_RANGE[1] else (False, None)
    if key == "accent_color":
        return isinstance(value, str) and (value == "album" or bool(HEX_COLOR.match(value))), value
    if key in VIEW_OPTIONS or key == "lyrics_text_scale_views":
        return validate_backend_setting(key, value)
    return False, None


# --- state ---------------------------------------------------------------------

class State:
    """Shared player state. Mutations mark what changed in `dirty`; flush() sends it."""

    def __init__(self, track: int | None = 0, playing: bool = True,
                 position_ms: int = 0, offset_ms: int = 0, lyrics_status: str = "auto",
                 reduced_motion: bool = False, motion: bool = False):
        self.track_index = track
        self.playing = playing
        self.base_pos = 0
        self.base_at = now_ms()
        self.offset_ms = offset_ms
        self.song_offsets_ms: dict[str, int] = {}
        self.reduced_motion = reduced_motion
        self.glow: dict[str, Any] = dict(GLOW_DEFAULTS)
        self.bubbles: dict[str, str] = dict(BUBBLES_DEFAULTS)
        self.look: dict[str, Any] = {**LOOK_DEFAULTS, "lyrics_text_scale_views": {}}
        self.lights_settings = lights_settings_fields({})
        self.lyrics_status = lyrics_status  # "auto" or one of STATUSES
        self.controls = {a: True for a in CONTROL_ACTIONS}  # what the fake player supports
        self.shuffle = False
        self.repeat = "none"
        self.volume = 0.6  # the fake player's volume (0..1), echoed back in playback
        self.all_monitors_enabled = True
        self.monitors = [dict(m) for m in MONITORS]
        self.motion = motion  # tracks carry `motion` (the test videos must exist)
        # Connection states for the desktop app's home window (status fields;
        # see mock/README.md). The player's app id, as SMTC would report it.
        self.source_app = MOCK_SOURCE_APP
        self.apple_music_open: bool | None = None
        self.apple_music_installed: bool | None = None
        self.offline_until = 0.0  # time.monotonic(): refuse WebSocket clients until then
        self.dirty: set[str] = set()
        self.set_position(position_ms)
        # Why the next playback message goes out ("" = heartbeat or track change).
        self.reason = ""

    @property
    def spec(self) -> dict[str, Any] | None:
        return None if self.track_index is None else TRACKS[self.track_index]

    @property
    def is_playing(self) -> bool:
        return self.playing and self.spec is not None

    def position(self) -> int:
        spec = self.spec
        if spec is None:
            return 0
        pos = self.base_pos + (now_ms() - self.base_at) if self.playing else self.base_pos
        return max(0, min(pos, spec["duration_ms"]))

    def set_position(self, ms: int) -> None:
        spec = self.spec
        top = spec["duration_ms"] if spec else 0
        self.base_pos = max(0, min(int(ms), top))
        self.base_at = now_ms()
        self.reason = "seek"
        self.dirty.add("playback")

    def set_playing(self, playing: bool) -> None:
        self.base_pos = self.position()
        self.base_at = now_ms()
        if playing != self.playing and self.reason != "seek":  # a seek in the same message wins
            self.reason = "play" if playing else "pause"
        self.playing = playing
        self.dirty.add("playback")

    def set_track(self, index: int | None) -> None:
        self.track_index = index
        self.lyrics_status = "auto"
        self.base_pos, self.base_at = 0, now_ms()
        self.reason = ""
        self.dirty |= {"track", "playback"}

    def step_track(self, delta: int) -> None:
        cur = self.track_index if self.track_index is not None else 0
        self.set_track((cur + delta) % len(TRACKS))
        self.playing = True

    def set_lyrics_status(self, status: str) -> None:
        self.lyrics_status = status
        self.dirty.add("lyrics")

    def set_offset(self, ms: int) -> None:
        self.offset_ms = max(-MAX_OFFSET_MS, min(MAX_OFFSET_MS, int(ms)))
        self.dirty.add("settings")

    def set_reduced_motion(self, on: bool) -> None:
        self.reduced_motion = bool(on)
        self.dirty.add("settings")

    def effective_controls(self) -> dict[str, bool]:
        """Nothing playing: nothing to control."""
        return {a: self.spec is not None and self.controls[a] for a in CONTROL_ACTIONS}

    def control(self, action: Any, position_ms: Any = None, *, level: Any = None) -> bool:
        """A client's `control` message. Unknown or unsupported: ignored (False)."""
        if action not in CONTROL_ACTIONS or not self.effective_controls()[action]:
            return False
        if action == "play_pause":
            self.set_playing(not self.playing)
        elif action == "seek":
            n = _number(position_ms)
            if n is None:
                return False
            self.set_position(int(n))  # clamped to [0, duration]
        elif action in ("next", "previous"):
            self.step_track(1 if action == "next" else -1)
        elif action == "shuffle":
            self.shuffle = not self.shuffle
            self.dirty.add("playback")
        elif action == "volume":
            volume = clamp_volume(level)
            if volume is None:
                return False
            self.volume = round(volume, 2)
            self.dirty.add("playback")
        else:  # repeat: none -> list -> track -> none
            self.repeat = REPEAT_NEXT[self.repeat]
            self.dirty.add("playback")
        return True

    def set_settings(self, changes: Any) -> list[str]:
        """A client's `set_settings`: each key validated on its own (not saved
        to disk). Returns the rejected keys; settings and monitors go out."""
        if not isinstance(changes, dict):
            return ["settings"]
        rejected = []
        for key, value in changes.items():
            if key == "monitors":
                rejected += self._set_monitors(value)
                continue
            if key == "song_offsets_ms":
                ok, patch = validate_backend_setting(key, value)
                if ok:
                    self.song_offsets_ms = merge_song_offsets(self.song_offsets_ms, patch)
                else:
                    rejected.append(key)
                continue
            if key in LIGHTS_DEFAULTS:
                ok, v = validate_backend_setting(key, value)
                if ok:
                    self.lights_settings[key] = v
                else:
                    rejected.append(key)
                continue
            ok, v = validate_setting(key, value)
            if key not in GLOW_DEFAULTS and key not in BUBBLES_DEFAULTS and key not in LOOK_DEFAULTS and key not in (
                    "lyrics_offset_ms", "reduced_motion", "all_monitors_enabled"):
                continue  # unknown key: ignored
            if not ok:
                rejected.append(key)
            elif key == "lyrics_offset_ms":
                self.offset_ms = v
            elif key == "reduced_motion":
                self.reduced_motion = v
            elif key == "all_monitors_enabled":
                self.all_monitors_enabled = v
            elif key in BUBBLES_DEFAULTS:
                self.bubbles[key] = v
            elif key == "lyrics_text_scale_views":
                self.look[key] = merge_text_scale_views(self.look[key], v)
            elif key in LOOK_DEFAULTS:
                self.look[key] = v
            else:
                self.glow[key] = v
        self.dirty |= {"settings", "monitors"}
        return rejected

    def _set_monitors(self, value: Any) -> list[str]:
        if not isinstance(value, dict):
            return ["monitors"]
        rejected = []
        by_id = {m["id"]: m for m in self.monitors}
        for mid, patch in value.items():
            m = by_id.get(mid)
            if m is None or not isinstance(patch, dict):
                rejected.append(f"monitors.{mid}")
                continue
            if "view" in patch:
                if patch["view"] in VIEWS:
                    m["view"] = patch["view"]
                else:
                    rejected.append(f"monitors.{mid}.view")
            if "enabled" in patch:
                if isinstance(patch["enabled"], bool):
                    m["enabled"] = patch["enabled"]
                else:
                    rejected.append(f"monitors.{mid}.enabled")
        return rejected

    def advance_if_ended(self) -> None:
        spec = self.spec
        if spec and self.playing and self.position() >= spec["duration_ms"]:
            self.step_track(1)

    # -- message builders (format v1) --
    def track_msg(self) -> dict[str, Any]:
        s = self.spec
        if s is None:
            return {"v": 1, "type": "track", "track": None}
        track = {
            "id": s["id"], "title": s["title"], "artist": s["artist"], "album": s["album"],
            "duration_ms": s["duration_ms"], "art_url": f"/art/{s['id']}.jpg",
            "color": s["color"], "palette": list(s["palette"]), "source_app": self.source_app,
            "song_key": cache_key(s["title"], s["artist"])}
        if s.get("palette_sides"):
            track["palette_sides"] = {k: list(v) for k, v in s["palette_sides"].items()}
        if self.motion:
            track["motion"] = {v: f"/motion/{f}" for v, (f, _, _) in MOTION_FILES.items()}
        return {"v": 1, "type": "track", "track": track}

    def effective_status(self) -> str:
        if self.spec is None:
            return "not_found"
        return "synced" if self.lyrics_status == "auto" else self.lyrics_status

    def lyrics_msg(self) -> dict[str, Any]:
        s = self.spec
        status = self.effective_status()
        lines = build_lines(s) if s and status == "synced" else []
        plain = plain_text(s) if s and status == "plain" else None
        msg = {
            "v": 1, "type": "lyrics", "track_id": s["id"] if s else None,
            "status": status, "lines": lines, "plain": plain,
            "translation_lang": s.get("translation_lang") if s and status == "synced" else None,
            "roman_lang": s.get("roman_lang") if s and status == "synced" else None,
        }
        if s and status == "synced":
            msg["word_synced"] = word_synced(s)
            msg.update(duet_fields(line.get("singer") for line in lines))
        if s and status in ("synced", "plain", "instrumental"):
            msg["source"] = "mock"
        return msg

    def playback_msg(self, reason: str = "") -> dict[str, Any]:
        """The mock's clock is exact: `rate` is always 1.0 (0 while paused)."""
        s = self.spec
        return {"v": 1, "type": "playback", "track_id": s["id"] if s else None,
                "playing": self.is_playing, "position_ms": self.position(),
                "sampled_at_ms": now_ms(), "controls": self.effective_controls(),
                "shuffle": self.shuffle if s else None, "repeat": self.repeat if s else None,
                "volume": self.volume if s else None,
                "rate": 1.0 if self.is_playing else 0.0, "reason": reason}

    def settings_msg(self) -> dict[str, Any]:
        return {"v": 1, "type": "settings", "lyrics_offset_ms": self.offset_ms,
                "song_offsets_ms": self.song_offsets_ms,
                "reduced_motion": self.reduced_motion, **self.glow, **self.bubbles, **self.look,
                **lights_settings_fields(self.lights_settings)}

    def monitors_msg(self) -> dict[str, Any]:
        on = self.all_monitors_enabled
        return {"v": 1, "type": "monitors", "all_enabled": on,
                "monitors": [{**m, "active": on and m["enabled"] and m["view"] != "off"}
                             for m in self.monitors]}

    def status_msg(self) -> dict[str, Any]:
        s = self.spec
        return {"v": 1, "type": "status", "source_app": self.source_app if s else None,
                "track_title": s["title"] if s else None, "track_artist": s["artist"] if s else None,
                "lyrics_status": self.effective_status(), "audio": "on", "version": VERSION,
                "connected": True, "playing": self.is_playing,
                "apple_music_open": self.apple_music_open,
                "apple_music_installed": self.apple_music_installed}

    def snapshot(self) -> list[dict[str, Any]]:
        """What every client gets on connect, in the order the README promises."""
        return [self.track_msg(), self.lyrics_msg(), self.playback_msg(),
                self.settings_msg(), self.monitors_msg(), self.status_msg()]

    def as_json(self) -> dict[str, Any]:
        return {
            "track": self.track_index, "position_ms": self.position(),
            "playing": self.is_playing, "lyrics_status": self.lyrics_status,
            "lyrics_offset_ms": self.offset_ms, "reduced_motion": self.reduced_motion,
            "controls": dict(self.controls), "shuffle": self.shuffle, "repeat": self.repeat, "volume": self.volume,
            "motion": self.motion, "source_app": self.source_app,
            "apple_music_open": self.apple_music_open,
            "apple_music_installed": self.apple_music_installed,
            **self.glow, **self.bubbles, **self.look,
            "tracks": [{"index": i, "id": t["id"], "title": t["title"],
                        "duration_ms": t["duration_ms"], "word_synced": word_synced(t)}
                       for i, t in enumerate(TRACKS)],
        }


MOCK_BRIDGE = {"id": "001788fffe123456", "name": "Mock Hue Bridge", "host": "192.168.1.20"}
MOCK_TARGETS = [
    {"id": "room:living", "name": "Living room", "kind": "room", "lights": 2},
    {"id": "zone:downstairs", "name": "Downstairs", "kind": "zone", "lights": 3},
    {"id": "light:desk", "name": "Desk lamp", "kind": "light", "lights": 1},
]


class MockLights:
    def __init__(self, hub: Hub, fail: bool):
        self.hub = hub
        self.fail = fail
        self.message = lights_msg("off")
        self.bridges: list[dict[str, Any]] = []
        self.bridge: dict[str, str] | None = None
        self.task: asyncio.Task[None] | None = None

    def request(self, msg: dict[str, Any]) -> None:
        if msg.get("action") in ("discover", "pair", "cancel", "forget"):
            if self.task is not None:
                self.task.cancel()
            self.task = asyncio.create_task(self.run(msg))

    async def set_state(self, state: str, error: str | None = None) -> None:
        msg = lights_msg(state, bridges=self.bridges, bridge=self.bridge,
                         targets=MOCK_TARGETS if self.bridge else [], error=error)
        if msg != self.message:
            self.message = msg
            await self.hub.send_all([msg], "lights")

    async def run(self, msg: dict[str, Any]) -> None:
        action = msg["action"]
        if action == "discover":
            await self.set_state("searching")
            await asyncio.sleep(0.35)
            self.bridges = [MOCK_BRIDGE]
            await self.set_state("connected" if self.bridge else "not_paired")
        elif action == "pair":
            if "host" in msg:
                if not lan_host(msg["host"]):
                    await self.set_state("error", "bad_host")
                    return
            elif not any(b["id"] == msg.get("bridge_id") for b in self.bridges):
                await self.set_state("error", "not_found")
                return
            await self.set_state("press_button")
            await asyncio.sleep(3)
            if self.fail:
                await self.set_state("error", "button_timeout")
            else:
                self.bridge = {k: MOCK_BRIDGE[k] for k in ("id", "name")}
                await self.set_state("connected")
        elif action == "cancel":
            if self.message["state"] in ("press_button", "connecting", "error"):
                enabled = self.hub.state.lights_settings["lights_enabled"]
                await self.set_state("connected" if self.bridge else
                                     "not_paired" if enabled or self.bridges else "off")
        else:
            self.bridge = None
            await self.set_state("not_paired" if self.hub.state.lights_settings["lights_enabled"] else "off")

    async def settings_changed(self, was_enabled: bool) -> None:
        enabled = self.hub.state.lights_settings["lights_enabled"]
        if enabled != was_enabled and (self.task is None or self.task.done()):
            await self.set_state(("connected" if self.bridge else "not_paired") if enabled else "off")

    async def stop(self) -> None:
        if self.task is not None:
            self.task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.task


class Hub:
    def __init__(self, state: State):
        self.state = state
        self.clients: dict[WebSocket, set[str]] = {}
        self._lock = asyncio.Lock()
        self._beat_n = -1
        self._last_beat_at = 0.0
        self._last_status: dict[str, Any] | None = None
        self._last_status_at = 0

    async def send_all(self, msgs: list[dict[str, Any]], topic: str | None = None) -> None:
        if not self.clients or not msgs:
            return
        texts = [json.dumps(m, separators=(",", ":")) for m in msgs]
        for ws, topics in list(self.clients.items()):
            if topic is not None and topic not in topics:
                continue
            try:
                for t in texts:
                    await ws.send_text(t)
            except Exception:
                self.clients.pop(ws, None)

    async def flush(self) -> None:
        """Send whatever changed since the last flush."""
        async with self._lock:
            st = self.state
            dirty, st.dirty = st.dirty, set()
            msgs: list[dict[str, Any]] = []
            if "track" in dirty:
                msgs += [st.track_msg(), st.lyrics_msg()]
            elif "lyrics" in dirty:
                msgs.append(st.lyrics_msg())
            if "playback" in dirty or "track" in dirty:
                msgs.append(st.playback_msg(st.reason))
            st.reason = ""
            if "settings" in dirty:
                msgs.append(st.settings_msg())
            if "monitors" in dirty:
                msgs.append(st.monitors_msg())
            await self.send_all(msgs)

    async def maybe_send_status(self, now: int) -> None:
        """`status` when it changed, at most once per STATUS_MIN_INTERVAL_MS."""
        msg = self.state.status_msg()
        if msg == self._last_status or now - self._last_status_at < STATUS_MIN_INTERVAL_MS:
            return
        self._last_status, self._last_status_at = msg, now
        await self.send_all([msg])

    def audio_msg(self, elapsed_ms: float) -> dict[str, Any]:
        """Fake loopback: silent when paused; otherwise a pulse on every beat
        and a `spectrum` that moves."""
        if not self.state.is_playing:
            return {"v": 1, "type": "audio", "level": 0.0, "beat": False,
                    "spectrum": [0.0] * AUDIO_BANDS}
        n = int(elapsed_ms // BEAT_EVERY_MS)
        beat = n != self._beat_n
        if beat:
            self._beat_n = n
            self._last_beat_at = elapsed_ms
        since = elapsed_ms - self._last_beat_at
        level = 0.25 + 0.12 * math.sin(elapsed_ms / 700.0) + 0.55 * math.exp(-since / 140.0)
        return {"v": 1, "type": "audio", "level": round(max(0.0, min(1.0, level)), 3),
                "beat": beat, "spectrum": fake_spectrum(elapsed_ms, since)}

    async def run(self) -> None:
        t0 = time.monotonic()
        tick = 0
        last_hb = 0.0
        while True:
            tick += 1
            delay = t0 + tick / AUDIO_HZ - time.monotonic()
            await asyncio.sleep(max(0.0, delay))
            st = self.state
            st.advance_if_ended()
            elapsed = (time.monotonic() - t0) * 1000
            if elapsed - last_hb >= HEARTBEAT_MS:
                last_hb = elapsed
                st.dirty.add("playback")
            await self.flush()
            await self.maybe_send_status(now_ms())
            await self.send_all([self.audio_msg(elapsed)])


# --- app -------------------------------------------------------------------------

class NoCacheStaticFiles(StaticFiles):
    """web/ with `Cache-Control: no-cache` (as the real server): browsers
    revalidate each time, so an edited view is picked up at once."""

    async def get_response(self, path: str, scope: Any) -> Any:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def parse_control(body: Any) -> tuple[dict[str, Any] | None, str | None]:
    """Validate a /mock/control body. Returns (changes, error)."""
    if not isinstance(body, dict):
        return None, "body must be a JSON object"
    out: dict[str, Any] = {}
    if "track" in body:
        t = body["track"]
        if t is not None and (isinstance(t, bool) or not isinstance(t, int) or not 0 <= t < len(TRACKS)):
            return None, f"track must be null or an integer 0..{len(TRACKS) - 1}"
        out["track"] = t
    for key in ("position_ms", "lyrics_offset_ms"):
        if key in body:
            v = body[key]
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                return None, f"{key} must be a number"
            out[key] = int(v)
    for key in ("playing", "reduced_motion", "motion"):
        if key in body:
            if not isinstance(body[key], bool):
                return None, f"{key} must be true or false"
            out[key] = body[key]
    if "lyrics_status" in body:
        if body["lyrics_status"] not in STATUSES + ("auto",):
            return None, "lyrics_status must be one of " + ", ".join(STATUSES + ("auto",))
        out["lyrics_status"] = body["lyrics_status"]
    for key, allowed in BUBBLES_CHOICES.items():
        if key in body:
            if body[key] not in allowed:
                return None, f"{key} must be one of " + ", ".join(allowed)
            out[key] = body[key]
    for key in LOOK_DEFAULTS:
        if key in body:
            ok, v = validate_setting(key, body[key])
            if not ok:
                return None, f"{key} is not a valid value"
            out[key] = v
    if "source_app" in body:
        v = body["source_app"]
        if not isinstance(v, str) or not v.strip() or len(v) > 200:
            return None, "source_app must be a non-empty string (an app id, e.g. Spotify.exe)"
        out["source_app"] = v
    for key in ("apple_music_open", "apple_music_installed"):
        if key in body:
            if body[key] is not None and not isinstance(body[key], bool):
                return None, f"{key} must be true, false or null"
            out[key] = body[key]
    if "disconnect_ms" in body:
        v = body["disconnect_ms"]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= MAX_DISCONNECT_MS:
            return None, f"disconnect_ms must be a number 0..{MAX_DISCONNECT_MS}"
        out["disconnect_ms"] = int(v)
    if "controls" in body:
        c = body["controls"]
        if not isinstance(c, dict) or any(k not in CONTROL_ACTIONS or not isinstance(v, bool)
                                          for k, v in c.items()):
            return None, "controls must be an object of " + ", ".join(CONTROL_ACTIONS) + ": true/false"
        out["controls"] = c
    return out, None


def create_app(state: State, *, lights_fail: bool = False) -> FastAPI:
    hub = Hub(state)
    lights = MockLights(hub, lights_fail)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        task = asyncio.create_task(hub.run())
        yield
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        await lights.stop()

    app = FastAPI(title="Afterglow mock", docs_url=None, redoc_url=None, openapi_url=None,
                  lifespan=lifespan)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        # Lets the desktop app tell an Afterglow backend from another program
        # that happens to use the port (README.md, HTTP).
        return {"app": "afterglow", "mock": True}

    @app.get("/")
    async def root() -> RedirectResponse:
        return RedirectResponse("/test/")

    @app.get("/art/{name}")
    async def art(name: str) -> Response:
        data = art_jpeg(name[:-4]) if ART_NAME.match(name) else None
        if data is None:
            return Response(status_code=404)
        return Response(data, media_type="image/jpeg",
                        headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.get("/motion/{name}")
    async def motion(name: str) -> Response:
        files = {f for f, _, _ in MOTION_FILES.values()}
        path = MOTION_DIR / name
        if name not in files or not path.is_file():
            return Response(status_code=404)
        return FileResponse(path, media_type="video/mp4")

    @app.get("/mock/state")
    async def get_state() -> dict[str, Any]:
        return state.as_json()

    @app.post("/mock/control")
    async def control(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except ValueError:
            return JSONResponse({"error": "invalid JSON"}, status_code=400)
        changes, error = parse_control(body)
        if error:
            return JSONResponse({"error": error}, status_code=400)
        assert changes is not None
        if "track" in changes:
            state.set_track(changes["track"])
            state.playing = changes.get("playing", state.playing)
        if "lyrics_status" in changes:
            state.set_lyrics_status(changes["lyrics_status"])
        if "playing" in changes:
            state.set_playing(changes["playing"])
        if "position_ms" in changes:
            state.set_position(changes["position_ms"])
        if "track" in changes:
            state.reason = ""  # a track change (with or without a start position)
        if "lyrics_offset_ms" in changes:
            state.set_offset(changes["lyrics_offset_ms"])
        if "reduced_motion" in changes:
            state.set_reduced_motion(changes["reduced_motion"])
        if "controls" in changes:
            state.controls.update(changes["controls"])
            state.dirty.add("playback")
        for key in BUBBLES_DEFAULTS:
            if key in changes:
                state.bubbles[key] = changes[key]
                state.dirty.add("settings")
        for key in LOOK_DEFAULTS:
            if key in changes:
                v = changes[key]
                state.look[key] = merge_text_scale_views(state.look[key], v) if key == "lyrics_text_scale_views" else v
                state.dirty.add("settings")
        if "motion" in changes and changes["motion"] != state.motion:
            if changes["motion"]:
                why = await asyncio.to_thread(make_motion_videos)
                if why:
                    return JSONResponse({"error": why}, status_code=400)
            state.motion = changes["motion"]
            state.dirty.add("track")  # the same track again, with or without `motion`
        if "source_app" in changes and changes["source_app"] != state.source_app:
            state.source_app = changes["source_app"]
            if state.spec is not None:
                state.dirty.add("track")  # as the backend: the track now comes from another player
        for key in ("apple_music_open", "apple_music_installed"):
            if key in changes:
                setattr(state, key, changes[key])  # goes out with the next `status`
        await hub.flush()  # messages are out before the reply
        if "disconnect_ms" in changes:
            # Like a backend that stopped: drop every client and refuse new ones for a while.
            state.offline_until = time.monotonic() + changes["disconnect_ms"] / 1000
            clients = list(hub.clients)
            hub.clients.clear()
            for ws in clients:
                with contextlib.suppress(Exception):
                    await ws.close(code=1012)
        return JSONResponse(state.as_json())

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket) -> None:
        if time.monotonic() < state.offline_until:
            await ws.close(code=1013)  # refused before accepting: the client sees a failed connect
            return
        await ws.accept()
        try:
            for msg in state.snapshot():
                await ws.send_text(json.dumps(msg, separators=(",", ":")))
            hub.clients[ws] = set()
            while True:
                event = await ws.receive()
                if event["type"] == "websocket.disconnect":
                    break
                raw = event.get("text")
                try:
                    msg = json.loads(raw or "")
                    kind = msg.get("type")
                except (ValueError, AttributeError):
                    continue
                if kind == "subscribe" and isinstance(msg.get("topics"), list):
                    previous = hub.clients[ws]
                    topics = {t for t in msg["topics"] if isinstance(t, str) and t in ("lights", "debug")}
                    hub.clients[ws] = topics
                    if "lights" in topics - previous:
                        await ws.send_json(lights.message)
                elif kind == "lights_action":
                    lights.request(msg)
                else:
                    was_enabled = state.lights_settings["lights_enabled"]
                    await handle_client_message(state, raw)
                    await lights.settings_changed(was_enabled)
        except Exception:
            pass
        finally:
            hub.clients.pop(ws, None)

    # Same as the real server: the web/ folder at "/", registered last so the
    # routes above win.
    app.mount("/", NoCacheStaticFiles(directory=WEB_DIR, html=True), name="web")
    return app


async def handle_client_message(state: State, raw: str | None) -> None:
    """set_offset, set_settings and control act on the mock's state (the hub
    sends the results); subscribe and unknown types are ignored."""
    try:
        msg = json.loads(raw or "")
        kind = msg.get("type")
    except (ValueError, AttributeError):
        return
    if kind == "control":
        state.control(msg.get("action"), msg.get("position_ms"), level=msg.get("level"))
    elif kind == "set_settings":
        state.set_settings(msg.get("settings"))
    elif kind == "set_offset":
        try:
            state.set_offset(int(msg["lyrics_offset_ms"]))
        except (KeyError, TypeError, ValueError):
            return


# --- keyboard (terminal only) --------------------------------------------------------

def handle_key(state: State, key: str) -> bool:
    """key is one of: space left right n b q. Returns False to quit."""
    if key == "q":
        return False
    if key == "space":
        state.set_playing(not state.playing)
    elif key == "left":
        state.set_position(state.position() - 10000)
    elif key == "right":
        state.set_position(state.position() + 10000)
    elif key == "n":
        state.step_track(1)
    elif key == "b":
        state.step_track(-1)
    return True


def key_thread(state: State, server: uvicorn.Server) -> None:
    try:
        if os.name == "nt":
            import msvcrt
            names = {"K": "left", "M": "right"}
            while True:
                ch = msvcrt.getwch()
                if ch in ("\x00", "\xe0"):
                    key = names.get(msvcrt.getwch(), "")
                elif ch == " ":
                    key = "space"
                elif ch == "\x03":
                    key = "q"
                else:
                    key = ch.lower()
                if not handle_key(state, key):
                    server.should_exit = True
                    return
        else:
            import termios
            import tty
            fd = sys.stdin.fileno()
            old = termios.tcgetattr(fd)
            try:
                tty.setcbreak(fd)
                while True:
                    ch = sys.stdin.read(1)
                    if ch == "\x1b":
                        seq = sys.stdin.read(2)
                        key = {"[D": "left", "[C": "right"}.get(seq, "")
                    elif ch == " ":
                        key = "space"
                    else:
                        key = ch.lower()
                    if not handle_key(state, key):
                        server.should_exit = True
                        return
            finally:
                termios.tcsetattr(fd, termios.TCSADRAIN, old)
    except Exception:
        return  # no usable terminal: the keys just don't work, the server keeps going


def ws_protocol() -> Any:
    """uvicorn's WebSocket protocol, fixed for a shutdown race (same as
    afterglow.server.ws_protocol): a client already closing when the server
    stops made uvicorn's shutdown raise InvalidState half-way, so the other
    connections were cancelled and logged as "Exception in ASGI application"
    / CancelledError."""
    try:
        from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol
        from websockets.exceptions import InvalidState
    except ImportError:
        return "auto"

    class Protocol(WebSocketsSansIOProtocol):  # type: ignore[misc, valid-type]
        def shutdown(self) -> None:
            try:
                super().shutdown()
            except InvalidState:
                self.transport.close()  # the client was already closing it

    return Protocol


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--track", default="0", help=f"starting track 0..{len(TRACKS) - 1}, or 'none' for nothing playing")
    ap.add_argument("--position", "--seek", dest="position", type=int, default=0, help="starting position, ms")
    ap.add_argument("--paused", action="store_true", help="start paused")
    ap.add_argument("--lyrics-status", default="auto", choices=("auto",) + STATUSES,
                    help="force the lyrics status (default: synced)")
    ap.add_argument("--offset", type=int, default=0, help="lyrics_offset_ms")
    ap.add_argument("--reduced-motion", action="store_true", help="send settings.reduced_motion = true")
    ap.add_argument("--motion", action="store_true",
                    help="tracks carry a `motion` field with a made-up test video (needs ffmpeg)")
    ap.add_argument("--lights-fail", action="store_true", help="simulate a Hue pairing button timeout")
    a = ap.parse_args()

    if a.track.lower() in ("none", "null"):
        track = None
    else:
        try:
            track = int(a.track)
        except ValueError:
            ap.error("--track must be an integer or 'none'")
        if not 0 <= track < len(TRACKS):
            ap.error(f"--track must be 0..{len(TRACKS) - 1}")

    motion = a.motion
    if motion:
        why = make_motion_videos()
        if why:
            print(f"mock: --motion ignored: {why}", flush=True)
            motion = False
    state = State(track, not a.paused, a.position, a.offset, a.lyrics_status, a.reduced_motion, motion)
    server = uvicorn.Server(uvicorn.Config(create_app(state, lights_fail=a.lights_fail),
                                            host=a.host, port=a.port, log_level="warning",
                                            ws=ws_protocol()))

    interactive = bool(sys.stdin) and sys.stdin.isatty()
    if interactive:
        threading.Thread(target=key_thread, args=(state, server), daemon=True).start()
    print(f"Mock feed on ws://{a.host}:{a.port}/ws  (web at http://{a.host}:{a.port}/)", flush=True)
    if interactive:
        print("keys: space pause | left/right seek 10s | n next | b previous | q quit", flush=True)
    server.run()


if __name__ == "__main__":
    main()
