"""Each lyric view's own look options: the list (web/shared/data/viewoptions.json), config.json,
set_settings and the `settings` message (afterglow/viewoptions.py)."""

from __future__ import annotations

import json

import pytest

from afterglow import protocol as P
from afterglow import viewoptions
from afterglow.config import DEFAULTS, SETTABLE_KEYS, SETTINGS_KEYS, Config, validate_setting

# Every option and its default, in wire order. Message format v1: a field may be added, never
# renamed or removed, so this list only grows (the card options moved from Lens to Glass before
# either was released). Each default is the view's look from before the
# option existed.
PINNED = {
    "album_layout": "cover", "album_card_style": "glass", "album_cover_size": "medium", "album_corners": "soft",
    "album_colors": "album", "album_glow": "normal", "album_align": "center", "album_show_album": False,
    "album_progress": True, "album_controls": True, "album_idle_text": True, "album_lyrics_size": "medium",
    "album_lyrics_dim": "normal", "bubbles_card_style": "row", "bubbles_card_album": False, "bubbles_theme": "classic",
    "bubbles_shape": "round", "bubbles_tail": "corner", "bubbles_column": "normal", "bubbles_history": "normal",
    "bubbles_bounce": "normal", "bubbles_ripples": True, "bubbles_typing": True, "bubbles_duet_sides": True,
    "bubbles_backing": False, "bubbles_timestamp": False, "bubbles_pause_sides": False, "cascade_card": "off",
    "cascade_card_position": "top-left", "cascade_size": "medium", "cascade_echo": "faint", "cascade_spacing": "normal",
    "cascade_case": "as-is", "cascade_theme": "album", "cascade_highlight": "glow", "cascade_underline": "sweep",
    "cascade_glow": "normal", "cascade_movement": "normal", "constellation_card": "off", "constellation_card_position": "center",
    "constellation_colors": "album", "constellation_star_shape": "four", "constellation_star_size": "medium",
    "constellation_label_size": "medium", "constellation_links": "solid", "constellation_link_brightness": "normal",
    "constellation_sky": "normal", "constellation_drift": True, "constellation_linger": "normal", "constellation_ghost": False,
    "kinetic_card": "off", "kinetic_card_place": "left", "kinetic_card_art": True, "kinetic_entrance": "rise",
    "kinetic_speed": "normal", "kinetic_history": "3", "kinetic_position": "middle", "kinetic_colour": "accent",
    "kinetic_glow": "soft", "kinetic_blur": True, "neon_card": "always", "neon_card_frame": "tube",
    "neon_card_place": "center", "neon_colours": "album", "neon_glow": "normal", "neon_flicker": "subtle",
    "neon_outline": True, "neon_wall": "brick", "neon_wash": True, "ribbon_card": "always",
    "ribbon_card_place": "left", "ribbon_card_progress": True, "ribbon_wave": "gentle", "ribbon_trail": "normal",
    "ribbon_head": "soft", "ribbon_idle": True, "ribbon_speed": "normal", "ribbon_lift": True,
    "ribbon_sung": "white", "lens_song_card": True, "lens_highlight": "accent", "aura_card": True,
    "aura_intensity": "rich", "aura_softness": "soft", "aura_drift": "medium", "aura_pulse": True,
    "glass_song_card": True, "glass_surface": "glass", "glass_highlight": "accent", "glass_rotation": "gentle",
    "glass_speed": "slow", "glass_tilt": "slight", "lens_text": "glow", "lens_accent_words": True,
    "liquid_background": "cover", "liquid_highlight": "accent", "liquid_melt": True,
    "map_fills_display": False, "map_tilted": True, "map_background": "pools", "eclipse_flow": "auto",
    "notifications_background": "black", "notifications_top": "none",
    "album_karaoke": False, "bubbles_karaoke": False, "cascade_karaoke": False, "constellation_karaoke": False,
    "kinetic_karaoke": False, "lens_karaoke": False, "neon_karaoke": False, "ribbon_karaoke": False,
    "aura_karaoke": False, "glass_karaoke": False, "liquid_karaoke": False, "notifications_karaoke": False,
    "map_karaoke": False, "eclipse_karaoke": False,
}


