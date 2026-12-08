// The keyboard's way into the hidden player bar, proved in a real browser: the fake DOM cannot show
// what the browser's focus navigation does with a `visibility` transition. Chromium comes from the
// visual tests' own Playwright (tests/visual: `npm install`, then `npx playwright install chromium`);
// where it is not installed (a plain CI run) this file skips and the other suites still cover the
// logic. The mock backend is never involved: the page is served from web/ by a small server of its
// own, on a port the system picks (never 8765).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VISUAL = path.join(ROOT, "tests", "visual");
const WEB = path.join(ROOT, "web");

const TYPES = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".html": "text/html",
};

// Playwright, as the visual tests install it. Its `index.mjs` gives the named exports cleanly.
async function loadChromium() {
  let entry = null;
  try {
    entry = createRequire(path.join(VISUAL, "package.json")).resolve("playwright");
  } catch {
    return null;
  }
  const esm = path.join(path.dirname(entry), "index.mjs");
  const mod = await import(pathToFileURL(existsSync(esm) ? esm : entry).href);
  return mod.chromium || mod.default?.chromium || null;
}

// A lyric view with the player bar on it, and the desktop app's corner buttons shaped as
// electron/viewpreload.js makes them: a host div, a closed shadow root, real buttons inside.
const HARNESS = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>player bar</title></head>
<body>
<p>the lyrics</p>
<script type="module">
import { mountControlBar } from "/shared/controlbar.js";

const sent = [];
const ag = {
  track: { id: "t1", title: "A made-up song", duration_ms: 100000 },
  playback: { track_id: "t1", playing: false, controls: { previous: true, play_pause: true, next: true, seek: true } },
  settings: { reduced_motion: false, accent_color: "album" },
  on: () => () => {},
  control: (action) => { sent.push(action); return true; },
  positionMs: () => 15000,
};
window.__sent = sent;
window.__clicks = 0;
window.__bar = mountControlBar(ag, { window, document });

const chrome = document.createElement("div");
chrome.id = "corner-controls";
// as electron/viewpreload.js marks it: a closed shadow root hides its buttons from the event's path,
// so the page is left with the host and has to be able to tell it from the lyrics
chrome.setAttribute("data-afterglow-chrome", "corner-controls");
const closed = chrome.attachShadow({ mode: "closed" });
const pill = (label) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.addEventListener("click", () => { window.__clicks += 1; });
  closed.append(btn);
  return btn;
};
window.__pills = [pill("Exit full screen"), pill("Settings")];
document.documentElement.append(chrome);

// Something after the bar in the page: Shift+Tab has to come back into it.
const afterBar = document.createElement("button");
afterBar.id = "after-the-bar";
afterBar.textContent = "after the bar";
document.body.append(afterBar);

window.__ready = true;
</script>
</body>
</html>`;

// The bar's state as the browser sees it, plus where the keyboard's focus went.
const STATE = () => {
  const bar = document.querySelector(".ag-cb");
  const active = document.activeElement;
  return {
    visible: bar.classList.contains("ag-cb-visible"),
    visibility: getComputedStyle(bar).visibility,
    inside: bar.contains(active),
    active: active ? String(active.id || active.className || active.tagName) : null,
  };
};

const HIDDEN = () => getComputedStyle(document.querySelector(".ag-cb")).visibility === "hidden";

async function startBrowser() {
  const chromium = await loadChromium();
  if (!chromium) return { skip: "Playwright is not installed in tests/visual (npm install there)" };

  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://afterglow");
    if (pathname === "/harness.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(HARNESS);
      return;
    }
    const file = path.join(WEB, pathname);
    if (!file.startsWith(WEB)) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  let browser = null;
  try {
    browser = await chromium.launch();
  } catch (err) {
    server.close();
    return { skip: `Playwright's Chromium is not installed (npx playwright install chromium): ${String(err.message).split("\n")[0]}` };
  }

  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.goto(`${base}/harness.html`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });

  return {
    skip: false,
    page,
    errors,
    state: () => page.evaluate(STATE),
    async close() {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const env = await startBrowser();
after(async () => { if (env.close) await env.close(); });

test("the first Tab from the page body lands in the hidden player bar", { skip: env.skip }, async () => {
  const { page, state } = env;
  // The mouse has gone idle and the focus is nowhere: the bar is away, and visibility: hidden keeps
  // it out of the tab order until the keyboard asks for it.
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    window.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: true } }));
  });
  await page.waitForFunction(HIDDEN, null, { timeout: 5000 });
  const before = await state();
  assert.equal(before.visible, false);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "starting on the body");

  await page.keyboard.press("Tab");

  const afterTab = await state();
  assert.equal(afterTab.visible, true, "the Tab press brings the bar up");
  assert.equal(afterTab.inside, true, `focus went to ${afterTab.active}, not into the bar`);
  assert.match(afterTab.active, /ag-cb-prev/, "the bar's first button, in page order");
  assert.deepEqual(env.errors, []);
});

test("Shift+Tab from an element after the bar comes back into the bar", { skip: env.skip }, async () => {
  const { page, state } = env;
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: true } }));
    document.getElementById("after-the-bar").focus();
  });
  await page.waitForFunction(HIDDEN, null, { timeout: 5000 });
  const before = await state();
  assert.equal(before.inside, false, "the bar is away, the focus after it");

  await page.keyboard.press("Shift+Tab");

  const afterShiftTab = await state();
  assert.equal(afterShiftTab.visible, true);
  assert.equal(afterShiftTab.inside, true, `focus went to ${afterShiftTab.active}, not into the bar`);
  // the last stop before that outside button: the bar's seek slider here (no volume, no view menu)
  assert.match(afterShiftTab.active, /ag-cb-hit/);
  assert.deepEqual(env.errors, []);
});

test("Space on a corner button is the button's, not the page's", { skip: env.skip }, async () => {
  const { page } = env;
  // A key event from the closed shadow root arrives at the page retargeted to its host div; the
  // page's Space shortcut has to see the button all the same, or it both pauses the song and eats
  // the press the button was waiting for.
  await page.evaluate(() => {
    window.__sent.length = 0;
    window.__clicks = 0;
    window.__pills[0].focus();
  });
  await page.keyboard.press("Space");

  const corner = await page.evaluate(() => ({ sent: window.__sent.slice(), clicks: window.__clicks }));
  assert.deepEqual(corner.sent, [], "the page left Space alone");
  assert.equal(corner.clicks, 1, "and the button's own activation still fired");

  // Anywhere else on the page, Space is still the player's.
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("Space");
  assert.deepEqual(await page.evaluate(() => window.__sent.slice()), ["play_pause"]);
  assert.deepEqual(env.errors, []);
});
