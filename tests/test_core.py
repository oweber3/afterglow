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
def make_clock(pos=10_000, at=1_000_000, playing=True):
    c = PositionClock(seek_threshold_ms=750)
    c.duration_ms = 200_000
    c.reset(pos, at, playing, at)
    return c


def test_interpolates_while_playing():
    c = make_clock()
    assert c.position(1_000_000 + 2_500) == 12_500


def test_small_drift_ignored_large_drift_is_seek():
    c = make_clock()
    # session reports 300 ms ahead of our prediction: noise, keep anchor
    u = c.update(12_300, 1_002_000, True, 1_002_000)
    assert u.new_sample and not u.changed and u.drift_ms == 300
    assert c.position(1_002_000) == 12_000
    # 30 s jump: seek
    u = c.update(42_000, 1_003_000, True, 1_003_000)
    assert u.changed and u.reason == "seek"
    assert c.position(1_003_000) == 42_000


def test_stale_report_is_interpolated_not_treated_as_seek():
    c = make_clock()
    # same sample seen again 5 s later: no new information, no change
    u = c.update(10_000, 1_000_000, True, 1_005_000)
    assert not u.new_sample and not u.changed
    assert c.position(1_005_000) == 15_000


def test_pause_freezes_and_resume_continues():
    c = make_clock()
    u = c.update(10_000, 1_000_000, False, 1_004_000)  # paused, no fresh numbers
    assert u.changed and u.reason == "pause"
    assert c.position(1_004_000) == 14_000
    assert c.position(1_010_000) == 14_000  # stays frozen
    u = c.update(10_000, 1_000_000, True, 1_010_000)
    assert u.reason == "play"
    assert c.position(1_011_000) == 15_000


def test_pause_with_fresh_report_uses_report():
    c = make_clock()
    u = c.update(13_800, 1_004_000, False, 1_004_000)
    assert u.reason == "pause"
    assert c.position(1_009_000) == 13_800


def test_seek_while_paused():
    c = make_clock(playing=False)
    u = c.update(50_000, 1_001_000, False, 1_001_000)
    assert u.changed and u.reason == "seek" and c.position(1_002_000) == 50_000


def test_position_clamped_to_duration():
    c = make_clock(pos=199_000)
    assert c.position(1_000_000 + 10_000) == 200_000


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
    assert pb == {"v": 1, "type": "playback", "track_id": "abc", "playing": True,
                  "position_ms": 1234, "sampled_at_ms": 99}
    ly = P.lyrics_msg(P.Lyrics("abc", "synced", [P.LyricLine(0, 500, "hi")]))
    assert ly["lines"] == [{"start_ms": 0, "end_ms": 500, "text": "hi"}] and ly["plain"] is None
    assert P.settings_msg(5) == {"v": 1, "type": "settings", "lyrics_offset_ms": 5}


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
