// Run: node --test tests/test_album_title_width.mjs
// AG28: a very long Album title must not widen the page. The width is the browser's to work out, so
// this file boots the view's own index.html with its own stylesheets in a real Chromium and measures
// it: the page is the window's width, the lyrics stay beside (or under) the song and on the screen,
// and a made-up title four times longer than the column changes nothing but the title's own box.
//
// Chromium comes from CHROME_PATH, from the browsers the visual tests' Playwright installs
// (tests/visual: `npx playwright install chromium`), or from PATH. Where none is installed (a plain
// CI run) this file skips and the other suites still cover the view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VIEW = path.join(ROOT, "web", "views", "album");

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

// ---- a browser to measure in ----------------------------------------------------------------

const BROWSERS = {
  win32: [["chrome-win64", "chrome.exe"], ["chrome-win", "chrome.exe"]],
  darwin: [["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"], ["chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"]],
  linux: [["chrome-linux", "chrome"], ["chrome-linux64", "chrome"]],
};

const browserCache = () => {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || home, "ms-playwright");
  if (process.platform === "darwin") return path.join(home, "Library", "Caches", "ms-playwright");
  return path.join(home, ".cache", "ms-playwright");
};

// CHROME_PATH first, then the newest Playwright build, then a browser on PATH.
function findBrowser() {
  for (const name of ["CHROME_PATH", "AFTERGLOW_CHROME"]) {
    const given = process.env[name];
    if (given && existsSync(given)) return given;
  }
  const cache = browserCache();
  let builds = [];
  try {
    builds = readdirSync(cache).filter((name) => name.startsWith("chromium-")).sort().reverse();
  } catch { /* no Playwright browsers here */ }
  for (const build of builds) {
    for (const rel of BROWSERS[process.platform] || BROWSERS.linux) {
      const found = path.join(cache, build, ...rel);
      if (existsSync(found)) return found;
    }
  }
  const names = process.platform === "win32" ? ["chrome.exe", "chromium.exe"] : ["google-chrome", "chromium", "chromium-browser"];
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    for (const name of names) {
      const found = path.join(dir, name);
      if (dir && existsSync(found)) return found;
    }
  }
  return null;
}

// ---- the page: the view's own markup and stylesheets, measured ------------------------------

const ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&amp;": "&" };
const unescape = (text) => text.replace(/&lt;|&gt;|&quot;|&#39;|&amp;/g, (entity) => ENTITIES[entity]);

function measureScript() {
  const script = {
    short: SHORT,
    long: LONG,
    lyrics: LYRICS,
    scenarios: [],
  };
  return `
const VIEWS = ${JSON.stringify(script)};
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
  document.body.classList.toggle("lyr-open", one.lyrics);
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
const out = document.createElement("pre");
out.id = "out";
out.textContent = JSON.stringify(results);
document.body.appendChild(out);
`;
}

// The view's page with the script tag that would need a backend taken out, the stylesheets made
// absolute, and the measuring script added.
function buildPage() {
  let html = readFileSync(path.join(VIEW, "index.html"), "utf8");
  for (const name of ["album.css", "card.css"]) {
    const url = pathToFileURL(path.join(VIEW, name)).href;
    html = html.replace(`href="${name}"`, `href="${url}"`);
  }
  html = html.replace(/<script type="module"[^>]*><\/script>/, "");
  return html.replace("</body>", `<script>${measureScript()}</script>\n</body>`);
}

function runBrowser(browser, page, size) {
  const dir = mkdtempSync(path.join(tmpdir(), "afterglow-album-"));
  try {
    const file = path.join(dir, "album.html");
    writeFileSync(file, page, "utf8");
    const run = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-background-networking", "--disable-sync", "--no-sandbox",
      "--virtual-time-budget=2000", "--window-size=" + size, `--user-data-dir=${path.join(dir, "profile")}`,
      "--dump-dom", pathToFileURL(file).href,
    ], { encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
    const dom = run.stdout || "";
    const found = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
    assert.ok(found, `the page measured itself (browser exit ${run.status}): ${(run.stderr || "").slice(0, 400)}`);
    return JSON.parse(unescape(found[1]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- the test ------------------------------------------------------------------------------

const NEAR = 1;   // px a browser may round by

const browser = findBrowser();
const page = browser ? buildPage() : "";

// One browser run per window size, however many tests ask for it.
const measured = new Map();
function measuredAt(size) {
  if (!measured.has(size)) measured.set(size, runBrowser(browser, page, size));
  return measured.get(size);
}

test("AG28: a long title keeps the page the window's width, in every layout", { skip: browser ? false : "no Chromium found (set CHROME_PATH)" }, () => {
  for (const size of ["1080,1920", "720,1280", "1920,1080"]) {
    const results = measuredAt(size);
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

test("AG28: the long title changes nothing but its own box", { skip: browser ? false : "no Chromium found (set CHROME_PATH)" }, () => {
  for (const size of ["1080,1920", "720,1280"]) {
    const results = measuredAt(size);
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
