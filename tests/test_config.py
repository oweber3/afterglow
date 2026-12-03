"""config.json robustness: BOM, unreadable files, backups."""
import json

import pytest

import afterglow.config as config_mod
from afterglow.config import Config


@pytest.fixture(autouse=True)
def fast_retries(monkeypatch):
    monkeypatch.setattr(config_mod, "READ_RETRY_S", 0.0)


def test_utf8_bom_is_read(tmp_path):
    path = tmp_path / "config.json"
    body = json.dumps({"lyrics_offset_ms": 250, "monitors": {"m": {"view": "neon"}}})
    path.write_bytes(b"\xef\xbb\xbf" + body.encode())
    cfg = Config(path)
    assert cfg.lyrics_offset_ms == 250
    assert not (tmp_path / "config.json.bad").exists()
    cfg.set_lyrics_offset(300)
    assert json.loads(path.read_text("utf-8"))["monitors"]["m"]["view"] == "neon"


def test_update_never_overwrites_an_unreadable_file(tmp_path):
    path = tmp_path / "config.json"
    good = {"lyrics_offset_ms": 40, "monitors": {"m": {"name": "X", "view": "neon", "enabled": True}}}
    path.write_text(json.dumps(good))
    cfg = Config(path)
    path.write_text("")  # an editor or OneDrive mid-save
    with pytest.raises(OSError):
        cfg.set_lyrics_offset(100)
    assert path.read_text() == ""
    assert cfg.data["monitors"]["m"]["view"] == "neon"  # in-memory settings kept
    path.write_text(json.dumps(good))  # the file comes back: writes work again
    assert cfg.set_lyrics_offset(100) == 100
    assert json.loads(path.read_text())["monitors"]["m"]["view"] == "neon"


def test_update_retries_a_briefly_unreadable_file(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 1}))
    cfg = Config(path)
    real = Config._read_file
    calls = []

    def flaky(self):
        calls.append(1)
        if len(calls) < 3:
            raise OSError("locked")
        return real(self)

    monkeypatch.setattr(Config, "_read_file", flaky)
    assert cfg.set_lyrics_offset(5) == 5
    assert len(calls) == 3


def test_reload_keeps_settings_when_the_file_is_unreadable(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 77}))
    cfg = Config(path)
    path.write_text("{ broken")
    assert cfg.reload()["lyrics_offset_ms"] == 77


def test_first_backup_is_kept(tmp_path):
    path = tmp_path / "config.json"
    path.write_text("first bad")
    Config(path)
    bad = tmp_path / "config.json.bad"
    assert bad.read_text() == "first bad"
    path.write_text("second bad")
    Config(path)
    assert bad.read_text() == "first bad"


def test_backup_failure_does_not_crash(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text("{ nope")

    def boom(*a, **k):
        raise PermissionError("locked")

    monkeypatch.setattr(config_mod.shutil, "copyfile", boom)
    assert Config(path).data["port"] == 8765


def test_motion_artwork_is_off_by_default_and_strict(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.motion_artwork is False and cfg.settings["motion_artwork"] is False
    assert json.loads(path.read_text())["motion_artwork"] is False
    # Hand edits: only a real `true` turns the unofficial lookup on.
    for value in ("true", "yes", 1, [1], {"on": True}, None):
        path.write_text(json.dumps({"motion_artwork": value}))
        assert cfg.reload()["motion_artwork"] is False, value
    path.write_text(json.dumps({"motion_artwork": True}))
    assert cfg.reload()["motion_artwork"] is True
    # set_settings: a bool only.
    assert cfg.apply_settings({"motion_artwork": "false"}) == ["motion_artwork"]
    assert cfg.motion_artwork is True
    assert cfg.apply_settings({"motion_artwork": False}) == []
    assert json.loads(path.read_text())["motion_artwork"] is False


def test_bubbles_options_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["bubbles_header"], cfg.settings["bubbles_background"]) == ("song", "black")
    for value in ("song", "clock", "both", "none"):
        assert v("bubbles_header", value) == (True, value)
    for value in ("black", "art"):
        assert v("bubbles_background", value) == (True, value)
    for key, bad in (("bubbles_header", "Song"), ("bubbles_header", None), ("bubbles_header", ["song"]),
                     ("bubbles_background", "white"), ("bubbles_background", True)):
        assert v(key, bad)[0] is False, (key, bad)
    assert cfg.apply_settings({"bubbles_header": "none", "bubbles_background": "nope"}) == ["bubbles_background"]
    saved = json.loads(path.read_text())
    assert (saved["bubbles_header"], saved["bubbles_background"]) == ("none", "black")
    # Hand edits: anything unknown falls back to the default.
    path.write_text(json.dumps({"bubbles_header": "everything", "bubbles_background": "art"}))
    cfg.reload()
    assert (cfg.settings["bubbles_header"], cfg.settings["bubbles_background"]) == ("song", "art")


def test_look_options_defaults_validation_clamp_and_hand_edits(tmp_path):
    from afterglow.config import validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["lyrics_text_scale"], cfg.settings["accent_color"],
            cfg.settings["bubbles_place_card"]) == (1.0, "album", True)
    # set_settings rules: strict.
    for ok in (0.75, 1, 1.0, 1.05, 1.5):
        assert v("lyrics_text_scale", ok) == (True, ok)
    for bad in (0.74, 1.51, 0, -1, True, "1", None, float("nan")):
        assert v("lyrics_text_scale", bad)[0] is False, bad
    for ok in ("album", "#000000", "#ff8800", "#0a1b2c"):
        assert v("accent_color", ok) == (True, ok)
    for bad in ("Album", "#FF8800", "#fff", "ff8800", "#ff88000", "#gg0000", "red", "", None, 5, ["album"]):
        assert v("accent_color", bad)[0] is False, bad
    assert v("bubbles_place_card", False) == (True, False)
    for bad in ("false", 0, None):
        assert v("bubbles_place_card", bad)[0] is False, bad
    assert cfg.apply_settings({"lyrics_text_scale": 2, "accent_color": "#abcdef",
                               "bubbles_place_card": False}) == ["lyrics_text_scale"]
    saved = json.loads(path.read_text())
    assert (saved["lyrics_text_scale"], saved["accent_color"], saved["bubbles_place_card"]) == (1.0, "#abcdef", False)
    # Hand edits: the scale is clamped, a wrong type or bad colour falls back, unknown keys stay.
    path.write_text(json.dumps({"lyrics_text_scale": 5, "accent_color": "#ABCDEF",
                                "bubbles_place_card": "yes", "my_note": 1}))
    cfg.reload()
    assert (cfg.settings["lyrics_text_scale"], cfg.settings["accent_color"],
            cfg.settings["bubbles_place_card"]) == (1.5, "#abcdef", True)
    path.write_text(json.dumps({"lyrics_text_scale": 0.1}))
    assert Config(path).settings["lyrics_text_scale"] == 0.75
    path.write_text(json.dumps({"lyrics_text_scale": "big", "accent_color": 7}))
    cfg.reload()
    assert (cfg.settings["lyrics_text_scale"], cfg.settings["accent_color"]) == (1.0, "album")
    path.write_text(json.dumps({"accent_color": "orange", "lyrics_text_scale": True, "my_note": 1}))
    cfg.reload()
    assert (cfg.settings["lyrics_text_scale"], cfg.settings["accent_color"]) == (1.0, "album")
    cfg.apply_settings({"accent_color": "#123456"})
    assert json.loads(path.read_text())["my_note"] == 1
