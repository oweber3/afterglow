import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { FONT_STYLES, fontStyle, CLOCK_FONT_DEFAULT, SONG_FONT_DEFAULT } from "../web/shared/fonts.js";

test("fontStyle: URL, then setting, then default", () => {
  assert.equal(fontStyle(undefined, "bubbles_clock_font", CLOCK_FONT_DEFAULT), "rounded");
  assert.equal(fontStyle({}, "bubbles_song_font", SONG_FONT_DEFAULT), "system");
  assert.equal(fontStyle({ bubbles_clock_font: "serif" }, "bubbles_clock_font", CLOCK_FONT_DEFAULT), "serif");
  assert.equal(fontStyle({ bubbles_clock_font: "serif" }, "bubbles_clock_font", CLOCK_FONT_DEFAULT, "thin"), "thin");
  assert.equal(fontStyle({ bubbles_clock_font: "serif" }, "bubbles_clock_font", CLOCK_FONT_DEFAULT, "bogus"), "serif");
  for (const bad of ["Serif", "", null, 3, true]) assert.equal(fontStyle({ bubbles_clock_font: bad }, "bubbles_clock_font", "rounded"), "rounded");
});

test("the styles match the backend's list", () => {
  const py = readFileSync(new URL("../afterglow/config.py", import.meta.url), "utf8");
  const m = py.match(/FONT_STYLES = \(([^)]*)\)/);
  assert.deepEqual(m[1].split(",").map((s) => s.trim().replace(/"/g, "")).filter(Boolean), FONT_STYLES);
});

test("every bundled font file fonts.css names exists", () => {
  const css = readFileSync(new URL("../web/shared/fonts.css", import.meta.url), "utf8");
  const urls = [...css.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 8);
  for (const u of urls) assert.ok(existsSync(new URL("../web/shared/" + u, import.meta.url)), u);
});

test("the Bubbles view styles every font style for the clock and the song header", () => {
  const css = readFileSync(new URL("../web/views/bubbles/bubbles.css", import.meta.url), "utf8");
  for (const s of FONT_STYLES) {
    if (s !== CLOCK_FONT_DEFAULT) assert.ok(css.includes(`.hclock[data-font="${s}"]`), `clock ${s}`);
    assert.ok(css.includes(`.hsong[data-font="${s}"]`) && css.includes(`.csong[data-font="${s}"]`), `song ${s}`);
  }
});
