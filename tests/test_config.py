"""config.json robustness: BOM, unreadable files, backups; where the file lives."""
import json
import sys
from pathlib import Path

import pytest

import afterglow.__main__ as main_mod
import afterglow.config as config_mod
from afterglow.config import Config, resolve_config_path, user_config_path

GUARD = Path(__file__).resolve().parent.parent / "electron" / "backend_guard.py"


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


def test_lyrics_kpoe_defaults_on_and_requires_a_boolean(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 250}))
    cfg = Config(path)
    assert cfg.lyrics_kpoe is True and cfg.settings["lyrics_kpoe"] is True

    for value in ("true", 1, None):
        path.write_text(json.dumps({"lyrics_kpoe": value}))
        cfg.reload()
        assert cfg.lyrics_kpoe is True

    assert cfg.apply_settings({"lyrics_kpoe": False}) == []
    assert Config(path).lyrics_kpoe is False
    assert cfg.apply_settings({"lyrics_kpoe": "true"}) == ["lyrics_kpoe"]
    assert cfg.settings["lyrics_kpoe"] is False
    assert cfg.apply_settings({"lyrics_kpoe": True}) == []
    assert Config(path).lyrics_kpoe is True


def test_lyrics_netease_defaults_on_and_requires_a_boolean(tmp_path):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 250}))
    cfg = Config(path)
    assert cfg.lyrics_netease is True and cfg.settings["lyrics_netease"] is True

    for value in ("true", 1, None):
        path.write_text(json.dumps({"lyrics_netease": value}))
        cfg.reload()
        assert cfg.lyrics_netease is True

    assert cfg.apply_settings({"lyrics_netease": False}) == []
    assert Config(path).lyrics_netease is False
    assert cfg.apply_settings({"lyrics_netease": "true"}) == ["lyrics_netease"]
    assert cfg.settings["lyrics_netease"] is False
    assert cfg.apply_settings({"lyrics_netease": True}) == []
    assert Config(path).lyrics_netease is True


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


def test_motion_artwork_is_on_by_default_and_a_saved_false_stays_false(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.motion_artwork is True and cfg.settings["motion_artwork"] is True
    assert cfg.motion_backgrounds is True and cfg.settings["motion_backgrounds"] is True
    assert json.loads(path.read_text())["motion_artwork"] is True
    # Never set (a file without the keys): on.
    path.write_text(json.dumps({"port": 8765}))
    assert cfg.reload()["motion_artwork"] is True and cfg.motion_backgrounds is True
    # An explicit false stays false, for both switches.
    path.write_text(json.dumps({"motion_artwork": False, "motion_backgrounds": False}))
    cfg.reload()
    assert cfg.motion_artwork is False and cfg.motion_backgrounds is False
    # A false without motion_backgrounds is the old default (a file from before it): switched on.
    path.write_text(json.dumps({"motion_artwork": False}))
    cfg.reload()
    assert cfg.motion_artwork is True and cfg.motion_backgrounds is True
    # Hand edits: the unofficial lookup is on only for a real `true` (an oddity stays off); the
    # backgrounds switch takes an oddity as its default (on).
    for value in ("true", "false", "yes", 1, 0, [1], {"on": True}, None):
        path.write_text(json.dumps({"motion_artwork": value, "motion_backgrounds": value}))
        cfg.reload()
        assert cfg.motion_artwork is False, value
        assert cfg.motion_backgrounds is True, value
    path.write_text(json.dumps({"motion_artwork": True}))
    assert cfg.reload()["motion_artwork"] is True
    # set_settings: a bool only, both keys.
    assert cfg.apply_settings({"motion_artwork": "false", "motion_backgrounds": 0}) == ["motion_artwork", "motion_backgrounds"]
    assert cfg.motion_artwork is True and cfg.motion_backgrounds is True
    assert cfg.apply_settings({"motion_artwork": False, "motion_backgrounds": False}) == []
    saved = json.loads(path.read_text())
    assert saved["motion_artwork"] is False and saved["motion_backgrounds"] is False
    assert cfg.settings["motion_backgrounds"] is False


def test_bubbles_options_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["bubbles_header"], cfg.settings["bubbles_background"]) == ("song", "cover")
    for value in ("song", "clock", "both", "none"):
        assert v("bubbles_header", value) == (True, value)
    for value in ("black", "art"):
        assert v("bubbles_background", value) == (True, value)
    for key, bad in (("bubbles_header", "Song"), ("bubbles_header", None), ("bubbles_header", ["song"]),
                     ("bubbles_background", "white"), ("bubbles_background", True)):
        assert v(key, bad)[0] is False, (key, bad)
    assert cfg.apply_settings({"bubbles_header": "none", "bubbles_background": "nope"}) == ["bubbles_background"]
    saved = json.loads(path.read_text())
    assert (saved["bubbles_header"], saved["bubbles_background"]) == ("none", "cover")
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


