import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  OPTIONS, VALID, quickOptions, backgroundOption, currentValue, settingsPatch, panelPlacement,
  formatScale, mountQuickPanel, viewQuickOptions, VIEW_OPTIONS, specOption,
} from "../web/shared/quickpanel.js";
import { FONT_STYLES } from "../web/shared/fonts.js";
import { AfterglowClient } from "../web/shared/client.js";

const root = new URL("../", import.meta.url);
const config = readFileSync(new URL("afterglow/config.py", root), "utf8");
const values = (o) => o.values.map((v) => v.value);

test("choices match the backend's allowed values", () => {
  assert.deepEqual(values(backgroundOption("kinetic")).sort(), [...VALID.BACKGROUNDS].sort());
  assert.deepEqual(values(backgroundOption("album")).sort(), ["art", "black", "color"]);
  const label = (o, v) => o.values.find((x) => x.value === v).label;
  assert.equal(label(backgroundOption("lens"), "cover"), "Album art");
  assert.equal(label(backgroundOption("lens"), "art"), "Blurred album art");
  assert.equal(backgroundOption("lens").display, "select", "four choices: a menu");
  assert.equal(backgroundOption("album").display, "select", "long labels: a menu, so the row's label is not cut");
  assert.deepEqual(values(OPTIONS.lyrics_font), VALID.LYRICS_FONTS);
  assert.deepEqual(values(OPTIONS.lyrics_align), VALID.LYRICS_ALIGNS);
  assert.deepEqual(values(OPTIONS.bubbles_clock_font), FONT_STYLES);
  assert.deepEqual(values(OPTIONS.bubbles_song_font), FONT_STYLES);
  assert.match(config, /"bubbles_header": \("song", "clock", "both", "none"\)/);
  assert.deepEqual(values(OPTIONS.bubbles_header), ["song", "clock", "both", "none"]);
  // every key the panel can send is one the backend accepts
  const keys = [...Object.keys(OPTIONS), ...["bubbles", "kinetic", "constellation", "ribbon", "neon", "cascade", "album", "lens", "glass"].map((v) => v + "_background")];
  for (const k of keys) assert.ok(config.includes(`"${k}"`), k);
});

test("quickOptions: the view's own group, then the shared lyric group", () => {
  const g = quickOptions("bubbles", ["background", "bubbles_header", "nope"], ["lyrics_text_scale", "accent_color", "glow_enabled"]);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].options.map((o) => o.key), ["bubbles_background", "bubbles_header"]);
  assert.equal(g[0].title, "");
  assert.equal(g[1].title, "Lyrics on all screens");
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
  const viewport = { width: 1080, height: 1920 };
  const panel = { width: 400, height: 300 };
  const a = (left, top, w = 40) => ({ left, top, right: left + w, bottom: top + 40 });
  assert.deepEqual(panelPlacement({ anchor: a(500, 1800), panel, viewport, gap: 10 }), { left: 320, bottom: 130, maxHeight: 1778 });
  assert.equal(panelPlacement({ anchor: a(1050, 1800, 30), panel, viewport }).left, 668);
  assert.equal(panelPlacement({ anchor: a(0, 1800, 30), panel, viewport }).left, 12);
  // too tall for the space above: stays above the anchor and scrolls inside
  assert.equal(panelPlacement({ anchor: a(0, 50, 30), panel, viewport }).maxHeight, 26);
  assert.equal(panelPlacement({ anchor: a(0, 10, 30), panel, viewport }).maxHeight, 0);
});

