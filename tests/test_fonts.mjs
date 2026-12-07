import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import {
  FONT_STYLES, fontStyle, CLOCK_FONT_DEFAULT, SONG_FONT_DEFAULT,
  lyricsFamily, lyricsWeight, lyricsCanvasFont, lyricsFontVars, applyLyricsFontVars, loadLyricsFont,
} from "../web/shared/fonts.js";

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

test("lyric font: a family for every style, none for view", () => {
  assert.equal(lyricsFamily("view"), null);
  assert.equal(lyricsFamily("bogus"), null);
  assert.equal(lyricsFamily("constructor"), null);
  for (const s of FONT_STYLES) assert.ok(lyricsFamily(s), s);
  assert.match(lyricsFamily("serif"), /^"Afterglow Serif"/);
  assert.match(lyricsFamily("thin"), /^"Afterglow Clean"/);
  // every bundled family a style names is declared in fonts.css
  const css = readFileSync(new URL("../web/shared/fonts.css", import.meta.url), "utf8");
  for (const s of FONT_STYLES) {
    const m = lyricsFamily(s).match(/^"(Afterglow [A-Za-z]+)"/);
    if (m) assert.ok(css.includes(`font-family: "${m[1]}"`), m[1]);
  }
});

test("lyric font: thin is light, the others keep the view's weight", () => {
  assert.equal(lyricsWeight("view", 900), 900);
  assert.equal(lyricsWeight("serif", 500), 500);
  assert.equal(lyricsWeight("thin", 900), 300);
  assert.equal(lyricsWeight("thin", 500), 200);
  assert.equal(lyricsCanvasFont("view", 700, 40, "Segoe UI"), "700 40px Segoe UI");
  assert.equal(lyricsCanvasFont("thin", 700, 40, "Segoe UI"), `300 40px ${lyricsFamily("thin")}`);
});

test("lyric font: CSS variables set for a style, removed for view", () => {
  assert.deepEqual(lyricsFontVars("view"), { "--lyrics-font": "", "--lyrics-wb": "", "--lyrics-wr": "" });
  assert.deepEqual(lyricsFontVars("condensed"), { "--lyrics-font": lyricsFamily("condensed"), "--lyrics-wb": "", "--lyrics-wr": "" });
  assert.deepEqual(lyricsFontVars("thin"), { "--lyrics-font": lyricsFamily("thin"), "--lyrics-wb": "300", "--lyrics-wr": "200" });
  const props = new Map([["--lyrics-wb", "300"]]);
  const decl = { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) };
  applyLyricsFontVars("serif", decl);
  assert.deepEqual([...props.keys()], ["--lyrics-font"]);
  applyLyricsFontVars("view", decl);
  assert.equal(props.size, 0);
});

test("lyric font: loads the bundled face first, never rejects", async () => {
  const asked = [];
  const ok = { load: (f, t) => { asked.push([f, t]); return Promise.resolve([]); } };
  await loadLyricsFont(ok, "view");
  await loadLyricsFont(ok, "system");
  assert.deepEqual(asked, []);   // nothing to load
  await loadLyricsFont(ok, "serif");
  await loadLyricsFont(ok, "thin", "Hé");
  assert.deepEqual(asked, [['800 100px "Afterglow Serif"', "Aa"], ['300 100px "Afterglow Clean"', "Hé"]]);
  const bad = { load: () => Promise.reject(new Error("offline")) };
  assert.equal(await loadLyricsFont(bad, "rounded"), undefined);
  const throws = { load: () => { throw new Error("syntax"); } };
  assert.equal(await loadLyricsFont(throws, "rounded"), undefined);
  assert.equal(await loadLyricsFont(undefined, "rounded"), undefined);
});

test("every lyric view follows the lyric font", () => {
  for (const v of ["kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass", "liquid"]) {
    const js = readFileSync(new URL(`../web/views/${v}/${v}.js`, import.meta.url), "utf8");
    assert.ok(js.includes("lyricsFont(ag.settings)") && js.includes("loadLyricsFont("), v);
  }
});

test("Helvetica-like (heros): bundled regular and bold, licence beside them, Lens's default", () => {
  assert.match(lyricsFamily("heros"), /^"Afterglow Heros", "Helvetica Neue"/);
  assert.deepEqual(lyricsFontVars("heros"), { "--lyrics-font": lyricsFamily("heros"), "--lyrics-wb": "", "--lyrics-wr": "" });
  const css = readFileSync(new URL("../web/shared/fonts.css", import.meta.url), "utf8");
  for (const weight of ["regular", "bold"]) {
    for (const subset of ["latin", "latin-ext"]) {
      const file = `heros-${subset}-${weight}.woff2`;
      assert.ok(css.includes(`fonts/${file}`), file);
      assert.ok(existsSync(new URL(`../web/shared/fonts/${file}`, import.meta.url)), file);
    }
  }
  assert.ok(existsSync(new URL("../web/shared/fonts/GUST-FONT-LICENSE.txt", import.meta.url)));
  const lens = readFileSync(new URL("../web/views/lens/lens.css", import.meta.url), "utf8");
  assert.match(lens, /var\(--lyrics-font, "Afterglow Heros"/);
});