# -- where config.json lives (development: repo root; installed app: per user) ---------------

def test_development_default_is_the_repo_root():
    assert resolve_config_path(env={}, frozen=False) == config_mod.ROOT / "config.json"
    assert config_mod.DEFAULT_PATH == config_mod.ROOT / "config.json"
    assert resolve_config_path(None, env={"APPDATA": "C:/x"}, frozen=False) == config_mod.DEFAULT_PATH


def test_installed_backend_uses_the_per_user_file(tmp_path):
    env = {"APPDATA": str(tmp_path / "Roaming")}
    path = resolve_config_path(env=env, frozen=True, platform="win32")
    assert path == tmp_path / "Roaming" / "Afterglow" / "config.json"
    assert path == user_config_path(env, "win32")
    assert user_config_path({}, "win32") == Path.home() / "AppData" / "Roaming" / "Afterglow" / "config.json"


def test_installed_backend_on_a_mac_uses_application_support(tmp_path):
    """The Mac app keeps config.json beside Electron's own data, never in the app bundle."""
    env = {"HOME": str(tmp_path), "APPDATA": "C:/ignored"}
    path = resolve_config_path(env=env, frozen=True, platform="darwin")
    assert path == tmp_path / "Library" / "Application Support" / "Afterglow" / "config.json"
    assert user_config_path({}, "darwin") == Path.home() / "Library" / "Application Support" / "Afterglow" / "config.json"
    assert resolve_config_path(None, env=env, frozen=False, platform="darwin") == config_mod.DEFAULT_PATH


def test_config_argument_then_environment_variable_win(tmp_path):
    env = {"APPDATA": str(tmp_path), "AFTERGLOW_CONFIG": str(tmp_path / "env.json")}
    assert resolve_config_path(str(tmp_path / "arg.json"), env=env, frozen=True) == tmp_path / "arg.json"
    assert resolve_config_path(None, env=env, frozen=True) == tmp_path / "env.json"
    assert resolve_config_path(None, env=env, frozen=False) == tmp_path / "env.json"
    assert resolve_config_path("", env={}, frozen=False) == config_mod.DEFAULT_PATH


def test_first_run_creates_the_per_user_folder(tmp_path):
    path = resolve_config_path(env={"APPDATA": str(tmp_path / "Roaming"), "HOME": str(tmp_path / "home")},
                               frozen=True)
    assert path.is_relative_to(tmp_path) and not path.parent.exists()
    cfg = Config(path)
    assert json.loads(path.read_text("utf-8"))["port"] == 8765
    cfg.set_lyrics_offset(-300)
    assert json.loads(path.read_text("utf-8"))["lyrics_offset_ms"] == -300
    assert sorted(p.name for p in path.parent.iterdir()) == ["config.json", "config.json.write-lock"]


def test_a_file_without_monitors_gets_them_saved(tmp_path):
    """A hand-written config.json with no "monitors" key: newly seen monitors are
    saved, and the defaults are not changed for anyone else."""
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": -123, "my_note": "keep me"}))
    cfg = Config(path)
    cfg.register_monitors([{"id": "MON-1", "name": "Screen", "primary": True}])
    saved = json.loads(path.read_text())
    assert saved["monitors"] == {"MON-1": {"name": "Screen", "view": "kinetic", "enabled": True}}
    assert (saved["my_note"], saved["lyrics_offset_ms"]) == ("keep me", -123)
    assert config_mod.DEFAULTS["monitors"] == {}