def test_the_list_is_pinned():
    assert viewoptions.VIEW_OPTION_DEFAULTS == PINNED
    assert list(viewoptions.VIEW_OPTION_DEFAULTS) == list(PINNED)
    per_view: dict[str, int] = {}
    for key in PINNED:
        per_view[key.split("_")[0]] = per_view.get(key.split("_")[0], 0) + 1
    assert per_view == {"album": 14, "bubbles": 15, "cascade": 12, "constellation": 13, "kinetic": 11,
                        "neon": 10, "ribbon": 11, "lens": 5, "aura": 6, "glass": 7, "liquid": 4, "map": 4, "eclipse": 2, "notifications": 3}


def test_every_option_is_sent_settable_and_saved():
    for key, default in PINNED.items():
        assert key in SETTINGS_KEYS and key in SETTABLE_KEYS, key
        assert DEFAULTS[key] == default, key
    # after the earlier fields, in the list's order
    assert SETTINGS_KEYS[-len(PINNED):] == tuple(PINNED)


CHAT = ("bubbles_duet_sides", "bubbles_backing", "bubbles_timestamp", "bubbles_pause_sides")


def test_the_chat_details_toggles(tmp_path):
    """The Bubbles chat details: a duet's singers keep their own sides by default; backing
    vocals, the time stamps and the pause rule are off. Each is a plain true/false."""
    assert [viewoptions.VIEW_OPTION_DEFAULTS[k] for k in CHAT] == [True, False, False, False]
    path = tmp_path / "config.json"
    cfg = Config(path)
    assert [cfg.settings[k] for k in CHAT] == [True, False, False, False]
    for key in CHAT:
        assert validate_setting(key, True) == (True, True)
        assert validate_setting(key, False) == (True, False)
        for bad in ("false", 0, 1, None, [], {}):
            assert validate_setting(key, bad)[0] is False, (key, bad)
    assert cfg.apply_settings({"bubbles_duet_sides": False, "bubbles_pause_sides": True}) == []
    saved = json.loads(path.read_text())
    assert (saved["bubbles_duet_sides"], saved["bubbles_pause_sides"]) == (False, True)
    assert cfg.apply_settings({"bubbles_backing": "on"}) == ["bubbles_backing"]
    # a hand-edited value of the wrong type falls back to its default
    path.write_text(json.dumps({"bubbles_backing": "yes", "bubbles_timestamp": True, "my_note": 1}))
    cfg.reload()
    assert (cfg.settings["bubbles_backing"], cfg.settings["bubbles_timestamp"]) == (False, True)


def test_settings_message_carries_every_option():
    msg = P.settings_msg(0)
    assert list(msg)[-len(PINNED):] == list(PINNED)
    assert {k: msg[k] for k in PINNED} == PINNED
    assert P.settings_msg(0, album_glow="strong")["album_glow"] == "strong"
    with pytest.raises(TypeError):
        P.settings_msg(0, album_glitter="lots")


def test_set_settings_validation():
    assert validate_setting("album_glow", "strong") == (True, "strong")
    assert validate_setting("kinetic_history", "0") == (True, "0")
    for bad in ("Strong", "", None, 1, True, ["strong"]):
        assert validate_setting("album_glow", bad)[0] is False, bad
    assert validate_setting("kinetic_history", 0)[0] is False  # a string, as the view expects
    assert validate_setting("neon_wash", False) == (True, False)
    for bad in ("false", 0, 1, None):
        assert validate_setting("neon_wash", bad)[0] is False, bad
    # a colour option: its named values or a lowercase #rrggbb, like accent_color
    for good in ("accent", "white", "#ff9f1c"):
        assert validate_setting("lens_highlight", good) == (True, good)
    for bad in ("#FF9F1C", "#fff", "red", "album", 0, None):
        assert validate_setting("lens_highlight", bad)[0] is False, bad


