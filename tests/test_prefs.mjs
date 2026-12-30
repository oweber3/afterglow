import { test } from "node:test";
import assert from "node:assert/strict";
import { textScale, fixedAccent, placeCardOn, accentFor, paletteFromAccent, lyricsFont, lyricsAlign, fullLine, LYRICS_FONTS, LYRICS_ALIGNS } from "../web/shared/prefs.js";
import { FONT_STYLES } from "../web/shared/fonts.js";

test("textScale: default, clamp, invalid", () => {
  assert.equal(textScale(undefined), 1);
  assert.equal(textScale({}), 1);
  assert.equal(textScale({ lyrics_text_scale: 1.25 }), 1.25);
  assert.equal(textScale({ lyrics_text_scale: 0.1 }), 0.75);
  assert.equal(textScale({ lyrics_text_scale: 9 }), 1.5);
  for (const bad of ["1.2", null, NaN, Infinity, {}, true]) assert.equal(textScale({ lyrics_text_scale: bad }), 1);
});

test("textScale per view: the view's own size, else lyrics_text_scale, else 1", () => {
  const s = { lyrics_text_scale: 1.2, lyrics_text_scale_views: { bubbles: 1.15, neon: 9, kinetic: "big", glass: 0.1 } };
  assert.equal(textScale(s, "bubbles"), 1.15);
  assert.equal(textScale(s, "neon"), 1.5, "clamped");
  assert.equal(textScale(s, "glass"), 0.75, "clamped");
  assert.equal(textScale(s, "kinetic"), 1.2, "an invalid entry falls back to the global size");
  assert.equal(textScale(s, "ribbon"), 1.2, "no entry: the global size");
  assert.equal(textScale(s), 1.2, "no view: the global size");
  assert.equal(textScale({ lyrics_text_scale_views: { bubbles: 0.9 } }, "bubbles"), 0.9);
  assert.equal(textScale({ lyrics_text_scale_views: { bubbles: 0.9 } }, "ribbon"), 1);
  for (const bad of [null, "x", [1.2], 7]) assert.equal(textScale({ lyrics_text_scale: 1.1, lyrics_text_scale_views: bad }, "bubbles"), 1.1);
  assert.equal(textScale({ lyrics_text_scale_views: { toString: 1.3 } }, "toString"), 1.3, "own keys only, no prototype");
  assert.equal(textScale({ lyrics_text_scale_views: {} }, "constructor"), 1);
});

test("placeCardOn: only false turns it off", () => {
  assert.equal(placeCardOn(undefined), true);
  assert.equal(placeCardOn({}), true);
  assert.equal(placeCardOn({ bubbles_place_card: true }), true);
  assert.equal(placeCardOn({ bubbles_place_card: false }), false);
  assert.equal(placeCardOn({ bubbles_place_card: 0 }), true);
  assert.equal(placeCardOn({ bubbles_place_card: "no" }), true);
});

test("fixedAccent: album and invalid values mean none", () => {
  assert.equal(fixedAccent({ accent_color: "album" }), null);
  assert.equal(fixedAccent({}), null);
  assert.equal(fixedAccent(undefined), null);
  for (const bad of ["red", "#fff", "#12345g", "ff8800", 5, null]) assert.equal(fixedAccent({ accent_color: bad }), null);
  assert.equal(fixedAccent({ accent_color: "#FF8800" }), "#ff8800");
});

test("accentFor: album passes the track's own values through", () => {
  const track = { color: "#8a4fff", palette: ["#8a4fff", "#4b2a99", "#d9b8ff"] };
  assert.deepEqual(accentFor(track, { accent_color: "album" }), { color: track.color, palette: track.palette });
  assert.deepEqual(accentFor(track, undefined), { color: track.color, palette: track.palette });
  assert.deepEqual(accentFor(null, {}), { color: undefined, palette: undefined });
});