def test_main_uses_the_config_argument(tmp_path, monkeypatch):
    """`afterglow --config PATH` (what the installed app runs) uses that file;
    without it a development copy still uses the repo root."""
    seen = {}

    class Stop(Exception):
        pass

    class FakeConfig:
        def __init__(self, path):
            seen["path"] = path
            raise Stop

    monkeypatch.setattr(main_mod, "Config", FakeConfig)
    monkeypatch.delenv("AFTERGLOW_CONFIG", raising=False)
    args = main_mod.argparse.Namespace(config=str(tmp_path / "c.json"), host=None, port=None, open=False, verbose=False)
    with pytest.raises(Stop):
        main_mod.asyncio.run(main_mod.main(args))
    assert seen["path"] == tmp_path / "c.json"
    args.config = None
    with pytest.raises(Stop):
        main_mod.asyncio.run(main_mod.main(args))
    assert seen["path"] == config_mod.DEFAULT_PATH


def _load_guard():
    import importlib.util

    spec = importlib.util.spec_from_file_location("backend_guard_under_test", GUARD)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_frozen_guard_runs_the_bundled_backend_and_has_no_mock(monkeypatch):
    guard = _load_guard()
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(guard, "_watch_parent", lambda: None)  # no stdin watching in a test
    ran = {}
    monkeypatch.setattr(main_mod, "run", lambda: ran.setdefault("argv", list(sys.argv)))
    monkeypatch.setattr(sys, "argv", ["afterglow-backend.exe", "backend", "--port", "8914", "--config", "C:/u/c.json"])
    guard.main()
    assert ran["argv"] == ["afterglow", "--port", "8914", "--config", "C:/u/c.json"]
    monkeypatch.setattr(sys, "argv", ["afterglow-backend.exe", "mock", "--port", "8914"])
    with pytest.raises(SystemExit) as e:
        guard.main()
    assert "not part of the installed app" in str(e.value)


def test_frozen_guard_passes_the_mac_script_host_flag_through(monkeypatch):
    """The frozen Mac backend starts its AppleScript helper as
    `<backend executable> --macos-script-host`; the guard must hand that to
    afterglow.__main__.run unchanged (which then runs script_host)."""
    guard = _load_guard()
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    watched = []
    monkeypatch.setattr(guard, "_watch_parent", lambda: watched.append(1))
    ran = {}
    monkeypatch.setattr(main_mod, "run", lambda: ran.setdefault("argv", list(sys.argv)))
    monkeypatch.setattr(sys, "argv", ["afterglow-backend", "--macos-script-host"])
    guard.main()
    assert ran["argv"] == ["afterglow-backend", "--macos-script-host"]
    assert watched == []  # no parent watch thread: the helper exits when its stdin closes
    # Not frozen (development): the flag is not a guard mode.
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    with pytest.raises(SystemExit):
        guard.main()


def test_font_styles_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import FONT_STYLES, validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["bubbles_clock_font"], cfg.settings["bubbles_song_font"]) == ("rounded", "system")
    for key in ("bubbles_clock_font", "bubbles_song_font"):
        for value in FONT_STYLES:
            assert v(key, value) == (True, value)
        for bad in ("Serif", "", None, 1, ["thin"]):
            assert v(key, bad)[0] is False, (key, bad)
    assert cfg.apply_settings({"bubbles_clock_font": "serif", "bubbles_song_font": "comic"}) == ["bubbles_song_font"]
    saved = json.loads(path.read_text())
    assert (saved["bubbles_clock_font"], saved["bubbles_song_font"]) == ("serif", "system")
    # Hand edits: anything unknown falls back to the default.
    path.write_text(json.dumps({"bubbles_clock_font": "wingdings", "bubbles_song_font": "thin"}))
    cfg.reload()
    assert (cfg.settings["bubbles_clock_font"], cfg.settings["bubbles_song_font"]) == ("rounded", "thin")


