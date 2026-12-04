import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  OPTIONS, VALID, quickOptions, backgroundOption, currentValue, settingsPatch, panelPlacement,
  formatScale, mountQuickPanel,
} from "../web/shared/quickpanel.js";
import { FONT_STYLES } from "../web/shared/fonts.js";

const root = new URL("../", import.meta.url);
const config = readFileSync(new URL("afterglow/config.py", root), "utf8");
const values = (o) => o.values.map((v) => v.value);

test("choices match the backend's allowed values", () => {
  assert.deepEqual(values(backgroundOption("kinetic")), VALID.BACKGROUNDS);
  assert.deepEqual(values(OPTIONS.lyrics_font), VALID.LYRICS_FONTS);
  assert.deepEqual(values(OPTIONS.lyrics_align), VALID.LYRICS_ALIGNS);
  assert.deepEqual(values(OPTIONS.bubbles_clock_font), FONT_STYLES);
  assert.deepEqual(values(OPTIONS.bubbles_song_font), FONT_STYLES);
  assert.match(config, /"bubbles_header": \("song", "clock", "both", "none"\)/);
  assert.deepEqual(values(OPTIONS.bubbles_header), ["song", "clock", "both", "none"]);
  // every key the panel can send is one the backend accepts
  const keys = [...Object.keys(OPTIONS), ...["bubbles", "kinetic", "constellation", "ribbon", "neon", "cascade", "album", "lens"].map((v) => v + "_background")];
  for (const k of keys) assert.ok(config.includes(`"${k}"`), k);
});

test("quickOptions: the view's own group, then the shared lyric group", () => {
  const g = quickOptions("bubbles", ["background", "bubbles_header", "nope"], ["lyrics_text_scale", "accent_color", "glow_enabled"]);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].options.map((o) => o.key), ["bubbles_background", "bubbles_header"]);
  assert.equal(g[1].title, "Lyrics — all screens");
  assert.deepEqual(g[1].options.map((o) => o.key), ["lyrics_text_scale", "accent_color"]);
  assert.equal(quickOptions("album", ["background", "motion_artwork"]).length, 1);
});

test("currentValue: setting when valid, else the default", () => {
  const bg = backgroundOption("album");
  assert.equal(currentValue(bg, {}), "color");
  assert.equal(currentValue(backgroundOption("neon"), {}), "black");
  assert.equal(currentValue(bg, { album_background: "art" }), "art");
  assert.equal(currentValue(bg, { album_background: "zebra" }), "color");
  assert.equal(currentValue(OPTIONS.bubbles_place_card, {}), true);
  assert.equal(currentValue(OPTIONS.bubbles_place_card, { bubbles_place_card: false }), false);
  assert.equal(currentValue(OPTIONS.motion_artwork, { motion_artwork: "yes" }), false);
  assert.equal(currentValue(OPTIONS.lyrics_text_scale, { lyrics_text_scale: 9 }), 1.5);
  assert.equal(currentValue(OPTIONS.accent_color, { accent_color: "#FF8800" }), "#ff8800");
  assert.equal(currentValue(OPTIONS.accent_color, { accent_color: "red" }), "album");
  assert.equal(currentValue(OPTIONS.bubbles_header, { bubbles_header: "clock" }), "clock");
  assert.equal(currentValue(OPTIONS.bubbles_header, undefined), "song");
});

test("settingsPatch: only allowed values become a set_settings partial", () => {
  assert.deepEqual(settingsPatch(backgroundOption("lens"), "art"), { lens_background: "art" });
  assert.equal(settingsPatch(backgroundOption("lens"), "zebra"), null);
  assert.deepEqual(settingsPatch(OPTIONS.bubbles_place_card, false), { bubbles_place_card: false });
  assert.equal(settingsPatch(OPTIONS.bubbles_place_card, "false"), null);
  assert.deepEqual(settingsPatch(OPTIONS.lyrics_text_scale, "1.2500001"), { lyrics_text_scale: 1.25 });
  assert.deepEqual(settingsPatch(OPTIONS.lyrics_text_scale, 3), { lyrics_text_scale: 1.5 });
  assert.equal(settingsPatch(OPTIONS.lyrics_text_scale, "x"), null);
  assert.deepEqual(settingsPatch(OPTIONS.accent_color, "#22D3EE"), { accent_color: "#22d3ee" });
  assert.deepEqual(settingsPatch(OPTIONS.accent_color, "album"), { accent_color: "album" });
  assert.equal(settingsPatch(OPTIONS.accent_color, "#fff"), null);
});

test("panelPlacement: above the anchor, inside the viewport", () => {
  const vp = { width: 1080, height: 1920 };
  const p = panelPlacement({ left: 500, top: 1800, width: 40, height: 40 }, 400, vp, 10, 12);
  assert.deepEqual(p, { left: 320, bottom: 130, maxHeight: 1778 });
  assert.equal(panelPlacement({ left: 1050, top: 1800, width: 30, height: 30 }, 400, vp).left, 668);
  assert.equal(panelPlacement({ left: 0, top: 1800, width: 30, height: 30 }, 400, vp).left, 12);
  assert.equal(panelPlacement({ left: 0, top: 50, width: 30, height: 30 }, 400, vp).maxHeight, 120);
});

test("formatScale shows a percentage", () => {
  assert.equal(formatScale(1), "100%");
  assert.equal(formatScale(0.75), "75%");
});

test("mountQuickPanel without a DOM is a harmless no-op", () => {
  const p = mountQuickPanel({ on: () => () => {} }, { document: null, window: null });
  assert.equal(p.isOpen(), false);
  p.open(); p.toggle(); p.close(); p.destroy();
});

test("every view mounts the panel with its own background", () => {
  const views = readdirSync(new URL("web/views/", root));
  assert.ok(views.length >= 8);
  for (const v of views) {
    const src = readFileSync(new URL(`web/views/${v}/${v}.js`, root), "utf8");
    assert.match(src, /mountQuickPanel\(ag,/, v);
    assert.match(src, new RegExp(`quickOptions\\("${v}", \\["background"`), v);
  }
});
