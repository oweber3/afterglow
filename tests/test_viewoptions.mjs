// Run: node --test tests/test_viewoptions.mjs
// The one list of each view's own look options (web/shared/data/viewoptions.json "options")
// agrees with what every view reads (web/views/<view>/options.js) and with the settings
// window's copy (electron/settings/renderer/viewoptions.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VIEW_OPTION_SPECS } from "../electron/settings/renderer/viewoptions.mjs";

const LIST = JSON.parse(readFileSync(new URL("../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
const view = (v) => import(`../web/views/${v}/options.js`);
// a view's options; `retired` ones stay on the wire but no view reads them
const keysOf = (prefix) => Object.keys(LIST.options).filter((k) => k.startsWith(prefix + "_") && k !== prefix + "_karaoke" && !LIST.options[k].retired);
const valuesOf = (key) => LIST.options[key].values.map(([value]) => value).sort();

test("the settings window's copy is the same list", () => {
  assert.deepEqual(VIEW_OPTION_SPECS, LIST.options,
    "electron/settings/renderer/viewoptions.mjs is out of date: run node electron/settings/renderer/viewoptions.mjs --write");
});

test("views that declare OPTIONS: same keys, kinds, values and defaults", async () => {
  for (const v of ["album", "bubbles", "cascade", "constellation", "kinetic", "neon", "ribbon"]) {
    const { OPTIONS } = await view(v);
    assert.deepEqual(OPTIONS.map((o) => o.key).sort(), keysOf(v).sort(), v);
    for (const o of OPTIONS) {
      const s = LIST.options[o.key];
      assert.equal(s.kind, o.kind, o.key);
      assert.equal(s.default, o.default, o.key);
      if (o.kind === "choice") assert.deepEqual(valuesOf(o.key), o.values.map((x) => x.value).sort(), o.key);
    }
  }
});

test("Lens: same keys, values and defaults", async () => {
  const { SETTING_KEYS, DEFAULTS, HIGHLIGHTS, readOptions } = await view("lens");
  assert.deepEqual(Object.values(SETTING_KEYS).sort(), keysOf("lens").sort());
  assert.deepEqual(keysOf("lens").sort(), ["lens_accent_words", "lens_highlight", "lens_song_card", "lens_text"]);
  assert.deepEqual(valuesOf("lens_text"), ["glow", "plain"]);
  assert.deepEqual(valuesOf("lens_highlight"), [...HIGHLIGHTS].sort());
  assert.equal(LIST.options.lens_highlight.kind, "color");
  for (const [name, key] of Object.entries(SETTING_KEYS)) assert.equal(LIST.options[key].default, DEFAULTS[name], key);
  assert.equal(readOptions({ lens_highlight: "#a0b0c0" }).highlight, "#a0b0c0", "a fixed colour reaches the view");
});

test("Glass: same keys, values and defaults", async () => {
  const { SETTING_KEYS, DEFAULTS, ROTATION, SPEED, TILT, SURFACES, HIGHLIGHTS, readOptions } = await view("glass");
  assert.deepEqual(Object.values(SETTING_KEYS).sort(), keysOf("glass").sort());
  assert.deepEqual(valuesOf("glass_rotation"), Object.keys(ROTATION).sort());
  assert.deepEqual(valuesOf("glass_speed"), Object.keys(SPEED).sort());
  assert.deepEqual(valuesOf("glass_tilt"), Object.keys(TILT).sort());
  assert.deepEqual(valuesOf("glass_surface"), [...SURFACES].sort());
  assert.deepEqual(valuesOf("glass_highlight"), [...HIGHLIGHTS].sort());
  assert.equal(LIST.options.glass_highlight.kind, "color");
  for (const [name, key] of Object.entries(SETTING_KEYS)) assert.equal(LIST.options[key].default, DEFAULTS[name], key);
  assert.equal(readOptions({ glass_highlight: "#a0b0c0" }).highlight, "#a0b0c0", "a fixed colour reaches the view");
});

test("Liquid: same keys, values and defaults", async () => {
  const { SETTING_KEYS, DEFAULTS, HIGHLIGHTS, readOptions } = await view("liquid");
  // The background is the shared background option every view has (web/shared/backdrop.js), so the
  // view's own list is every liquid_ option but that one (the Lens and Glass cases below have none).
  assert.deepEqual(keysOf("liquid").sort(), ["liquid_background", "liquid_highlight", "liquid_melt"]);
  assert.deepEqual(Object.values(SETTING_KEYS).sort(),
    keysOf("liquid").filter((k) => k !== "liquid_background").sort());
  assert.deepEqual(keysOf("liquid").filter((k) => k !== "liquid_background"), Object.values(SETTING_KEYS), "in the list's order");
  assert.deepEqual(valuesOf("liquid_highlight"), [...HIGHLIGHTS].sort());
  assert.equal(LIST.options.liquid_highlight.kind, "color");
  assert.equal(LIST.options.liquid_melt.kind, "toggle");
  for (const [name, key] of Object.entries(SETTING_KEYS)) assert.equal(LIST.options[key].default, DEFAULTS[name], key);
  assert.deepEqual(readOptions(undefined, ""), { ...DEFAULTS }, "no settings at all");
  assert.equal(readOptions({ liquid_highlight: "#a0b0c0" }).highlight, "#a0b0c0", "a fixed colour reaches the view");
  assert.equal(readOptions({ liquid_melt: false }, "?melt=on").melt, true, "the URL still wins");
});

test("Map: same keys, values and defaults", async () => {
  const { SETTING_KEYS, DEFAULTS, readOptions } = await view("map");
  // map_background is the shared background (web/shared/backdrop.js), not one of the view's own.
  assert.deepEqual(keysOf("map"), ["map_fills_display", "map_tilted", "map_background"]);
  assert.deepEqual(keysOf("map").filter((k) => k !== "map_background"), Object.values(SETTING_KEYS));
  assert.deepEqual(LIST.views.map.lyrics, ["lyrics_text_scale"]);
  for (const [name, key] of Object.entries(SETTING_KEYS)) {
    assert.equal(LIST.options[key].kind, "toggle");
    assert.equal(LIST.options[key].default, DEFAULTS[name], key);
  }
  assert.deepEqual(readOptions(undefined), { ...DEFAULTS });
  assert.deepEqual(readOptions({ map_fills_display: true, map_tilted: false }), {
    fillsDisplay: true, tilted: false, units: null,
  });
  assert.deepEqual(readOptions({}, "?fills=1&3d=0"), {
    fillsDisplay: true, tilted: false, units: null,
  });
});

test("Aura: same keys, values and defaults", async () => {
  const { DRIFT_VALUES, INTENSITY_VALUES, SOFTNESS_VALUES, auraOptions } = await view("aura");
  assert.deepEqual(keysOf("aura").sort(), ["aura_card", "aura_drift", "aura_intensity", "aura_pulse", "aura_softness"]);
  assert.deepEqual(valuesOf("aura_drift"), [...DRIFT_VALUES].sort());
  assert.deepEqual(valuesOf("aura_intensity"), [...INTENSITY_VALUES].sort());
  assert.deepEqual(valuesOf("aura_softness"), [...SOFTNESS_VALUES].sort());
  const d = auraOptions({});
  assert.deepEqual([d.drift, d.intensity, d.softness, d.card, d.pulse],
    ["aura_drift", "aura_intensity", "aura_softness", "aura_card", "aura_pulse"].map((k) => LIST.options[k].default));
});

test("defaults keep each view's look: a view given every default reads what it reads with no settings", async () => {
  const defaults = Object.fromEntries(Object.entries(LIST.options).map(([k, s]) => [k, s.default]));
  for (const v of ["album", "bubbles", "cascade", "constellation"]) {
    const { readOptions } = await view(v);
    assert.deepEqual(readOptions(defaults, new URLSearchParams()), readOptions({}, new URLSearchParams()), v);
  }
  assert.deepEqual((await view("lens")).readOptions(defaults, ""), (await view("lens")).readOptions({}, ""));
  assert.deepEqual((await view("glass")).readOptions(defaults, ""), (await view("glass")).readOptions({}, ""));
  assert.deepEqual((await view("liquid")).readOptions(defaults, ""), (await view("liquid")).readOptions({}, ""));
  const aura = await view("aura");
  assert.deepEqual(aura.auraOptions(defaults, ""), aura.auraOptions({}, ""));
});

test("the URL still wins over the setting", async () => {
  const { readOptions } = await view("cascade");
  assert.equal(readOptions({ cascade_card: "glass" }, new URLSearchParams("card=minimal")).card, "minimal");
  const lens = await view("lens");
  assert.equal(lens.readOptions({ lens_song_card: true }, "?songcard=0").songCard, false);
  const glass = await view("glass");
  assert.equal(glass.readOptions({ glass_tilt: "steep" }, "?tilt=flat").tilt, "flat");
  const aura = await view("aura");
  assert.equal(aura.auraOptions({ aura_card: true }, "?card=0").card, false);
});