@pytest.mark.parametrize("bad", [None, "kinetic", [], [1, 2], 3, True])
def test_a_monitor_entry_that_is_not_an_object_is_dropped(tmp_path, bad):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"reduced_motion": True, "monitors": {
        "good": {"view": "kinetic", "enabled": False}, "bad": bad}}), encoding="utf-8")
    cfg = Config(path)  # used to raise AttributeError: the backend could not start
    assert cfg.data["reduced_motion"] is True  # the rest of the file still counts
    assert cfg.data["monitors"] == {"good": {"view": "kinetic", "enabled": False}}
    assert not (tmp_path / "config.json.bad").exists()
    # Writes (update / _read_strict) work too, and the dropped monitor is
    # registered again like a new one.
    cfg.set_lyrics_offset(250)
    cfg.register_monitors([{"id": "bad", "name": "Screen", "primary": True, "orientation": "landscape"}])
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["lyrics_offset_ms"] == 250
    assert saved["monitors"]["good"] == {"view": "kinetic", "enabled": False}
    assert saved["monitors"]["bad"]["view"] == "kinetic"
    assert cfg.reload()["monitors"] == saved["monitors"]


def test_view_backgrounds_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import BACKGROUNDS, VIEW_BACKGROUND_KEYS, validate_setting as v

    assert BACKGROUNDS == ("black", "art", "color", "pools", "cover")
    path = tmp_path / "config.json"
    cfg = Config(path)
    expected = {"kinetic_background": "black", "constellation_background": "black",
                "ribbon_background": "cover", "neon_background": "black",
                "cascade_background": "cover", "album_background": "color",
                "lens_background": "art", "glass_background": "black"}
    assert {k: cfg.settings[k] for k in VIEW_BACKGROUND_KEYS} == expected
    assert cfg.settings["bubbles_background"] == "cover"
    for key in VIEW_BACKGROUND_KEYS + ("bubbles_background",):
        for value in BACKGROUNDS:
            if key == "album_background" and value == "cover":
                continue  # the Album view has no "cover": test_cover_background below
            assert v(key, value) == (True, value)
        for bad in ("Art", "colour", "", None, 1, True, ["art"]):
            assert v(key, bad)[0] is False, (key, bad)
    # set_settings: a bad value is rejected, the rest applies and is saved.
    assert cfg.apply_settings({"neon_background": "art", "album_background": "black",
                               "bubbles_background": "color", "kinetic_background": "white"}) == ["kinetic_background"]
    saved = json.loads(path.read_text())
    assert (saved["neon_background"], saved["album_background"], saved["bubbles_background"],
            saved["kinetic_background"]) == ("art", "black", "color", "black")
    # Hand edits: anything unknown falls back to the default.
    path.write_text(json.dumps({"album_background": "sparkly", "ribbon_background": "color",
                                "cascade_background": 3}))
    cfg.reload()
    assert (cfg.settings["album_background"], cfg.settings["ribbon_background"],
            cfg.settings["cascade_background"]) == ("color", "color", "cover")


def test_cover_background_every_view_but_album(tmp_path):
    from afterglow.config import VIEW_BACKGROUND_KEYS, SETTINGS_KEYS, validate_setting as v

    for key in VIEW_BACKGROUND_KEYS + ("bubbles_background",):
        assert key in SETTINGS_KEYS
        if key == "album_background":
            assert v(key, "cover")[0] is False
        else:
            assert v(key, "cover") == (True, "cover")
        assert v(key, "Cover")[0] is False
    path = tmp_path / "config.json"
    cfg = Config(path)
    # the defaults: Album's colors, the sharp cover for Bubbles, Ribbon and Cascade, the blurred
    # art for Lens, and black for the rest
    assert cfg.settings["album_background"] == "color"
    want = {"bubbles_background": "cover", "ribbon_background": "cover", "cascade_background": "cover",
            "lens_background": "art"}
    assert all(cfg.settings[k] == want.get(k, "black")
               for k in VIEW_BACKGROUND_KEYS + ("bubbles_background",) if k != "album_background")
    assert cfg.apply_settings({"lens_background": "cover", "bubbles_background": "cover",
                               "album_background": "cover"}) == ["album_background"]
    saved = json.loads(path.read_text())
    assert (saved["lens_background"], saved["bubbles_background"], saved["album_background"]) == ("cover", "cover", "color")
    # Hand edits: "cover" is kept where allowed, falls back to the default for Album and for typos.
    path.write_text(json.dumps({"neon_background": "cover", "album_background": "cover", "ribbon_background": "covers"}))
    cfg.reload()
    assert (cfg.settings["neon_background"], cfg.settings["album_background"],
            cfg.settings["ribbon_background"]) == ("cover", "color", "cover")
    # the settings message carries it as is (message format v1: a new value, no new field)
    from afterglow.protocol import settings_msg
    msg = settings_msg(0, lens_background="cover", bubbles_background="cover")
    assert (msg["lens_background"], msg["bubbles_background"], msg["album_background"]) == ("cover", "cover", "color")


