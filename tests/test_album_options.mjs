import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OPTIONS, readOptions, parseValue, lookOf, themePalette, THEMES, GLOW, cornerRadiusPx, CORNER_VMIN,
} from "../web/views/album/options.js";
import { albumLine, setAlbumText, isCardLayout } from "../web/views/album/card.js";

const byParam = Object.fromEntries(OPTIONS.map((o) => [o.param, o]));

test("every option is well formed, with album_ keys and unique params", () => {
  const keys = new Set(), params = new Set();
  for (const o of OPTIONS) {
    assert.match(o.key, /^album_[a-z_]+$/, o.key);
    assert.equal(o.key, o.key.toLowerCase());
    assert.notEqual(o.key, "album_background", "album_background is the shared background setting");
    assert.ok(!keys.has(o.key) && !params.has(o.param), `duplicate ${o.key} / ${o.param}`);
    keys.add(o.key); params.add(o.param);
    assert.ok(o.label && o.label.length <= 22, `short label: ${o.key}`);
    assert.ok(o.help && !o.help.endsWith("."), `one-line help without a full stop: ${o.key}`);
    assert.ok(o.kind === "choice" || o.kind === "toggle", o.key);
    if (o.kind === "choice") {
      assert.ok(o.values.length >= 2);
      assert.ok(o.values.every((v) => typeof v.value === "string" && v.label), o.key);
      assert.ok(o.values.some((v) => v.value === o.default), `default is a value: ${o.key}`);
    } else assert.equal(typeof o.default, "boolean", o.key);
  }
  // URL parameters the view already uses for other things
  for (const taken of ["lyrics", "monitor", "slowmo", "still", "motion", "fps", "demo", "bg", "ws", "pause", "clear"]) {
    assert.ok(!params.has(taken), `param ${taken} is taken`);
  }
});

test("no settings and no URL: today's look", () => {
  const o = readOptions({}, new URLSearchParams(""));
  assert.deepEqual(o, readOptions(undefined, undefined));
  assert.deepEqual(o, {
    layout: "cover", cover: "medium", corners: "soft", glow: "normal", colors: "album", align: "center",
    album: false, progress: true, controls: true, lyricsize: "medium", lyricdim: "normal", card: "glass", idle: true,
  });
  const look = lookOf(o);
  // the values album.css had before the options: glow 1.9 x the cover at .75, 3vmin corners
  assert.deepEqual(look.vars, { "--glow-on": "0.75", "--glow-size": "1.9" });
  assert.equal(CORNER_VMIN.soft, 3);
  assert.equal(cornerRadiusPx("soft", 400, 1000), 0.03 * 1000);
  assert.equal(themePalette(o.colors), null, "follows the album");
  assert.equal(isCardLayout(o), false);
  assert.equal(look.data.progress, "on");
  assert.equal(look.data.idletext, "on");
});

test("the URL wins over settings, settings over the default; invalid values fall through", () => {
  const s = { album_glow: "strong", album_layout: "card", album_controls: false, album_colors: "nope" };
  assert.equal(readOptions(s, null).glow, "strong");
  assert.equal(readOptions(s, null).layout, "card");
  assert.equal(readOptions(s, null).controls, false);
  assert.equal(readOptions(s, null).colors, "album", "an unknown theme is ignored");
  const q = new URLSearchParams("glow=off&layout=bogus&controls=on");
  const o = readOptions(s, q);
  assert.equal(o.glow, "off", "URL wins");
  assert.equal(o.layout, "card", "a bad URL value falls back to the setting");
  assert.equal(o.controls, true);
  // plain objects work as params too
  assert.equal(readOptions({}, { corners: "circle" }).corners, "circle");
});

test("toggles: booleans from settings, 1/0 on/off true/false from the URL", () => {
  const t = byParam.progress;
  for (const v of ["1", "on", "true", "ON", " yes "]) assert.equal(parseValue(t, v, true), true, v);
  for (const v of ["0", "off", "false", "No"]) assert.equal(parseValue(t, v, true), false, v);
  assert.equal(parseValue(t, "maybe", true), undefined);
  assert.equal(parseValue(t, "1"), undefined, "settings must hold a real boolean");
  assert.equal(parseValue(t, 0), undefined);
  assert.equal(readOptions({ album_progress: "off" }, null).progress, true);
  assert.equal(readOptions({ album_progress: false }, null).progress, false);
  assert.equal(readOptions({ album_show_album: true }, new URLSearchParams("album=0")).album, false);
});