test("accentFor: a fixed colour replaces both colour and palette", () => {
  const track = { color: "#8a4fff", palette: ["#8a4fff", "#4b2a99", "#d9b8ff"] };
  const a = accentFor(track, { accent_color: "#ff8800" });
  assert.equal(a.color, "#ff8800");
  assert.equal(a.palette.length, 3);
  assert.equal(a.palette[0], a.color);
  assert.deepEqual(accentFor(null, { accent_color: "#ff8800" }), a, "no track needed");
  for (const c of a.palette) assert.match(c, /^#[0-9a-f]{6}$/);
});

test("palette: three colours, all bright enough for black, deterministic", () => {
  for (const hex of ["#ff8800", "#00ff88", "#3366ff", "#ffffff", "#808080", "#ff0000", "#112233", "#000000"]) {
    const p = paletteFromAccent(hex);
    assert.equal(p.length, 3);
    assert.deepEqual(paletteFromAccent(hex), p);
    for (const c of p) {
      assert.match(c, /^#[0-9a-f]{6}$/);
      const n = parseInt(c.slice(1), 16);
      assert.ok(Math.max(n >> 16, (n >> 8) & 255, n & 255) / 255 >= 0.55 - 0.01, `${hex} -> ${c} too dark`);
    }
  }
  assert.equal(paletteFromAccent("#ff8800")[0], "#ff8800", "a bright colour is kept as it is");
  const [a, b, c] = paletteFromAccent("#ff8800");
  assert.ok(a !== b && b !== c && a !== c);
  assert.equal(paletteFromAccent("nope"), null);
});

test("backgroundMode: values, per-view defaults, invalid", async () => {
  const { backgroundMode, backgroundDefault, backgroundsFor, BACKGROUNDS, ALBUM_BACKGROUNDS } = await import("../web/shared/prefs.js");
  assert.deepEqual(BACKGROUNDS, ["black", "art", "color", "pools", "cover"]);
  assert.deepEqual(ALBUM_BACKGROUNDS, ["black", "art", "color", "pools"]);
  assert.deepEqual(backgroundsFor("album"), ALBUM_BACKGROUNDS);
  assert.deepEqual(backgroundsFor("glass"), BACKGROUNDS, "any other view, a new one too, has cover");
  assert.equal(backgroundMode({ album_background: "cover" }, "album"), "color", "Album has no cover");
  assert.equal(backgroundMode({ glass_background: "cover" }, "glass"), "cover");
  for (const view of ["kinetic", "constellation", "ribbon", "neon", "cascade", "lens", "glass", "liquid", "bubbles"]) {
    assert.equal(backgroundDefault(view), "black");
    assert.equal(backgroundMode(undefined, view), "black");
    assert.equal(backgroundMode({}, view), "black");
    for (const v of BACKGROUNDS) assert.equal(backgroundMode({ [view + "_background"]: v }, view), v);
    for (const bad of ["Art", "colour", "", null, 1, true]) assert.equal(backgroundMode({ [view + "_background"]: bad }, view), "black");
  }
  assert.equal(backgroundMode(undefined, "album"), "color");      // older backend: the new default
  assert.equal(backgroundMode({ album_background: "x" }, "album"), "color");
  assert.equal(backgroundMode({ album_background: "black" }, "album"), "black");
  assert.equal(backgroundMode({ neon_background: "art" }, "album"), "color"); // another view's key
});

test("lyricsFont: view by default, a font style, anything else view", () => {
  assert.deepEqual(LYRICS_FONTS, ["view", ...FONT_STYLES]);
  assert.equal(lyricsFont(undefined), "view");
  assert.equal(lyricsFont({}), "view");
  for (const f of LYRICS_FONTS) assert.equal(lyricsFont({ lyrics_font: f }), f);
  for (const bad of ["Serif", "comic", "", null, 3, true, ["serif"]]) assert.equal(lyricsFont({ lyrics_font: bad }), "view");
});

test("lyricsAlign: view by default, left or center, anything else view", () => {
  assert.deepEqual(LYRICS_ALIGNS, ["view", "left", "center"]);
  assert.equal(lyricsAlign(undefined), "view");
  assert.equal(lyricsAlign({}), "view");
  for (const a of LYRICS_ALIGNS) assert.equal(lyricsAlign({ lyrics_align: a }), a);
  for (const bad of ["right", "centre", "Left", "", null, 0, false]) assert.equal(lyricsAlign({ lyrics_align: bad }), "view");
});

test("mapMomentsOn: on unless exactly false, and only with the place card", async () => {
  const { mapMomentsOn } = await import("../web/shared/prefs.js");
  assert.equal(mapMomentsOn(undefined), true);
  assert.equal(mapMomentsOn({}), true, "an older backend without the key");
  assert.equal(mapMomentsOn({ bubbles_map_moments: true }), true);
  assert.equal(mapMomentsOn({ bubbles_map_moments: false }), false);
  assert.equal(mapMomentsOn({ bubbles_map_moments: "no" }), true);
  assert.equal(mapMomentsOn({ bubbles_map_moments: true, bubbles_place_card: false }), false);
});

test("controlBarPrefs: the bar's options with their defaults", async () => {
  const { controlBarPrefs, CONTROLBAR_HIDES, CONTROLBAR_POSITIONS, CONTROLBAR_SIZES, CONTROLBAR_HIDE_MS } = await import("../web/shared/prefs.js");
  const def = { hide: "normal", position: "bottom", size: "normal" };
  assert.deepEqual(controlBarPrefs(undefined), def);
  assert.deepEqual(controlBarPrefs({}), def);
  assert.deepEqual(controlBarPrefs({ controlbar_hide: "slow", controlbar_position: "top", controlbar_size: "compact" }), { hide: "slow", position: "top", size: "compact" });
  assert.deepEqual(controlBarPrefs({ controlbar_hide: "Never", controlbar_position: 1, controlbar_size: null }), def);
  assert.deepEqual(CONTROLBAR_HIDES, ["fast", "normal", "slow", "never"]);
  assert.deepEqual(CONTROLBAR_POSITIONS, ["bottom", "top"]);
  assert.deepEqual(CONTROLBAR_SIZES, ["normal", "compact"]);
  assert.deepEqual(CONTROLBAR_HIDE_MS, { fast: 1500, slow: 6000 });
});

test("lyrics_full_line: on only when it is really true", () => {
  assert.equal(fullLine({ lyrics_full_line: true }), true);
  for (const bad of [false, "true", 1, null, undefined]) assert.equal(fullLine({ lyrics_full_line: bad }), false);
  assert.equal(fullLine(null), false);
});