def test_lyric_style_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import FONT_STYLES, SETTINGS_KEYS, validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["lyrics_font"], cfg.settings["lyrics_align"]) == ("view", "view")
    assert "lyrics_font" in SETTINGS_KEYS and "lyrics_align" in SETTINGS_KEYS
    for value in ("view",) + FONT_STYLES:
        assert v("lyrics_font", value) == (True, value)
    for value in ("view", "left", "center"):
        assert v("lyrics_align", value) == (True, value)
    for bad in ("Serif", "comic", "", None, 1, True, ["serif"]):
        assert v("lyrics_font", bad)[0] is False, bad
    for bad in ("right", "centre", "Left", "", None, 0, False):
        assert v("lyrics_align", bad)[0] is False, bad
    assert cfg.apply_settings({"lyrics_font": "serif", "lyrics_align": "justify"}) == ["lyrics_align"]
    saved = json.loads(path.read_text())
    assert (saved["lyrics_font"], saved["lyrics_align"]) == ("serif", "view")
    path.write_text(json.dumps({"lyrics_font": "wingdings", "lyrics_align": "left"}))
    cfg.reload()
    assert (cfg.settings["lyrics_font"], cfg.settings["lyrics_align"]) == ("view", "left")
    path.write_text(json.dumps({"lyrics_font": "thin", "lyrics_align": 3}))
    cfg.reload()
    assert (cfg.settings["lyrics_font"], cfg.settings["lyrics_align"]) == ("thin", "view")


def test_bubbles_map_moments_default_validation_and_hand_edits(tmp_path):
    from afterglow.config import validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings["bubbles_map_moments"] is True
    assert v("bubbles_map_moments", False) == (True, False)
    for bad in ("false", 0, 1, None, "no"):
        assert v("bubbles_map_moments", bad)[0] is False, bad
    assert cfg.apply_settings({"bubbles_map_moments": "off", "bubbles_place_card": False}) == ["bubbles_map_moments"]
    assert cfg.apply_settings({"bubbles_map_moments": False}) == []
    assert json.loads(path.read_text())["bubbles_map_moments"] is False
    # a hand edit that is not a bool falls back to the default
    path.write_text(json.dumps({"bubbles_map_moments": "nope", "my_note": 1}))
    cfg.reload()
    assert cfg.settings["bubbles_map_moments"] is True


def test_lyrics_extra_default_validation_and_hand_edits(tmp_path):
    from afterglow.config import SETTINGS_KEYS, SETTABLE_KEYS, validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings["lyrics_extra"] == "off"
    assert "lyrics_extra" in SETTINGS_KEYS and "lyrics_extra" in SETTABLE_KEYS
    for value in ("off", "translation", "roman"):
        assert v("lyrics_extra", value) == (True, value)
    for bad in ("Translation", "both", "", None, 0, False, ["roman"]):
        assert v("lyrics_extra", bad)[0] is False, bad
    assert cfg.apply_settings({"lyrics_extra": "translation"}) == []
    assert json.loads(path.read_text())["lyrics_extra"] == "translation"
    assert cfg.apply_settings({"lyrics_extra": "bogus"}) == ["lyrics_extra"]
    assert json.loads(path.read_text())["lyrics_extra"] == "translation"
    path.write_text(json.dumps({"lyrics_extra": "roman"}))
    assert cfg.reload()["lyrics_extra"] == "roman"
    path.write_text(json.dumps({"lyrics_extra": "invalid"}))
    assert cfg.reload()["lyrics_extra"] == "off"