def test_config_file_defaults_hand_edits_and_round_trip(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    saved = json.loads(path.read_text())
    assert {k: saved[k] for k in PINNED} == PINNED
    assert list(saved)[-1] == "monitors"
    # hand edits: invalid values fall back to the default; an upper-case colour is fine
    path.write_text(json.dumps({"album_glow": "blinding", "neon_wash": "no", "kinetic_history": 3,
                                "lens_highlight": "#FFAA00", "cascade_case": "upper", "aura_pulse": False}))
    cfg.reload()
    s = cfg.settings
    assert (s["album_glow"], s["neon_wash"], s["kinetic_history"]) == ("normal", True, "3")
    assert (s["lens_highlight"], s["cascade_case"], s["aura_pulse"]) == ("#ffaa00", "upper", False)
    path.write_text(json.dumps({"lens_highlight": "pink"}))
    cfg.reload()
    assert cfg.settings["lens_highlight"] == "accent"


def test_apply_settings_saves_valid_and_rejects_bad(tmp_path):
    path = tmp_path / "config.json"
    cfg = Config(path)
    rejected = cfg.apply_settings({"album_layout": "card", "lens_highlight": "#123456", "bubbles_ripples": False,
                                   "ribbon_wave": "tsunami", "aura_card": "off"})
    assert sorted(rejected) == ["aura_card", "ribbon_wave"]
    saved = json.loads(path.read_text())
    assert (saved["album_layout"], saved["lens_highlight"], saved["bubbles_ripples"]) == ("card", "#123456", False)
    assert (saved["ribbon_wave"], saved["aura_card"]) == ("gentle", True)


def test_readme_documents_every_option():
    readme = (viewoptions.SPEC_PATH.parents[3] / "README.md").read_text(encoding="utf-8")
    rows = {line.split("|")[1].strip(): line for line in readme.splitlines() if line.startswith("| `")}
    views = json.loads(viewoptions.SPEC_PATH.read_text(encoding="utf-8"))["views"]
    for view in views.values():
        assert (view["label"] in rows["`lyrics_font`"]) == ("lyrics_font" in view["lyrics"])
    assert "Extra line shown" not in rows["`lyrics_extra`"]
    for key, default in PINNED.items():
        shown = str(default).lower() if isinstance(default, bool) else default
        assert f"`{key}`" in rows, key
        assert f"| `{shown}` |" in rows[f"`{key}`"], key


def test_a_broken_list_fails_loudly(tmp_path):
    bad = tmp_path / "viewoptions.json"
    for options in ({"Album Glow": {"kind": "toggle", "default": True}},
                    {"album_glow": {"kind": "choice", "values": [["a", "A"]], "default": "b"}},
                    {"album_glow": {"kind": "toggle", "default": "yes"}},
                    {"album_glow": {"kind": "slider", "default": 1}}):
        bad.write_text(json.dumps({"options": options}))
        with pytest.raises(ValueError):
            viewoptions.load(bad)
    bad.write_text(json.dumps({"views": {}}))
    with pytest.raises(ValueError):
        viewoptions.load(bad)


RETIRED = ("album_progress", "album_controls", "album_lyrics_size", "bubbles_shape", "bubbles_tail", "bubbles_column",
           "bubbles_history", "bubbles_ripples", "bubbles_typing", "cascade_size", "cascade_spacing",
           "constellation_label_size", "constellation_link_brightness", "constellation_drift", "neon_card_frame",
           "neon_wash", "ribbon_trail", "ribbon_idle") + tuple(k for k in PINNED if k.endswith("_karaoke"))


def test_retired_options_stay_on_the_wire_in_no_view():
    data = json.loads(viewoptions.SPEC_PATH.read_text(encoding="utf-8"))
    assert tuple(k for k, s in data["options"].items() if s.get("retired")) == tuple(sorted(RETIRED, key=list(PINNED).index))
    listed = {o["key"] for v in data["views"].values() for o in v["own"]}
    for key in RETIRED:
        assert key not in listed, key
        assert key in SETTINGS_KEYS and key in SETTABLE_KEYS, key  # message format v1: never removed
        assert data["options"][key]["help"].startswith("Retired"), key
