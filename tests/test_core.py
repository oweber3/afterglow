import io
import json

from PIL import Image

from afterglow import protocol as P
from afterglow.clock import PositionClock
from afterglow.color import extract_colors
from afterglow.config import Config, default_view
from afterglow.trackinfo import split_artist_album, track_id


# -- metadata ----------------------------------------------------------------
def test_split_em_dash_when_album_empty():
    assert split_artist_album("Phoebe Bridgers — Punisher", "") == ("Phoebe Bridgers", "Punisher")


def test_no_split_when_album_present():
    assert split_artist_album("A — B", "Real Album") == ("A — B", "Real Album")


def test_hyphenated_artist_untouched():
    assert split_artist_album("Jay-Z", "") == ("Jay-Z", "")
    assert split_artist_album("Simon - Garfunkel", "") == ("Simon - Garfunkel", "")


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


# -- protocol ----------------------------------------------------------------
def test_message_shapes():
    t = P.Track("abc", "T", "A", "Al", 1000, "/art/x.jpg", "#ffffff", ["#ffffff"] * 3, "app")
    assert P.track_msg(t) == {"v": 1, "type": "track", "track": t.to_dict()}
    assert P.track_msg(None)["track"] is None
    pb = P.playback_msg("abc", True, 1234.6, 99)
    no_controls = {"play_pause": False, "next": False, "previous": False, "seek": False,
                   "shuffle": False, "repeat": False}
    assert pb == {"v": 1, "type": "playback", "track_id": "abc", "playing": True,
                  "position_ms": 1234, "sampled_at_ms": 99,
                  "controls": no_controls, "shuffle": None, "repeat": None}
    pb = P.playback_msg("abc", True, 0, 99, {"play_pause": True, "seek": 1}, False, "list")
    assert pb["controls"] == {**no_controls, "play_pause": True, "seek": True}
    assert (pb["shuffle"], pb["repeat"]) == (False, "list")
    assert P.playback_msg("abc", True, 0, 99, repeat="sometimes")["repeat"] is None
    ly = P.lyrics_msg(P.Lyrics("abc", "synced", [P.LyricLine(0, 500, "hi")]))
    assert ly["lines"] == [{"start_ms": 0, "end_ms": 500, "text": "hi"}] and ly["plain"] is None
    assert P.settings_msg(5) == {"v": 1, "type": "settings", "lyrics_offset_ms": 5,
                                 "reduced_motion": False, "glow_enabled": True,
                                 "glow_style": "orbit", "glow_border_px": 6,
                                 "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7}
    assert P.settings_msg(5, True)["reduced_motion"] is True
    st = P.status_msg("app", "T", "A", "synced", "on", "0.1.0")
    assert st == {"v": 1, "type": "status", "source_app": "app", "track_title": "T",
                  "track_artist": "A", "lyrics_status": "synced", "audio": "on",
                  "version": "0.1.0", "connected": True}
    assert P.audio_msg(0.12345, 1) == {"v": 1, "type": "audio", "level": 0.123, "beat": True}


def test_views_in_cycle_order():
    assert P.VIEWS == ("kinetic", "bubbles", "constellation", "ribbon", "neon", "album_art", "off")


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
    assert cfg.settings == {"lyrics_offset_ms": 0, "reduced_motion": False, "glow_enabled": True,
                            "glow_style": "orbit", "glow_border_px": 6, "glow_brightness": 1.0,
                            "glow_beat_sensitivity": 0.7}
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
    assert origin_allowed("http://localhost:8000", "127.0.0.1", 8765)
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


def _track_start_early(early_ms, phase, seek_at=None, seek_ms=0, reports=8):
    """A new track: Apple Music reports "0 s" `early_ms` before its audio
    really starts, then whole seconds every ~1025 ms. Optionally a real seek
    of `seek_ms` at report `seek_at`. Returns [(reason, how far the estimate
    moved)] for each report after the first."""
    t0 = 5_000_000 + phase
    c = PositionClock(tolerance_ms=25)
    c.duration_ms = 200_000
    c.reset(0, t0, True, t0 + 40)
    out = []
    for i in range(1, reports + 1):
        at = t0 + i * 1025
        true = max(0, at - t0 - early_ms)
        if seek_at is not None and i >= seek_at:
            true += seek_ms
        before = c.position(at + 40)
        u = c.update(true // 1000 * 1000, at, True, at + 40)
        out.append((u.reason, c.position(at + 40) - before))
    return out


def test_track_start_recentre_is_adjust_not_seek(monkeypatch):
    import afterglow.clock as clock_mod

    for early, phase in ((1200, 0), (1200, 300), (1000, 700), (800, 500)):
        moves = _track_start_early(early, phase)
        big = [(r, m) for r, m in moves if abs(m) > 400]
        assert big, (early, phase, moves)  # the clock does re-centre by > 400 ms...
        assert all(r == "adjust" for r, _ in big), (early, phase, moves)  # ...labelled adjust
        assert "seek" not in [r for r, _ in moves]
    # Only the label changed: the same moves, which used to be called seeks.
    labelled = _track_start_early(1200, 0)
    monkeypatch.setattr(clock_mod, "POST_RESUME_MS", -1)
    unlabelled = _track_start_early(1200, 0)
    assert [m for _, m in labelled] == [m for _, m in unlabelled]
    old_labels = [r for r, m in unlabelled if abs(m) > 400]
    assert old_labels and set(old_labels) == {"seek"}


def test_real_seek_after_track_start_is_still_seek():
    for seek_ms in (10_000, -3_000, 30_000):
        moves = _track_start_early(1200, 0, seek_at=5, seek_ms=seek_ms)
        assert moves[4][0] == "seek", (seek_ms, moves)


def test_track_started_paused_has_no_settling_period():
    c = PositionClock(tolerance_ms=25)
    c.reset(0, 1_000_000, False, 1_000_000)
    assert c._resumed_at is None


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