def test_controlbar_options_defaults_validation_and_hand_edits(tmp_path):
    from afterglow.config import SETTINGS_KEYS, validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert (cfg.settings["controlbar_hide"], cfg.settings["controlbar_position"],
            cfg.settings["controlbar_size"]) == ("normal", "bottom", "normal")
    for key in ("controlbar_hide", "controlbar_position", "controlbar_size"):
        assert key in SETTINGS_KEYS
    for value in ("fast", "normal", "slow", "never"):
        assert v("controlbar_hide", value) == (True, value)
    for value in ("bottom", "top"):
        assert v("controlbar_position", value) == (True, value)
    for value in ("normal", "compact"):
        assert v("controlbar_size", value) == (True, value)
    for key, bad in (("controlbar_hide", "Fast"), ("controlbar_hide", None), ("controlbar_position", "left"),
                     ("controlbar_size", "big"), ("controlbar_size", True), ("controlbar_hide", ["slow"])):
        assert v(key, bad)[0] is False
    assert cfg.apply_settings({"controlbar_size": "compact", "controlbar_position": "middle"}) == ["controlbar_position"]
    assert cfg.settings["controlbar_size"] == "compact" and cfg.settings["controlbar_position"] == "bottom"
    path.write_text(json.dumps({"controlbar_hide": "never", "controlbar_size": "huge"}))
    cfg = Config(path)
    assert (cfg.settings["controlbar_hide"], cfg.settings["controlbar_size"]) == ("never", "normal")



def test_render_quality_default_validation_hand_edits_and_save(tmp_path):
    from afterglow.config import RENDER_QUALITIES, SETTINGS_KEYS, SETTABLE_KEYS, validate_setting as v

    assert RENDER_QUALITIES == ("auto", "full", "balanced")
    assert "render_quality" in SETTINGS_KEYS and "render_quality" in SETTABLE_KEYS
    # sent after the player bar options and the per-view lyric sizes, before the views' own look options
    assert SETTINGS_KEYS.index("render_quality") == SETTINGS_KEYS.index("lyrics_text_scale_views") + 1
    assert SETTINGS_KEYS.index("lyrics_text_scale_views") == SETTINGS_KEYS.index("controlbar_size") + 1
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings["render_quality"] == "auto"
    assert json.loads(path.read_text())["render_quality"] == "auto"  # a new file carries the default
    for value in RENDER_QUALITIES:
        assert v("render_quality", value) == (True, value)
    for bad in ("Auto", "low", "", None, 1, True, ["full"]):
        assert v("render_quality", bad)[0] is False
    assert cfg.apply_settings({"render_quality": "balanced"}) == []
    assert json.loads(path.read_text())["render_quality"] == "balanced"
    assert Config(path).settings["render_quality"] == "balanced"  # survives a restart
    assert cfg.apply_settings({"render_quality": "ultra", "controlbar_size": "compact"}) == ["render_quality"]
    assert cfg.settings["render_quality"] == "balanced" and cfg.settings["controlbar_size"] == "compact"
    for bad in ("FULL", 2, None):  # a hand edit that isn't a value: the default
        path.write_text(json.dumps({"render_quality": bad}))
        assert cfg.reload()["render_quality"] == "auto"
    path.write_text(json.dumps({"render_quality": "full"}))
    assert cfg.reload()["render_quality"] == "full"
    path.write_text(json.dumps({"port": 8765}))  # a file from before the setting
    assert Config(path).settings["render_quality"] == "auto"

def test_old_config_gets_live_album_art_once(tmp_path):
    path = tmp_path / "config.json"
    # a file from before motion_backgrounds: its saved false was only the old default
    path.write_text(json.dumps({"port": 8765, "motion_artwork": False}))
    cfg = Config(path)
    assert cfg.motion_artwork is True and cfg.motion_backgrounds is True
    saved = json.loads(path.read_text())
    assert saved["motion_artwork"] is True and saved["motion_backgrounds"] is True
    # once only: a false saved after that stays false across restarts
    cfg.apply_settings({"motion_artwork": False})
    assert Config(path).motion_artwork is False
    # a file that already has motion_backgrounds keeps its false
    path.write_text(json.dumps({"motion_artwork": False, "motion_backgrounds": True}))
    assert Config(path).motion_artwork is False
    # a file without the keys at all: on, and written out
    path.write_text(json.dumps({"port": 8765}))
    assert Config(path).motion_artwork is True
    assert json.loads(path.read_text())["motion_backgrounds"] is True


