import io
import json

from PIL import Image

from afterglow import protocol as P
from afterglow.clock import PositionClock
from afterglow.color import extract_colors, extract_cover_colors, extract_palette_sides
from afterglow.config import Config, default_view
from afterglow.trackinfo import split_artist_album, track_id
from afterglow.viewoptions import VIEW_OPTION_DEFAULTS


# -- metadata ----------------------------------------------------------------
def test_split_em_dash_when_album_empty():
    assert split_artist_album("Phoebe Bridgers — Punisher", "") == ("Phoebe Bridgers", "Punisher")


def test_no_split_when_album_present():
    assert split_artist_album("A — B", "Real Album") == ("A — B", "Real Album")


def test_hyphenated_artist_untouched():
    assert split_artist_album("Jay-Z", "") == ("Jay-Z", "")
    assert split_artist_album("Simon - Garfunkel", "") == ("Simon - Garfunkel", "")


def test_song_offsets_merge_validate_remove_and_bound(tmp_path):
    from afterglow.config import Config

    path = tmp_path / "config.json"
    cfg = Config(path)
    first = "paper band\nwindow lights"
    second = "paper band\nfolded sky"
    cfg.apply_settings({"song_offsets_ms": {first: 549}})
    assert cfg.apply_settings({"song_offsets_ms": {second: -9000}}) == []
    assert Config(path).settings["song_offsets_ms"] == {first: 500, second: -5000}
    for bad in ([], {first: True}, {first: "100"}, {first: float("inf")}):
        assert cfg.apply_settings({"song_offsets_ms": bad}) == ["song_offsets_ms"]
    assert cfg.settings["song_offsets_ms"][first] == 500
    cfg.apply_settings({"song_offsets_ms": {first: None, second: 0}})
    assert cfg.settings["song_offsets_ms"] == {}
    keys = [f"paper band\nfolded sky {i}" for i in range(2001)]
    cfg.apply_settings({"song_offsets_ms": dict.fromkeys(keys[:2000], 100)})
    cfg.apply_settings({"song_offsets_ms": {keys[-1]: 100}})
    assert list(Config(path).settings["song_offsets_ms"]) == keys[1:]


def test_track_id_ignores_case_and_whitespace_not_duration():
    a = track_id("Song", "Artist", "Album")
    assert a == track_id(" song ", "ARTIST", "album ")
    assert a != track_id("Song", "Artist", "Other")
    assert len(a) == 12


# -- clock -------------------------------------------------------------------
# Positions that are not whole seconds are treated as exact reports.
def make_clock(pos=10_001, at=1_000_000, playing=True):
    c = PositionClock(tolerance_ms=25)
    c.duration_ms = 200_000
    c.reset(pos, at, playing, at)
    return c


def test_interpolates_while_playing():
    c = make_clock()
    assert c.position(1_000_000 + 2_500) == 12_501


def test_large_jump_is_seek():
    c = make_clock()
    u = c.update(42_001, 1_003_000, True, 1_003_000)
    assert u.changed and u.reason == "seek"
    assert c.position(1_003_000) == 42_001


def test_stale_report_is_interpolated_not_treated_as_seek():
    c = make_clock()
    u = c.update(10_001, 1_000_000, True, 1_005_000)
    assert not u.new_sample and not u.changed
    assert c.position(1_005_000) == 15_001


def test_pause_freezes_and_resume_continues():
    c = make_clock()
    u = c.update(10_001, 1_000_000, False, 1_004_000)  # paused, no fresh report
    assert u.changed and u.reason == "pause"
    assert c.position(1_004_000) == 14_001
    assert c.position(1_010_000) == 14_001  # stays frozen
    u = c.update(10_001, 1_000_000, True, 1_010_000)
    assert u.reason == "play"
    assert c.position(1_011_000) == 15_001


def test_seek_while_paused():
    c = make_clock(playing=False)
    u = c.update(50_001, 1_001_000, False, 1_001_000)
    assert u.changed and u.reason == "seek" and c.position(1_002_000) == 50_001


def test_position_clamped_to_duration():
    c = make_clock(pos=199_001)
    assert c.position(1_000_000 + 10_000) == 200_000


