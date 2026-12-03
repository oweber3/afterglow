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