def test_motion_switch_on_survives_a_failed_startup_write(tmp_path, monkeypatch):
    import json as _json
    from afterglow import config as C

    p = tmp_path / "config.json"
    p.write_text(_json.dumps({"motion_artwork": False}), encoding="utf-8")
    real_write = C.Config._write
    monkeypatch.setattr(C.Config, "_write", lambda self, data: (_ for _ in ()).throw(OSError("locked")))
    cfg = C.Config(p)
    assert cfg.data["motion_artwork"] is True
    monkeypatch.setattr(C.Config, "_write", real_write)
    cfg.update(lambda d: None)  # the next save re-reads the old file
    assert cfg.data["motion_artwork"] is True


@pytest.mark.parametrize("fails", ["lock", "write"])
def test_first_start_runs_on_defaults_when_the_file_cannot_be_saved(tmp_path, monkeypatch, fails):
    path = tmp_path / "config.json"

    def full(*args):
        raise OSError("disk full")

    with monkeypatch.context() as m:
        if fails == "lock":
            m.setattr(config_mod, "_config_write_lock", full)
        else:
            m.setattr(Config, "_write", full)
        cfg = Config(path)
        assert cfg.data["port"] == 8765
        assert cfg.reload()["port"] == 8765
        with pytest.raises(OSError):  # a change still says that it was not saved
            cfg.set_lyrics_offset(100)
        assert cfg.lyrics_offset_ms == 0
    assert not path.exists()
    assert cfg.set_lyrics_offset(100) == 100  # the disk has room again
    assert json.loads(path.read_text())["lyrics_offset_ms"] == 100