test("panelPlacement: keeps clear of the avoided rects", () => {
  const viewport = { width: 2560, height: 1440 };
  const panel = { width: 500, height: 260 };
  const anchor = { left: 1120, top: 1320, right: 1340, bottom: 1395 };
  const row = { left: 1010, top: 1320, right: 1545, bottom: 1395 };
  const controls = { left: 960, top: 1040, right: 1600, bottom: 1135 };
  // above the anchor would cover the controls: beside the row instead, bottoms aligned
  const p = panelPlacement({ anchor, panel, viewport, row, avoid: [controls], gap: 12 });
  assert.deepEqual(p, { left: 1612, bottom: 45, maxHeight: 1383 });
  // no room beside: above the controls
  const narrow = { width: 1600, height: 1440 };
  const q = panelPlacement({ anchor, panel, viewport: narrow, row: { ...row, left: 300, right: 1500 }, avoid: [controls], gap: 12 });
  assert.equal(q.bottom, 1440 - 1028);
  // beside would run off the bottom of the screen: not used
  const low = { left: 1010, top: 1400, right: 1545, bottom: 1500 };
  const r = panelPlacement({ anchor, panel, viewport, row: low, avoid: [controls], gap: 12 });
  assert.notEqual(r.left, 1612);
  // nothing in the way: plain above the anchor
  assert.equal(panelPlacement({ anchor, panel, viewport, row, avoid: [{ left: 0, top: 0, right: 10, bottom: 10 }], gap: 12 }).bottom, 132);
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

test("the first quick panel section appears only when there is a song", () => {
  class Element {
    children = [];
    dataset = {};
    style = { setProperty() {} };
    classList = { toggle() {} };
    append(...nodes) { this.children.push(...nodes); }
    setAttribute() {}
    addEventListener() {}
    focus() {}
  }
  const doc = { body: new Element(), getElementById: () => ({}), createElement: () => new Element() };
  const win = { addEventListener() {}, requestAnimationFrame() {}, setTimeout() {} };
  const ag = new AfterglowClient({ autoConnect: false });
  ag.connected = true;
  const panel = mountQuickPanel(ag, { document: doc, window: win });
  panel.open();
  const section = panel.panel.children[1];
  assert.equal(section.children[0].textContent, "This song");
  assert.equal(section.hidden, true);
  ag._handle({ type: "track", track: { song_key: "paper band\nfolded sky" } });
  assert.equal(section.hidden, false);
  ag._handle({ type: "track", track: null });
  assert.equal(section.hidden, true);
});

test("every view mounts the panel with its own background", () => {
  // floating/ is the floating lyrics window's page, not a per-monitor view: no quick panel.
  const views = readdirSync(new URL("web/views/", root)).filter((v) => v !== "floating");
  assert.ok(views.length >= 8);
  for (const v of views) {
    const src = readFileSync(new URL(`web/views/${v}/${v}.js`, root), "utf8");
    assert.match(src, /mountQuickPanel\(ag,/, v);
    assert.match(src, new RegExp(`viewQuickOptions\\("${v}"\\)`), v);
    // Aura's colour fields are its background: it has no background option
    if (v === "aura") continue;
    assert.equal(viewQuickOptions(v)[0].options[0].key, `${v}_background`, `${v}: its background first`);
  }
});

test("the shared list (data/viewoptions.json): every view, known keys only", () => {
  assert.deepEqual(Object.keys(VIEW_OPTIONS.views).sort(), readdirSync(new URL("web/views/", root)).filter((v) => v !== "floating").sort());
  const keys = (v) => viewQuickOptions(v).flatMap((g) => g.options.map((o) => o.key));
  for (const [v, d] of Object.entries(VIEW_OPTIONS.views)) {
    assert.equal(keys(v).length, d.own.length + d.lyrics.length, `${v}: no unknown key`);
    for (const o of d.own) assert.ok(!o.help || !/\.$/.test(o.help), `${v} ${o.key}: help without a full stop`);
  }
  for (const [k, s] of Object.entries(VIEW_OPTIONS.options)) assert.ok(s.help && !/\.$/.test(s.help), `${k}: one line of help, no full stop`);
  const listed = Object.values(VIEW_OPTIONS.views).flatMap((d) => d.own.map((o) => o.key)).filter((k) => k in VIEW_OPTIONS.options);
  assert.deepEqual(listed.sort(), Object.keys(VIEW_OPTIONS.options).sort(), "every look option sits in exactly one view");
  assert.deepEqual(keys("bubbles").slice(0, 6), ["bubbles_background", "bubbles_header", "bubbles_clock_font", "bubbles_song_font", "bubbles_place_card",
    "bubbles_map_moments"]);
  assert.deepEqual(keys("bubbles").slice(-4), ["lyrics_text_scale", "lyrics_font", "lyrics_align", "accent_color"]);
  assert.equal(viewQuickOptions("bubbles")[0].options.find((o) => o.key === "bubbles_map_moments").needs, "bubbles_place_card");
  assert.deepEqual(keys("album").slice(0, 3), ["album_background", "motion_artwork", "album_layout"]);
  assert.deepEqual(keys("kinetic").slice(-3), ["lyrics_text_scale", "lyrics_font", "accent_color"]);
  assert.deepEqual(keys("neon").slice(-4), ["lyrics_text_scale", "lyrics_font", "lyrics_align", "accent_color"]);
  assert.deepEqual(viewQuickOptions("nope"), []);
  assert.deepEqual(viewQuickOptions("constructor"), []);
});

test("each view's look options: untitled first, then one titled group each, then the lyric options", () => {
  const titles = (v) => viewQuickOptions(v).map((g) => g.title);
  assert.deepEqual(titles("album"), ["", "Layout", "Colour", "Song details", "Lyrics"]);
  assert.deepEqual(titles("lens"), ["", "Song card", "Wheel", "Lyrics on all screens"]);
  assert.deepEqual(titles("glass"), ["", "Song card", "Lyric card", "Lyrics on all screens"]);
  assert.deepEqual(titles("aura"), ["Song card", "Colours", "Lyrics on all screens"]);
  assert.deepEqual(titles("kinetic"), ["", "Song card", "Words", "Look", "Lyrics on all screens"]);
  for (const v of Object.keys(VIEW_OPTIONS.views)) {
    const t = titles(v).filter(Boolean);
    assert.equal(new Set(t).size, t.length, `${v}: each group once`);
  }
});

test("specOption: switches, segments, a menu when the labels would not fit, colours as swatches", () => {
  assert.equal(specOption("nope"), null);
  assert.equal(specOption("toString"), null);
  assert.deepEqual(specOption("neon_wash"), { key: "neon_wash", label: "Light on the wall", kind: "toggle", default: true });
  const glow = specOption("kinetic_glow");
  assert.equal(glow.kind, "choice");
  assert.equal(glow.display, undefined, "three short values: a segmented control");
  assert.equal(specOption("ribbon_trail").display, "select", "four values");
  assert.equal(specOption("album_layout").display, "select", "long labels");
  const hl = specOption("lens_highlight");
  assert.equal(hl.kind, "color");
  assert.deepEqual(hl.named, ["accent", "white"]);
  assert.deepEqual(values(hl).slice(0, 2), ["accent", "white"]);
  assert.ok(!values(hl).includes("#ffffff"), "white once");
  assert.equal(values(hl).length, 9);
  assert.equal(currentValue(hl, {}), "accent");
  assert.equal(currentValue(hl, { lens_highlight: "white" }), "white");
  assert.equal(currentValue(hl, { lens_highlight: "#FF9F1C" }), "#ff9f1c");
  assert.equal(currentValue(hl, { lens_highlight: "pink" }), "accent");
  assert.deepEqual(settingsPatch(hl, "white"), { lens_highlight: "white" });
  assert.deepEqual(settingsPatch(hl, "#22D3EE"), { lens_highlight: "#22d3ee" });
  assert.equal(settingsPatch(hl, "album"), null);
  assert.equal(settingsPatch(hl, "#fff"), null);
  for (const k of Object.keys(VIEW_OPTIONS.options)) {
    const o = specOption(k);
    assert.equal(currentValue(o, {}), VIEW_OPTIONS.options[k].default, k);
    if (o.kind === "toggle") assert.deepEqual(settingsPatch(o, !o.default), { [k]: !o.default }, k);
    else for (const v of o.values) assert.deepEqual(settingsPatch(o, v.value), { [k]: v.value.toLowerCase() }, k);
  }
});