def simulate_apple_music(true_offset, start, n, period=1025):
    """Yield (pos, at) like Apple Music: whole seconds, rounded down."""
    for i in range(n):
        at = start + i * period
        yield (at + true_offset) // 1000 * 1000, at


def test_whole_second_reports_converge_without_false_seeks():
    true_offset = 37_640 - 1_000_000  # true position 37.640 s at t=1_000_000
    reports = list(simulate_apple_music(true_offset, 1_000_000, 90))
    c = PositionClock(tolerance_ms=25)
    c.reset(*reports[0], True, reports[0][1])
    errors = []
    for pos, at in reports[1:]:
        u = c.update(pos, at, True, at + 40)
        assert u.reason in ("", "adjust"), f"false {u.reason} at {pos}"
        errors.append(abs(c.position(at + 40) - (at + 40 + true_offset)))
    assert max(errors) < 500  # never worse than half a second
    assert len(c._windows) > 50  # no history was thrown away
    assert max(errors[-20:]) < 40  # and tight once a minute of reports is in


def test_whole_second_seek_detected():
    true_offset = 37_640 - 1_000_000
    reports = list(simulate_apple_music(true_offset, 1_000_000, 30))
    c = PositionClock(tolerance_ms=25)
    c.reset(*reports[0], True, reports[0][1])
    for pos, at in reports[1:]:
        c.update(pos, at, True, at + 40)
    at = reports[-1][1] + 1025
    u = c.update(((at + true_offset) // 1000 + 20) * 1000, at, True, at + 40)  # +20 s
    assert u.reason == "seek"


def test_whole_second_pause_resume_keeps_precision():
    true_offset = 37_640 - 1_000_000
    reports = list(simulate_apple_music(true_offset, 1_000_000, 80))
    c = PositionClock(tolerance_ms=25)
    c.reset(*reports[0], True, reports[0][1])
    for pos, at in reports[1:]:
        c.update(pos, at, True, at + 40)
    t_pause = reports[-1][1] + 600
    true_at_pause = t_pause + true_offset
    u = c.update(true_at_pause // 1000 * 1000, t_pause, False, t_pause + 200)
    assert u.reason == "pause"
    assert abs(c.position(t_pause + 10_000) - true_at_pause) < 60
    t_resume = t_pause + 10_000
    u = c.update(true_at_pause // 1000 * 1000, t_resume, True, t_resume + 150)
    assert u.reason == "play"
    assert abs(c.position(t_resume + 3_000) - (true_at_pause + 3_000)) < 160


# -- color -------------------------------------------------------------------
def _png(draw) -> bytes:
    img = Image.new("RGB", (100, 100), (20, 20, 20))
    draw(img)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def test_large_saturated_area_wins_over_gray():
    def draw(img):
        img.paste((40, 90, 230), (0, 0, 100, 40))  # 40% blue
        img.paste((128, 128, 128), (0, 40, 100, 100))  # 60% gray

    color, palette = extract_colors(_png(draw))
    r, g, b = (int(color[i:i + 2], 16) for i in (1, 3, 5))
    assert b > 180 and b > r + 80
    assert len(palette) == 3


def test_dark_color_is_lifted_to_be_visible():
    def draw(img):
        img.paste((60, 10, 10), (0, 0, 100, 100))

    color, _ = extract_colors(_png(draw))
    assert max(int(color[i:i + 2], 16) for i in (1, 3, 5)) >= 140


def test_bad_image_falls_back():
    color, palette = extract_colors(b"not an image")
    assert color.startswith("#") and len(palette) == 3
    c2, p2, sides = extract_cover_colors(b"not an image")
    assert c2 == color and p2 == palette and sides is None
    assert extract_palette_sides(b"not an image") is None


def test_palette_sides_samples_each_edge_clockwise_and_lifts_dark_colors():
    def rgb(hex_c):
        return tuple(int(hex_c[i:i + 2], 16) for i in (1, 3, 5))

    def draw(img):
        img.paste((0, 0, 0), (0, 0, 100, 100))
        img.paste((240, 20, 20), (15, 0, 85, 14))    # top = red
        img.paste((20, 240, 20), (86, 15, 100, 85))  # right = green
        img.paste((20, 20, 240), (15, 86, 85, 100))  # bottom = blue
        img.paste((60, 10, 45), (0, 15, 14, 85))     # left = dark magenta (must be lifted)
        # Corners distinct so clockwise ordering along bottom/left can be checked
        img.paste((240, 240, 20), (0, 0, 14, 14))    # top-left = yellow
        img.paste((20, 240, 240), (86, 86, 100, 100))  # bottom-right = cyan

    sides = extract_palette_sides(_png(draw))
    assert sides is not None
    assert list(sides.keys()) == ["top", "right", "bottom", "left"]
    for edge in sides.values():
        assert len(edge) == 6
        assert all(c.startswith("#") and len(c) == 7 for c in edge)
    # Middle samples reflect their edge's hue
    tr, tg, tb = rgb(sides["top"][2])
    assert tr > 180 and tr > tg + 100 and tr > tb + 100
    rr, rg, rb = rgb(sides["right"][2])
    assert rg > 180 and rg > rr + 100 and rg > rb + 100
    br, bg, bb = rgb(sides["bottom"][2])
    assert bb > 180 and bb > br + 100 and bb > bg + 100
    lr, lg, lb = rgb(sides["left"][2])
    assert max(lr, lg, lb) >= 140 and lr > lg + 50 and lb > lg + 30
    # Clockwise order: top[0] & left[-1] are near top-left (yellow), bottom[0] & right[-1] near bottom-right (cyan)
    assert rgb(sides["top"][0])[0] > 180 and rgb(sides["top"][0])[1] > 180
    assert rgb(sides["left"][-1])[0] > 180 and rgb(sides["left"][-1])[1] > 180
    assert rgb(sides["bottom"][0])[1] > 180 and rgb(sides["bottom"][0])[2] > 180
    assert rgb(sides["right"][-1])[1] > 180 and rgb(sides["right"][-1])[2] > 180


# -- config ------------------------------------------------------------------
MONS = [
    {"id": "ACR1-a", "name": "Acer", "primary": True, "orientation": "landscape"},
    {"id": "GSM1-b", "name": "LG", "primary": False, "orientation": "landscape"},
    {"id": "AUS1-c", "name": "ASUS", "primary": False, "orientation": "portrait"},
]


def test_default_views_match_intended_setup():
    assert [default_view(m) for m in MONS] == ["kinetic", "album_art", "bubbles"]


def test_config_created_and_offset_persists(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert path.exists()
    assert cfg.set_lyrics_offset(-250) == -250
    assert Config(path).lyrics_offset_ms == -250


def test_register_keeps_hand_edits(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    cfg.register_monitors(MONS)
    data = json.loads(path.read_text())
    data["monitors"]["GSM1-b"]["view"] = "constellation"  # user edits file
    path.write_text(json.dumps(data))
    cfg.set_lyrics_offset(100)  # app writes afterwards
    after = json.loads(path.read_text())
    assert after["monitors"]["GSM1-b"]["view"] == "constellation"
    assert after["lyrics_offset_ms"] == 100


def test_invalid_values_are_sanitized(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 99999, "monitors": {"x": {"view": "nope"}}}))
    cfg = Config(path)
    assert cfg.lyrics_offset_ms == 10_000
    assert cfg.data["monitors"]["x"]["view"] == "off"


def test_corrupt_config_is_backed_up(tmp_path):
    path = tmp_path / "config.json"
    path.write_text("{ not json")
    cfg = Config(path)
    assert (tmp_path / "config.json.bad").exists()
    assert cfg.data["port"] == 8765


def test_screens_show_while_config_cannot_be_saved(tmp_path, monkeypatch):
    import asyncio

    from afterglow.engine import Engine

    path = tmp_path / "config.json"
    sent = []
    detected = [{**mon, "x": 0, "y": 0, "width": 1920, "height": 1080} for mon in MONS]

    async def broadcast(msg, *_):
        if msg["type"] == "monitors":
            sent.append([(m["id"], m["view"], m["active"]) for m in msg["monitors"]])

    def full(*args):
        raise OSError("disk full")

    async def go():
        with monkeypatch.context() as m:
            m.setattr(Config, "_write", full)
            engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
            for _ in range(3):
                await engine.sync_monitors(detected)
        # Shown with their usual looks, and told once, not on every retry.
        assert sent == [[(mon["id"], default_view(mon), True) for mon in MONS]]
        assert not path.exists()
        # The disk has room again: a setting saved first does not drop the screens.
        engine.config.set_lyrics_offset(100)
        assert set(json.loads(path.read_text())["monitors"]) == {mon["id"] for mon in MONS}
        assert engine.config.unsaved_monitors == []

        path.unlink()
        engine.config.unsaved_monitors = detected
        await engine.sync_monitors(detected)  # and without any setting, the next pass saves them
        assert set(json.loads(path.read_text())["monitors"]) == {mon["id"] for mon in MONS}

    asyncio.run(go())


def test_settings_from_a_file_readable_only_later_reach_everyone(tmp_path, monkeypatch):
    import asyncio

    from afterglow.engine import Engine

    path = tmp_path / "config.json"
    saved = Config(path)
    saved.register_monitors(MONS)
    saved.set_lyrics_offset(700)
    saved.update(lambda d: d["monitors"]["GSM1-b"].update(enabled=False))
    detected = [{**mon, "x": 0, "y": 0, "width": 1920, "height": 1080} for mon in MONS]
    sent, heard = [], []

    async def broadcast(msg, *_):
        sent.append(msg)

    def locked(self):
        raise PermissionError("locked")

    async def go():
        with monkeypatch.context() as m:
            m.setattr(Config, "_read_file", locked)
            engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
            engine._config_listeners.append(lambda: heard.append(engine.config.lyrics_offset_ms))
            await engine.sync_monitors(detected)
            assert engine.config.lyrics_offset_ms == 0
        sent.clear()
        heard.clear()
        await engine.sync_monitors(detected)  # same file, same mtime
        assert heard == [700]
        assert [msg["lyrics_offset_ms"] for msg in sent if msg["type"] == "settings"] == [700]
        shown = [msg for msg in sent if msg["type"] == "monitors"][-1]["monitors"]
        assert {mon["id"]: mon["enabled"] for mon in shown}["GSM1-b"] is False

    asyncio.run(go())


# -- protocol ----------------------------------------------------------------
def test_message_shapes():
    t = P.Track("abc", "T", "A", "Al", 1000, "/art/x.jpg", "#ffffff", ["#ffffff"] * 3, "app")
    assert P.track_msg(t) == {"v": 1, "type": "track", "track": t.to_dict()}
    assert "palette_sides" not in P.track_msg(t)["track"]
    assert P.track_msg(t)["track"]["song_key"] == "a\nt"
    assert P.track_msg(None)["track"] is None
    sides = {"top": ["#112233"], "right": ["#445566"], "bottom": ["#778899"], "left": ["#aabbcc"]}
    t_sides = P.Track("abc", "T", "A", "Al", 1000, "/art/x.jpg", "#ffffff", ["#ffffff"] * 3, "app", palette_sides=sides)
    assert P.track_msg(t_sides)["track"]["palette_sides"] == sides
    pb = P.playback_msg("abc", True, 1234.6, 99)
    no_controls = {"play_pause": False, "next": False, "previous": False, "seek": False,
                   "shuffle": False, "repeat": False, "volume": False}
    assert pb == {"v": 1, "type": "playback", "track_id": "abc", "playing": True,
                  "position_ms": 1234, "sampled_at_ms": 99,
                  "controls": no_controls, "shuffle": None, "repeat": None, "volume": None,
                  "rate": 1.0, "reason": ""}
    pb = P.playback_msg("abc", True, 0, 99, rate=0.912345, reason="adjust")
    assert (pb["rate"], pb["reason"]) == (0.9123, "adjust")
    pb = P.playback_msg("abc", True, 0, 99, {"play_pause": True, "seek": 1}, False, "list")
    assert pb["controls"] == {**no_controls, "play_pause": True, "seek": True}
    assert (pb["shuffle"], pb["repeat"]) == (False, "list")
    assert P.playback_msg("abc", True, 0, 99, repeat="sometimes")["repeat"] is None
    ly = P.lyrics_msg(P.Lyrics("abc", "synced", [P.LyricLine(0, 500, "hi")]))
    assert ly["lines"] == [{"start_ms": 0, "end_ms": 500, "text": "hi"}] and ly["plain"] is None
    assert ly["translation_lang"] is None and ly["roman_lang"] is None
    ly_extra = P.lyrics_msg(P.Lyrics(
        "abc", "synced",
        [P.LyricLine(0, 500, "hi",
                     words=[P.LyricWord("hi", 0, 500, roman="ha-i")],
                     sung_end_ms=500, translation="hello", roman="hai")],
        word_synced=True, source="amll", translation_lang="en", roman_lang="ja-Latn",
    ))
    assert ly_extra["translation_lang"] == "en" and ly_extra["roman_lang"] == "ja-Latn"
    assert ly_extra["lines"][0]["translation"] == "hello" and ly_extra["lines"][0]["roman"] == "hai"
    assert ly_extra["lines"][0]["words"][0]["roman"] == "ha-i"
    assert P.settings_msg(5) == {"v": 1, "type": "settings", "lyrics_offset_ms": 5, "song_offsets_ms": {},
                                 "reduced_motion": False, "glow_enabled": True,
                                 "glow_style": "orbit", "glow_border_px": 6,
                                 "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7,
                                 "motion_artwork": True, "motion_backgrounds": True, "lyrics_kpoe": True,
                                 "lyrics_netease": True,
                                 "bubbles_header": "song",
                                 "bubbles_background": "black", "bubbles_place_card": True, "lyrics_text_scale": 1.0, "accent_color": "album",
                                 "bubbles_clock_font": "rounded", "bubbles_song_font": "system", "kinetic_background": "black", "constellation_background": "black",
                                 "ribbon_background": "black", "neon_background": "black",
                                 "cascade_background": "black", "album_background": "color",
                                 "lyrics_font": "view", "lyrics_align": "view", "lens_background": "black",
                                 "bubbles_map_moments": True, "glass_background": "black",
                                 "lyrics_extra": "off",
                                 "controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal",
                                 "lyrics_full_line": False, "lyrics_text_scale_views": {}, "render_quality": "auto", **VIEW_OPTION_DEFAULTS}
    assert P.settings_msg(5, True)["reduced_motion"] is True
    st = P.status_msg("app", "T", "A", "synced", "on", "0.1.0")
    assert st == {"v": 1, "type": "status", "source_app": "app", "track_title": "T",
                  "track_artist": "A", "lyrics_status": "synced", "audio": "on",
                  "version": "0.1.0", "connected": True}
    assert P.audio_msg(0.12345, 1) == {"v": 1, "type": "audio", "level": 0.123, "beat": True}


def test_views_in_cycle_order():
    from mock.feed import VIEWS as mock_views

    assert P.VIEWS == ("kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass",
                       "notifications", "liquid", "map", "eclipse", "vinyl", "album_art", "off")
    assert mock_views == P.VIEWS


def test_new_views_survive_config_normalize(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"monitors": {"a": {"view": "ribbon"}, "b": {"view": "neon"}}}))
    cfg = Config(path)
    assert cfg.data["monitors"]["a"]["view"] == "ribbon"
    assert cfg.data["monitors"]["b"]["view"] == "neon"


def test_reduced_motion_and_audio_enabled_defaults(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.reduced_motion is False and cfg.audio_enabled is True
    path.write_text(json.dumps({"reduced_motion": True, "audio_enabled": False}))
    cfg.reload()
    assert cfg.reduced_motion is True and cfg.audio_enabled is False


def test_glow_defaults_and_hand_edits(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings == {"lyrics_offset_ms": 0, "song_offsets_ms": {}, "reduced_motion": False, "glow_enabled": True,
                            "glow_style": "orbit", "glow_border_px": 6, "glow_brightness": 1.0,
                            "glow_beat_sensitivity": 0.7, "motion_artwork": True,
                            "motion_backgrounds": True, "lyrics_kpoe": True, "lyrics_netease": True,
                            "bubbles_header": "song", "bubbles_background": "black",
                            "bubbles_place_card": True, "lyrics_text_scale": 1.0, "accent_color": "album",
                                 "bubbles_clock_font": "rounded", "bubbles_song_font": "system", "kinetic_background": "black", "constellation_background": "black",
                                 "ribbon_background": "black", "neon_background": "black",
                                 "cascade_background": "black", "album_background": "color",
                                 "lyrics_font": "view", "lyrics_align": "view", "lens_background": "black",
                                 "bubbles_map_moments": True, "glass_background": "black",
                                 "lyrics_extra": "off",
                                 "controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal",
                                 "lyrics_full_line": False, "lyrics_text_scale_views": {}, "render_quality": "auto", **VIEW_OPTION_DEFAULTS}
    saved = json.loads(path.read_text())
    assert saved["glow_style"] == "orbit" and saved["glow_border_px"] == 6
    # Hand edits: numbers out of range are clamped, nonsense falls back to the default.
    path.write_text(json.dumps({"glow_border_px": 12, "glow_brightness": -1, "glow_beat_sensitivity": "x",
                                "glow_style": "sparkle", "glow_enabled": 0, "my_note": "keep"}))
    cfg.reload()
    assert cfg.settings["glow_border_px"] == 8 and cfg.settings["glow_brightness"] == 0.0
    assert cfg.settings["glow_beat_sensitivity"] == 0.7 and cfg.settings["glow_style"] == "orbit"
    assert cfg.settings["glow_enabled"] is False and cfg.data["my_note"] == "keep"


def test_validate_setting():
    from afterglow.config import validate_setting as v

    assert v("lyrics_offset_ms", 99999) == (True, 10_000)
    assert v("lyrics_offset_ms", -120.4) == (True, -120)
    for key, bad in (("lyrics_offset_ms", "5"), ("lyrics_offset_ms", True),
                     ("lyrics_offset_ms", float("nan")), ("reduced_motion", 1),
                     ("glow_enabled", "yes"), ("all_monitors_enabled", None),
                     ("glow_style", "sparkle"), ("glow_border_px", 3), ("glow_border_px", 9),
                     ("glow_border_px", 5.5), ("glow_border_px", "6"), ("glow_brightness", 1.01),
                     ("glow_brightness", -0.1), ("glow_beat_sensitivity", None), ("host", "0.0.0.0")):
        assert v(key, bad)[0] is False, (key, bad)
    assert v("glow_border_px", 4) == (True, 4) and v("glow_border_px", 8.0) == (True, 8)
    assert v("glow_brightness", 0) == (True, 0.0) and v("glow_beat_sensitivity", 1) == (True, 1.0)
    assert v("glow_style", "pulse") == (True, "pulse")
    assert v("glow_style", "drift") == (True, "drift")
    assert v("glow_style", "ambient") == (True, "ambient")
    assert set(P.GLOW_STYLES) == {"orbit", "pulse", "drift", "ambient"}
    assert v("glow_enabled", False) == (True, False)


def test_apply_settings_validates_per_key_and_saves_atomically(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"my_note": "keep me", "port": 9000, "monitors": {
        "A": {"name": "Left", "view": "kinetic", "enabled": True},
        "B": {"name": "Right", "view": "bubbles", "enabled": True}}}))
    cfg = Config(path)
    rejected = cfg.apply_settings({
        "glow_style": "pulse", "glow_border_px": 9, "glow_brightness": 0.5,
        "reduced_motion": True, "lyrics_offset_ms": 250, "all_monitors_enabled": False,
        "port": 1234, "who_knows": 1,  # not settable / unknown: ignored, not saved
        "monitors": {"A": {"view": "neon", "enabled": False}, "B": {"view": "nope", "enabled": "no"},
                     "ZZZ": {"view": "kinetic"}},
    })
    assert sorted(rejected) == ["glow_border_px", "monitors.B.enabled", "monitors.B.view", "monitors.ZZZ"]
    saved = json.loads(path.read_text())
    assert saved["glow_style"] == "pulse" and saved["glow_brightness"] == 0.5
    assert saved["glow_border_px"] == 6  # rejected: unchanged
    assert saved["reduced_motion"] is True and saved["lyrics_offset_ms"] == 250
    assert saved["all_monitors_enabled"] is False
    assert saved["my_note"] == "keep me" and saved["port"] == 9000 and "who_knows" not in saved
    assert saved["monitors"]["A"] == {"name": "Left", "view": "neon", "enabled": False}
    assert saved["monitors"]["B"] == {"name": "Right", "view": "bubbles", "enabled": True}
    assert "ZZZ" not in saved["monitors"]
    assert not (tmp_path / "config.json.tmp").exists()
    assert cfg.apply_settings({"monitors": [1]}) == ["monitors"]
    assert cfg.apply_settings({}) == []


# -- server ------------------------------------------------------------------
def test_origin_check():
    from afterglow.server import origin_allowed

    assert origin_allowed(None, "127.0.0.1", 8765)
    assert origin_allowed("http://127.0.0.1:8765", "127.0.0.1", 8765)
    assert not origin_allowed("http://localhost:8000", "127.0.0.1", 8765, extra="")
    assert not origin_allowed("https://evil.example", "127.0.0.1", 8765)
    assert not origin_allowed("http://127.0.0.1.evil.example", "127.0.0.1", 8765)
    assert not origin_allowed("null", "127.0.0.1", 8765)
    assert origin_allowed("http://192.168.1.5:8765", "192.168.1.5", 8765)


# Regression cases from review: small jumps, late pause/resume reports.
def _converged_clock(true_offset, n=80):
    reports = list(simulate_apple_music(true_offset, 1_000_000, n))
    c = PositionClock(tolerance_ms=25)
    c.reset(*reports[0], True, reports[0][1])
    for pos, at in reports[1:]:
        c.update(pos, at, True, at + 40)
    return c, reports[-1][1]


def _jump_errors(jump, phase, n=40):
    true_offset = 37_000 + phase - 1_000_000
    c, t = _converged_clock(true_offset)
    new_offset = true_offset + jump
    errors = []
    for i in range(1, n):
        at = t + i * 1025
        c.update((at + new_offset) // 1000 * 1000, at, True, at + 40)
        errors.append(abs(c.position(at + 40) - (at + 40 + new_offset)))
    return errors


def test_real_seeks_followed_within_one_report():
    for jump in (-30_000, -5000, -1700, -1200, 1200, 5000, 30_000):
        for phase in range(0, 1000, 100):
            errors = _jump_errors(jump, phase, n=60)
            assert max(errors) <= 500, (jump, phase, errors[:5])  # half a report window
            assert max(errors[45:]) < 100, (jump, phase)  # then it narrows


def test_subsecond_jumps_resolve_within_half_a_minute():
    # Whole-second reports can't tell a 0.5-1 s jump apart right away;
    # the error is bounded by the jump and clears as reports slide.
    for jump in (-900, -600, 600, 900):
        for phase in range(0, 1000, 100):
            errors = _jump_errors(jump, phase)
            assert max(errors) <= abs(jump) + 50, (jump, phase)
            assert max(errors[25:]) < 500, (jump, phase)


def test_pause_noticed_before_report_is_refined():
    true_offset = 37_640 - 1_000_000
    c, t = _converged_clock(true_offset)
    t_pause = t + 600
    true_at_pause = t_pause + true_offset
    last = (t + true_offset) // 1000 * 1000
    c.update(last, t, False, t_pause + 250)  # status flips first, old report
    c.update(true_at_pause // 1000 * 1000, t_pause, False, t_pause + 300)  # then the report
    assert abs(c.position(t_pause + 5000) - true_at_pause) < 60


def test_resume_noticed_before_report_is_refined():
    true_offset = 37_640 - 1_000_000
    c, t = _converged_clock(true_offset)
    t_pause = t + 600
    true_at_pause = t_pause + true_offset
    paused_report = true_at_pause // 1000 * 1000
    c.update(paused_report, t_pause, False, t_pause + 40)
    t_resume = t_pause + 10_000
    c.update(paused_report, t_pause, True, t_resume + 250)  # status flips first
    c.update(paused_report, t_resume, True, t_resume + 300)  # then the resume report
    assert abs(c.position(t_resume + 2000) - (true_at_pause + 2000)) < 120


def _resume_late(late_ms, phase, seek_at=None, seek_ms=0, reports=8):
    """Pause, resume; the player's audio really restarts `late_ms` after its
    resume report. Optionally a real seek of `seek_ms` at report `seek_at`.
    Returns [(reason, how far the estimate moved)] for each report after the resume."""
    true_offset = 37_000 + phase - 1_000_000
    c, t = _converged_clock(true_offset)
    t_pause = t + 600
    true_at_pause = t_pause + true_offset
    paused_report = true_at_pause // 1000 * 1000
    c.update(paused_report, t_pause, False, t_pause + 40)
    t_resume = t_pause + 10_000
    assert c.update(paused_report, t_resume, True, t_resume + 40).reason == "play"
    out = []
    for i in range(1, reports + 1):
        at = t_resume + i * 1025
        true = true_at_pause + (at - t_resume - late_ms)
        if seek_at is not None and i >= seek_at:
            true += seek_ms
        before = c.position(at + 40)
        u = c.update(true // 1000 * 1000, at, True, at + 40)
        out.append((u.reason, c.position(at + 40) - before))
    return out


def test_post_resume_recentre_is_adjust_not_seek(monkeypatch):
    import afterglow.clock as clock_mod

    for late, phase in ((700, 0), (900, 250), (500, 750), (-500, 0)):
        moves = _resume_late(late, phase)
        big = [(r, m) for r, m in moves if abs(m) > 400]
        assert big, (late, phase, moves)  # the clock does re-centre by > 400 ms...
        assert all(r == "adjust" for r, _ in big), (late, phase, moves)  # ...labelled adjust
        assert "seek" not in [r for r, _ in moves]
    # Only the label changed: the same moves, which used to be called seeks.
    labelled = _resume_late(700, 0)
    monkeypatch.setattr(clock_mod, "POST_RESUME_MS", -1)
    unlabelled = _resume_late(700, 0)
    assert [m for _, m in labelled] == [m for _, m in unlabelled]
    old_labels = [r for r, m in unlabelled if abs(m) > 400]
    assert old_labels and set(old_labels) == {"seek"}


def test_real_seek_after_resume_is_still_seek():
    for seek_ms in (10_000, -10_000, 3_000):
        moves = _resume_late(700, 0, seek_at=3, seek_ms=seek_ms)
        assert moves[2][0] == "seek", (seek_ms, moves)
        assert abs(moves[2][1] - seek_ms) < 1500


def test_exact_player_whole_second_not_rounded():
    c = PositionClock(tolerance_ms=25)
    c.reset(12_345, 1_000_000, True, 1_000_000)  # exact reporter
    c.update(0, 2_000_000, False, 2_000_000)  # paused at exactly 0
    assert c.position(2_000_100) < 10


# -- engine: config.json reload race -----------------------------------------
def test_config_write_during_reload_is_not_missed(tmp_path):
    """Electron writes a view change while the engine is reloading
    config.json. The next monitor pass must pick it up, not revert it."""
    import asyncio
    import os

    from afterglow.engine import Engine

    path = tmp_path / "config.json"
    cfg = Config(path)
    detected = [{**m, "x": 0, "y": 0, "width": 2560, "height": 1440} for m in MONS]
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    def write_view(view, mtime):
        data = json.loads(path.read_text())
        data["monitors"]["GSM1-b"]["view"] = view
        path.write_text(json.dumps(data))
        os.utime(path, (mtime, mtime))

    def last_view():
        msgs = [m for m in sent if m["type"] == "monitors"]
        return {m["id"]: m["view"] for m in msgs[-1]["monitors"]}["GSM1-b"]

    async def run():
        engine = Engine(cfg, broadcast, cache_dir=tmp_path / "cache")
        await engine.sync_monitors(detected)  # first pass: registers monitors
        await engine.sync_monitors(detected)  # re-reads its own write
        base = path.stat().st_mtime

        write_view("constellation", base + 10)  # hotkey press 1
        real_reload = cfg.reload

        def reload_then_race():
            data = real_reload()  # engine has read the file...
            write_view("kinetic", base + 20)  # ...then hotkey press 2 lands
            return data

        cfg.reload = reload_then_race
        await engine.sync_monitors(detected)
        cfg.reload = real_reload
        assert last_view() == "constellation"

        await engine.sync_monitors(detected)  # must notice the second write
        assert last_view() == "kinetic"
        assert cfg.data["monitors"]["GSM1-b"]["view"] == "kinetic"

        await engine.sync_monitors(detected)  # and stays there
        assert last_view() == "kinetic"

    asyncio.run(run())