test("themes: three hex colours each, a copy every time", () => {
  for (const name of Object.keys(THEMES)) {
    const p = themePalette(name);
    assert.equal(p.length, 3);
    for (const c of p) assert.match(c, /^#[0-9a-f]{6}$/i);
    p[0] = "#000000";
    assert.notEqual(themePalette(name)[0], "#000000");
    assert.ok(byParam.colors.values.some((v) => v.value === name), `${name} is a choice`);
  }
  assert.equal(themePalette("album"), null);
  assert.equal(themePalette("constructor"), null);
});

test("glow levels grow from off to strong; corners", () => {
  assert.equal(GLOW.off.on, 0);
  assert.ok(GLOW.soft.on < GLOW.normal.on && GLOW.normal.on < GLOW.strong.on && GLOW.strong.on <= 1);
  assert.ok(GLOW.soft.size < GLOW.normal.size && GLOW.normal.size < GLOW.strong.size);
  for (const g of byParam.glow.values) assert.ok(GLOW[g.value], g.value);
  assert.equal(cornerRadiusPx("circle", 300, 720), 150);
  assert.ok(cornerRadiusPx("square", 300, 720) < cornerRadiusPx("soft", 300, 720));
  assert.ok(cornerRadiusPx("soft", 300, 720) < cornerRadiusPx("round", 300, 720));
  assert.equal(cornerRadiusPx("round", 40, 2000), 20, "never more than half the side");
  assert.equal(cornerRadiusPx("bogus", 300, 1000), 30, "unknown: soft");
});

test("lookOf maps every option to a data attribute or variable", () => {
  const o = readOptions({}, new URLSearchParams("layout=card&cover=large&corners=circle&glow=off&align=left&lyricsize=small&lyricdim=bright&card=tint&progress=0&idle=0"));
  assert.deepEqual(lookOf(o).data, {
    layout: "card", cover: "large", corners: "circle", glow: "off", align: "left",
    lyrsize: "small", lyrdim: "bright", card: "tint", progress: "off", idletext: "off",
  });
  assert.equal(lookOf(o).vars["--glow-on"], "0");
  for (const v of Object.values(lookOf(o).data)) assert.equal(typeof v, "string");
});

test("album line: the album's name, not a single's repeat of the title", () => {
  assert.equal(albumLine({ title: "Neon Weather", album: "Low Orbit" }), "Low Orbit");
  assert.equal(albumLine({ title: "Neon Weather", album: "  Low Orbit  " }), "Low Orbit");
  assert.equal(albumLine({ title: "Neon Weather", album: "Neon Weather - Single" }), "");
  assert.equal(albumLine({ title: "Neon Weather", album: "neon  weather" }), "");
  assert.equal(albumLine({ title: "Paper Moons", album: "Low Orbit - EP" }), "Low Orbit");
  assert.equal(albumLine({ title: "Paper Moons", album: "Low Orbit (Single)" }), "Low Orbit");
  assert.equal(albumLine({ title: "Paper Moons", album: "Singles Night" }), "Singles Night");
  assert.equal(albumLine({ title: "Paper Moons", album: "" }), "");
  assert.equal(albumLine({ title: "Paper Moons" }), "");
  assert.equal(albumLine({ title: "Paper Moons", album: 7 }), "");
  assert.equal(albumLine(null), "");
});

test("setAlbumText hides the line when off or empty", () => {
  const el = { textContent: "", hidden: true };
  setAlbumText(el, { title: "A", album: "Low Orbit" }, true);
  assert.deepEqual(el, { textContent: "Low Orbit", hidden: false });
  setAlbumText(el, { title: "A", album: "Low Orbit" }, false);
  assert.deepEqual(el, { textContent: "", hidden: true });
  setAlbumText(el, { title: "A", album: "A - Single" }, true);
  assert.deepEqual(el, { textContent: "", hidden: true });
});