def test_a_folder_that_cannot_be_looked_at_starts_on_defaults_and_is_never_written(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"lyrics_offset_ms": 40}))
    real = type(path).stat

    def denied(self, **kwargs):
        if self.name.startswith("config.json"):
            raise PermissionError(13, "denied")
        return real(self, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(type(path), "stat", denied)
        m.setattr(type(path), "exists", lambda self: bool(self.stat()))  # as Python 3.12 does
        m.setattr(Config, "_read_file", lambda self: self.path.stat())
        cfg = Config(path)
        assert cfg.lyrics_offset_ms == 0
        with pytest.raises(OSError):
            cfg.set_lyrics_offset(100)
    assert json.loads(path.read_text()) == {"lyrics_offset_ms": 40}
    assert cfg.reload()["lyrics_offset_ms"] == 40


def test_reload_keeps_screens_that_are_not_saved_yet(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    cfg = Config(path)
    mon = {"id": "m", "name": "Screen", "primary": True, "orientation": "landscape", "x": 0, "y": 0,
           "width": 1920, "height": 1080}

    def full(*args):
        raise OSError("disk full")

    with monkeypatch.context() as m:
        m.setattr(Config, "_write", full)
        view = cfg.register_monitors([mon])["monitors"]["m"]["view"]
    assert cfg.reload()["monitors"]["m"]["view"] == view
    path.write_text(json.dumps({"monitors": {"m": {"name": "Screen", "view": "neon", "enabled": True}}}))
    assert cfg.reload()["monitors"]["m"]["view"] == "neon"  # the file's own choice wins


def test_lyric_size_per_view(tmp_path):
    """lyrics_text_scale_views: a size per view, merged by set_settings, checked like lyrics_text_scale."""
    from afterglow.config import VIEW_NAMES, merge_text_scale_views, validate_setting
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings["lyrics_text_scale_views"] == {}
    v = validate_setting
    assert v("lyrics_text_scale_views", {"bubbles": 1.15}) == (True, {"bubbles": 1.15})
    assert v("lyrics_text_scale_views", {"album": 0.75, "glass": 1.5, "neon": None}) == (True, {"album": 0.75, "glass": 1.5, "neon": None})
    for bad in ({}, [], "1.2", None, {"bubbles": 1.6}, {"bubbles": 0.7}, {"bubbles": "1"}, {"bubbles": True},
                {"album_art": 1.0}, {"floating": 1.0}, {"__proto__": 1.0}, {"bubbles": 1.1, "nope": 1.0}):
        assert v("lyrics_text_scale_views", bad)[0] is False, bad
    assert set(VIEW_NAMES) == {"album", "bubbles", "cascade", "constellation", "kinetic", "lens", "neon", "ribbon", "aura", "glass", "notifications", "liquid", "map", "eclipse", "vinyl"}
    # set_settings merges: other views keep their size, null removes one (it then follows lyrics_text_scale)
    assert cfg.apply_settings({"lyrics_text_scale_views": {"bubbles": 1.15, "neon": 0.9}}) == []
    assert cfg.apply_settings({"lyrics_text_scale_views": {"neon": None, "album": 1.25}}) == []
    assert cfg.settings["lyrics_text_scale_views"] == {"album": 1.25, "bubbles": 1.15}
    assert json.loads(path.read_text())["lyrics_text_scale_views"] == {"album": 1.25, "bubbles": 1.15}
    assert cfg.apply_settings({"lyrics_text_scale_views": {"bubbles": 9}, "lyrics_text_scale": 1.2}) == ["lyrics_text_scale_views"]
    assert cfg.settings["lyrics_text_scale_views"] == {"album": 1.25, "bubbles": 1.15}
    assert cfg.settings["lyrics_text_scale"] == 1.2, "the global size stays: the fallback"
    assert merge_text_scale_views({"bubbles": 1.0}, {"bubbles": None}) == {}
    # hand-edited: unknown views dropped, numbers clamped, the rest falls back to nothing
    path.write_text(json.dumps({"lyrics_text_scale_views": {"bubbles": 3, "neon": 0.1, "kinetic": "big", "nope": 1.0}}))
    assert Config(path).settings["lyrics_text_scale_views"] == {"bubbles": 1.5, "neon": 0.75}
    path.write_text(json.dumps({"lyrics_text_scale_views": [1.2]}))
    assert Config(path).settings["lyrics_text_scale_views"] == {}


def test_album_lyrics_size_becomes_the_album_lyric_size(tmp_path):
    """The retired album_lyrics_size carries over to the Album view's lyric size, once."""
    path = tmp_path / "config.json"
    for old, size in (("small", 0.8), ("large", 1.25)):
        path.write_text(json.dumps({"album_lyrics_size": old}))
        assert Config(path).settings["lyrics_text_scale_views"] == {"album": size}, old
    path.write_text(json.dumps({"album_lyrics_size": "medium"}))
    assert Config(path).settings["lyrics_text_scale_views"] == {}
    # once the per-view sizes exist, the old key no longer counts
    path.write_text(json.dumps({"album_lyrics_size": "large", "lyrics_text_scale_views": {"bubbles": 1.1}}))
    assert Config(path).settings["lyrics_text_scale_views"] == {"bubbles": 1.1}


def test_lyric_size_odd_values_never_stop_the_backend(tmp_path):
    """A non-string album_lyrics_size is ignored; a huge integer size is clamped or rejected, never a crash."""
    path = tmp_path / "config.json"
    for odd in ([], {}, 3, None, True):
        path.write_text(json.dumps({"album_lyrics_size": odd}))
        assert Config(path).settings["lyrics_text_scale_views"] == {}, odd
    huge = "1" + "0" * 400
    path.write_text('{"lyrics_text_scale": %s, "lyrics_text_scale_views": {"album": %s, "neon": -%s}}' % (huge, huge, huge))
    s = Config(path).settings
    assert s["lyrics_text_scale"] == 1.5
    assert s["lyrics_text_scale_views"] == {"album": 1.5, "neon": 0.75}
    from afterglow.config import validate_setting
    big = int(huge)
    for key, value in (("lyrics_text_scale", big), ("lyrics_text_scale_views", {"album": big})):
        assert validate_setting(key, value)[0] is False, f"{key}: a huge number is rejected"


def test_lyrics_full_line_default_validation_and_hand_edits(tmp_path):
    from afterglow.config import SETTABLE_KEYS, validate_setting as v

    path = tmp_path / "config.json"
    cfg = Config(path)
    assert cfg.settings["lyrics_full_line"] is False and "lyrics_full_line" in SETTABLE_KEYS
    assert v("lyrics_full_line", True) == (True, True)
    for bad in ("true", 1, None):
        assert v("lyrics_full_line", bad)[0] is False, bad
    assert cfg.apply_settings({"lyrics_full_line": True}) == []
    assert json.loads(path.read_text())["lyrics_full_line"] is True
    path.write_text(json.dumps({"lyrics_full_line": "yes"}))
    assert cfg.reload()["lyrics_full_line"] is False
