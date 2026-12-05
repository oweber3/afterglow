import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OPTIONS, readOptions, themeColors, THEMES, FALLBACK_ACCENT,
  STAR_SIZE, SKY_COUNT, SKY_MAX, LINGER_MS, STAR_POINTS,
} from "../web/views/constellation/options.js";

const byParam = Object.fromEntries(OPTIONS.map((o) => [o.param, o]));

test("every option is well formed, prefixed and unique", () => {
  const keys = new Set(), params = new Set();
  for (const o of OPTIONS) {
    assert.match(o.key, /^constellation_[a-z_]+$/, o.key);
    assert.notEqual(o.key, "constellation_background", "the background key belongs to the shared backdrop");
    assert.ok(o.param && /^[a-z]+$/.test(o.param), o.param);
    assert.ok(!["still", "motion", "demo", "bg"].includes(o.param), `param ${o.param} is taken`);
    assert.ok(o.label && o.help && !o.help.endsWith("."), o.key);
    assert.ok(!keys.has(o.key) && !params.has(o.param), o.key);
    keys.add(o.key); params.add(o.param);
    if (o.kind === "choice") {
      assert.ok(o.values.length >= 2);
      assert.ok(o.values.every((v) => typeof v.value === "string" && v.label), o.key);
      assert.ok(o.values.some((v) => v.value === o.default), `${o.key} default is one of its values`);
    } else {
      assert.equal(o.kind, "toggle");
      assert.equal(typeof o.default, "boolean");
    }
  }
  assert.equal(OPTIONS.length, 9);
});

test("defaults when nothing is set", () => {
  const o = readOptions(undefined, undefined);
  for (const opt of OPTIONS) assert.equal(o[opt.param], opt.default, opt.key);
});

test("nothing set gives the view's look from before the options", () => {
  assert.deepEqual(readOptions({}, new URLSearchParams()), {
    card: "off", cardpos: "center", colors: "album", stars: "four", starsize: "medium",
    links: "solid", sky: "normal", linger: "normal", ghost: false,
  });
  assert.equal(SKY_COUNT.normal, 170, "the same 170 sky stars as before");
  assert.equal(STAR_POINTS.four, 4);
});

test("the settings field over the default, the URL over the settings", () => {
  const s = { constellation_card: "minimal", constellation_colors: "gold", constellation_ghost: true };
  assert.equal(readOptions(s, new URLSearchParams()).card, "minimal");
  assert.equal(readOptions(s, new URLSearchParams("card=plate")).card, "plate");
  assert.equal(readOptions(s, new URLSearchParams()).colors, "gold");
  assert.equal(readOptions(s, new URLSearchParams()).ghost, true);
  const p = new URLSearchParams("card=off&colors=ice&ghost=0");
  assert.deepEqual([readOptions(s, p).card, readOptions(s, p).colors, readOptions(s, p).ghost], ["off", "ice", false]);
  // a plain object works as the parameters too
  assert.equal(readOptions(s, { card: "off" }).card, "off");
});

test("invalid values fall through", () => {
  const s = { constellation_card: "huge", constellation_ghost: "yes", constellation_star_shape: "FOUR" };
  const o = readOptions(s, new URLSearchParams("card=bogus&ghost=maybe&stars="));
  assert.equal(o.card, "off");
  assert.equal(o.ghost, false);
  assert.equal(o.stars, "four");
  // a valid setting survives an invalid URL value
  assert.equal(readOptions({ constellation_sky: "dense" }, new URLSearchParams("sky=lots")).sky, "dense");
});

test("toggles from the URL: 1/0, on/off, true/false", () => {
  for (const v of ["1", "on", "true", "ON", "True"]) assert.equal(readOptions({}, new URLSearchParams("ghost=" + v)).ghost, true, v);
  for (const v of ["0", "off", "false"]) assert.equal(readOptions({ constellation_ghost: true }, new URLSearchParams("ghost=" + v)).ghost, false, v);
});

test("every choice value has a meaning", () => {
  const tables = { starsize: STAR_SIZE, sky: SKY_COUNT, linger: LINGER_MS, stars: STAR_POINTS, colors: THEMES };
  for (const [param, table] of Object.entries(tables)) {
    assert.deepEqual(byParam[param].values.map((v) => v.value).sort(), Object.keys(table).sort(), param);
  }
  assert.ok(Object.values(SKY_COUNT).every((n) => n <= SKY_MAX));
  assert.ok(LINGER_MS.short < LINGER_MS.normal && LINGER_MS.normal < LINGER_MS.long);
  assert.equal(LINGER_MS.normal, 2100, "the default keeps the view's old timing");
  assert.equal(STAR_SIZE.medium, 1);
});

test("theme colours: album follows the song, others are fixed, mono keeps a visible core", () => {
  assert.equal(themeColors("album", "#FF9F1C").accent, "#ff9f1c");
  assert.equal(themeColors("album", undefined).accent, FALLBACK_ACCENT);
  assert.equal(themeColors("album", "nope").accent, FALLBACK_ACCENT);
  assert.equal(themeColors("ice", "#ff9f1c").accent, THEMES.ice.accent);
  assert.equal(themeColors("bogus", "#123456").accent, "#123456", "unknown theme: album");
  const m = themeColors("mono", "#ff9f1c");
  assert.notEqual(m.core, m.accent);
  for (const t of Object.keys(THEMES)) {
    const c = themeColors(t, "#ff9f1c");
    for (const k of ["accent", "link", "label", "halo", "core"]) assert.match(c[k], /^#[0-9a-f]{6}$/, `${t}.${k}`);
  }
});

test("the view reads the options at start and on every settings message", () => {
  const js = readFileSync(new URL("../web/views/constellation/constellation.js", import.meta.url), "utf8");
  assert.ok(js.includes("readOptions(ag.settings, params)"));
  assert.ok(/ag\.on\("settings", applyLook\)/.test(js));
  assert.ok(js.includes("frameGate()") && js.includes("quietCap("), "keeps the frame cap");
});

test("word size, link brightness and sky motion are retired: read nowhere", () => {
  const js = readFileSync(new URL("../web/views/constellation/constellation.js", import.meta.url), "utf8");
  for (const word of ["labelsize", "linkglow", "opt.drift", "LABEL_SIZE", "LINK_ALPHA"]) assert.ok(!js.includes(word), word);
  const retired = { constellation_label_size: "large", constellation_link_brightness: "faint", constellation_drift: false };
  assert.deepEqual(readOptions(retired, new URLSearchParams("labelsize=small&drift=0")), readOptions({}, new URLSearchParams()));
});
