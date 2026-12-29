// Run: node --test tests/test_album_title_width.mjs
// AG28: a very long Album title must not widen the page. The width is the browser's to work out, so
// this file boots the view's own index.html with its own stylesheets in a real Chromium and measures
// it: the page is the window's width, the lyrics stay beside (or under) the song and on the screen,
// and a made-up title four times longer than the column changes nothing but the title's own box.
//
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const VIEW = fileURLToPath(new URL("../web/views/album/", import.meta.url));
const require = createRequire(new URL("./visual/package.json", import.meta.url));
let chromium;
try { ({ chromium } = require("playwright")); } catch (err) {
  if (err.code !== "MODULE_NOT_FOUND") throw err;
}
const skip = chromium ? false : "Install Chromium in tests/visual";

// Made-up lyrics and titles (no real song text): a long, unbreakable word inside an even longer
// title, and a short one to compare it with.
const SHORT = { title: "Paper Lanterns", artist: "Odd Lanterns", album: "Night Swimming" };
const LONG_WORD = "Boundlessnessesandtheneverendingcartographyofariverdelta";
const LONG = {
  title: `${LONG_WORD} — The Cartographer's Lament for Every Harbour We Never Reached and the Long Way Home`,
  artist: "The Made-Up Band of the Harbour Choir and All Their Friends",
  album: "Every Quiet Room We Ever Sang In, Volume Two: The Later Evenings",
};
const LYRICS = ["a made-up line to read", "another made-up line under it", "and a third one, quietly"];

function measure(VIEWS) {
  const $ = (id) => document.getElementById(id);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, r: r.right, w: r.width, h: r.height, t: r.top, b: r.bottom };
  };
  document.body.classList.remove("idle");
  const scroller = $("lyrScroll");
  scroller.replaceChildren();
  for (const line of VIEWS.lyrics) {
    const div = document.createElement("div");
    div.className = "ln";
    div.textContent = line;
    scroller.appendChild(div);
  }
  const results = [];
  const scenarios = [];
  for (const layout of ["cover", "card"]) {
    for (const lyrics of [true, false]) {
      for (const [label, text] of [["short", VIEWS.short], ["long", VIEWS.long]]) {
        scenarios.push({ label, layout, lyrics, text });
      }
    }
  }
  for (const one of scenarios) {
    document.body.dataset.layout = one.layout;
    document.body.classList.toggle("panel-open", one.lyrics);
    $("panel").hidden = $("lyr").hidden = !one.lyrics;
    $("title").textContent = one.text.title;
    $("artist").textContent = one.text.artist;
    $("album").hidden = false;
    $("album").textContent = one.text.album;
    // every box read in one go: the page is laid out when the last one is measured
    results.push({
      label: one.label, layout: one.layout, lyrics: one.lyrics,
      vw: innerWidth, vh: innerHeight,
      main: box($("main")), left: box($("left")), info: box($("info")),
      lyr: box($("lyr")), title: box($("title")), album: box($("album")),
      titleChars: $("title").textContent.length,
      titleLineHeight: parseFloat(getComputedStyle($("title")).lineHeight) || 0,
    });
  }
  return results;
}

const NEAR = 1;
const measured = new Map();
async function measuredAt(size) {
  if (!measured.has(size)) {
    const browser = await chromium.launch({ headless: true });
    try {
      const [width, height] = size.split(",").map(Number);
      const page = await browser.newPage({ viewport: { width, height } });
      await page.route("**/album.js", route => route.fulfill({ contentType: "text/javascript", body: "" }));
      await page.goto(pathToFileURL(path.join(VIEW, "index.html")).href);
      measured.set(size, await page.evaluate(measure, { short: SHORT, long: LONG, lyrics: LYRICS }));
    } finally { await browser.close(); }
  }
  return measured.get(size);
}

test("AG28: a long title keeps the page the window's width, in every layout", { skip }, async () => {
  for (const size of ["1080,1920", "720,1280", "1920,1080"]) {
    const results = await measuredAt(size);
    assert.equal(results.length, 8);
    const vw = results[0].vw;
    const vh = results[0].vh;
    assert.ok(vw > 100 && vh > 100, `the window is measured: ${vw}x${vh}`);
    for (const one of results) {
      const where = `${one.label}/${one.layout}/${one.lyrics ? "lyrics" : "no lyrics"} at ${vw}x${vh}`;
      assert.ok(Math.abs(one.main.w - vw) <= NEAR, `${where}: the page is the window's width (${one.main.w})`);
      assert.ok(Math.abs(one.main.l) <= NEAR, `${where}: it starts at the window's edge (${one.main.l})`);
      assert.ok(one.info.w > 0 && one.info.w <= vw + NEAR, `${where}: the song's column is on the screen (${one.info.w})`);
      assert.ok(one.title.w <= one.info.w + NEAR, `${where}: the title never outgrows its column (${one.title.w})`);
      assert.ok(one.album.w <= one.info.w + NEAR, `${where}: nor does the album's name (${one.album.w})`);
      if (!one.lyrics) continue;   // no lyrics on the page at all with the panel closed
      assert.ok(one.lyr.w > 0, `${where}: the lyrics have a width`);
      assert.ok(one.lyr.l >= -NEAR && one.lyr.r <= vw + NEAR, `${where}: the lyrics stay on the screen (${one.lyr.l}..${one.lyr.r} of ${vw})`);
      const lines = one.title.h / (one.titleLineHeight || 1);
      assert.ok(lines <= 2.02, `${where}: the title is clamped to two lines, not ${lines.toFixed(2)}`);
    }
  }
});

test("AG28: the long title changes nothing but its own box", { skip }, async () => {
  for (const size of ["1080,1920", "720,1280"]) {
    const results = await measuredAt(size);
    const byKey = new Map(results.map((one) => [`${one.layout}/${one.lyrics}`, {}]));
    for (const one of results) byKey.get(`${one.layout}/${one.lyrics}`)[one.label] = one;
    for (const [key, pair] of byKey) {
      const where = `${key} at ${results[0].vw}x${results[0].vh}`;
      // The page and its columns keep their width and their edges; only the song's own details get
      // taller (the title takes a second line), which is what the clamp is for.
      for (const side of ["l", "r", "w", "t", "b"]) {
        assert.ok(Math.abs(pair.long.main[side] - pair.short.main[side]) <= NEAR,
          `${where}: the page's ${side} is where a short title puts it (${pair.long.main[side]} vs ${pair.short.main[side]})`);
      }
      for (const part of ["left", "info", "lyr"]) {
        for (const side of ["l", "r", "w"]) {
          assert.ok(Math.abs(pair.long[part][side] - pair.short[part][side]) <= NEAR,
            `${where}: the ${part}'s ${side} is where a short title puts it (${pair.long[part][side]} vs ${pair.short[part][side]})`);
        }
      }
      assert.ok(pair.long.titleChars > pair.short.titleChars * 5, `${where}: the long title really is long`);
    }
  }
});
