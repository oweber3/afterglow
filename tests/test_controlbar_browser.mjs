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
const BAR_SETUP = `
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
`;

const HARNESS = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>player bar</title></head>
<body>
<p>the lyrics</p>
<script type="module">${BAR_SETUP}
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

// The real electron/viewpreload.js in a page of its own: its corner control, its closed shadow root
// and its timers, with `require('electron')` standing in for the app's IPC (there is no preload in a
// plain browser, so the page provides the one thing the file asks for).
const CORNER_HARNESS = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>corner controls</title></head>
<body>
<p>the lyrics</p>
<button id="page-button">a page button</button>
<script>
  window.__ipc = [];
  window.require = (name) => {
    if (name !== "electron") throw new Error("unexpected require: " + name);
    return {
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: { on() {}, send(channel, payload) { window.__ipc.push({ channel, payload }); } },
    };
  };
</script>
<script src="/electron/viewpreload.js"></script>
<script type="module">${BAR_SETUP}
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
    keyboard: bar.classList.contains("ag-cb-keyboard"),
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
    if (pathname === "/harness.html" || pathname === "/corner.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(pathname === "/corner.html" ? CORNER_HARNESS : HARNESS);
      return;
    }
    // the app's own corner control, loaded by the page as a plain script
    if (pathname === "/electron/viewpreload.js") {
      try {
        const body = await readFile(path.join(ROOT, "electron", "viewpreload.js"));
        res.writeHead(200, { "content-type": "text/javascript" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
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

  async function openPage(url, ready) {
    const p = await browser.newPage();
    const errors = [];
    p.on("pageerror", (err) => errors.push(err.message));
    p.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
    await p.goto(`${base}${url}`);
    await p.waitForFunction(ready, null, { timeout: 20000 });
    return { page: p, errors };
  }

  const main = await openPage("/harness.html", () => window.__ready === true);
  const corner = await openPage("/corner.html", () => window.__ready === true);

  return {
    skip: false,
    page: main.page,
    corner: corner.page,
    errors: main.errors,
    allErrors: () => [...main.errors, ...corner.errors],
    state: () => main.page.evaluate(STATE),
    async close() {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const env = await startBrowser();
after(async () => { if (env.close) await env.close(); });
if (env.skip) {
  // A suite that skips in silence is a suite nobody notices is not running (the workflow installs no
  // Playwright yet): say why, in full, and how to make it run.
  console.warn(`test_controlbar_browser.mjs: the browser tests did not run.\n  ${env.skip}\n` +
    "  To run them: cd tests/visual && npm install && npx playwright install chromium");
}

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

test("a bar the pointer has just woken still takes the Tab key", { skip: env.skip }, async () => {
  const { page, state } = env;
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    window.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: true } }));
  });
  await page.waitForFunction(HIDDEN, null, { timeout: 10000 });
  // The fade's visibility held back, the way its first frame behaves: the bar is up (its class is on)
  // while the browser still computes nothing of it. The real fade lasts 200 ms, too short to time a
  // Tab press into it from here.
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.id = "__held-visibility";
    style.textContent = ".ag-cb { transition: opacity 200ms ease, transform 200ms ease, visibility 0s linear 4s; }";
    document.head.append(style);
  });
  try {
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: false } }));
    });
    const rising = await page.evaluate(() => {
      const bar = document.querySelector(".ag-cb");
      return { visible: bar.classList.contains("ag-cb-visible"), visibility: getComputedStyle(bar).visibility };
    });
    assert.equal(rising.visible, true, "the pointer has woken the bar");
    assert.notEqual(rising.visibility, "visible", "…and the browser has not caught up with it yet");

    // Where the tab order begins: a click over the lyrics, as a viewer's hand would, so the next Tab
    // is the first thing after it whatever earlier tests left behind.
    await page.mouse.click(60, 220);
    await page.keyboard.press("Tab");

    const afterTab = await state();
    assert.equal(afterTab.inside, true, `focus went to ${afterTab.active}, not into the bar`);
    assert.match(afterTab.active, /ag-cb-prev/, "the bar's first button, in page order");
    assert.equal(afterTab.visibility, "visible", "and the bar is on screen by the time the key is done");
    assert.deepEqual(env.errors, []);
  } finally {
    await page.evaluate(() => {
      document.getElementById("__held-visibility")?.remove();
      document.activeElement?.blur?.();
      // in case the key never got in and the reveal is still holding the bar up, as the mouse ends it
      window.dispatchEvent(new MouseEvent("mousemove"));
      window.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: true } }));
    });
    await page.waitForFunction(HIDDEN, null, { timeout: 10000 });
  }
});

// ---- the app's corner control, electron/viewpreload.js itself (AG05) ----
// The first pill sits at the host's own top-left corner: the host has no padding and no border, and
// the pills are its first children, so a click there is a click on the Exit pill whatever the
// platform's font measures its text to.

const FIRST_PILL = () => {
  const r = document.getElementById("afterglow-exit-host").getBoundingClientRect();
  return { x: r.left + 8, y: r.top + 8 };
};

const CORNER_HOST = "document.getElementById('afterglow-exit-host')";

// The player bar comes up at once in a page with no cursor to go idle, and its buttons sit in the
// tab order before the corner pills: the keyboard walks past them, as it would in the app.
async function tabToPill(page) {
  for (let press = 0; press < 12; press++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => document.activeElement?.id || null);
    if (at === "afterglow-exit-host") return;
  }
  assert.fail("the keyboard never reached the app's corner pills");
}

test("a click ends the keyboard's hold on the corner control", { skip: env.skip }, async () => {
  const { corner } = env;
  await corner.waitForFunction(`!!${CORNER_HOST}`);
  // The keyboard reaches a pill, and the control stays up for it past the mouse's 3 s.
  await tabToPill(corner);
  const held = await corner.evaluate(() => ({
    active: document.activeElement?.id || document.activeElement?.tagName,
    opacity: document.getElementById("afterglow-exit-host").style.opacity,
  }));
  assert.equal(held.active, "afterglow-exit-host", "the keyboard is on a pill");
  assert.equal(held.opacity, "1", "the control comes up for it");

  // A click on that pill, then the pointer away: the control is the mouse's again and goes again,
  // instead of staying up for a Tab long since left behind.
  const at = await corner.evaluate(FIRST_PILL);
  await corner.mouse.move(at.x, at.y);
  await corner.mouse.down();
  await corner.mouse.up();
  await corner.mouse.move(420, 420);
  await corner.waitForFunction(
    () => document.getElementById("afterglow-exit-host").style.opacity === "0",
    null,
    { timeout: 10000 },
  );
  assert.deepEqual(env.allErrors(), []);
});

test("a hidden corner control gives the keyboard back to the page", { skip: env.skip }, async () => {
  const { corner } = env;
  await corner.waitForFunction(`!!${CORNER_HOST}`);
  // Pointer only: the mouse brings the control up and the click focuses a pill.
  const at = await corner.evaluate(FIRST_PILL);
  await corner.mouse.move(at.x, at.y);
  await corner.mouse.down();
  await corner.mouse.up();
  await corner.mouse.move(420, 420);
  await corner.waitForFunction(
    () => document.getElementById("afterglow-exit-host").style.opacity === "0",
    null,
    { timeout: 10000 },
  );
  assert.equal(await corner.evaluate(() => document.activeElement === document.body), true,
    "the pill the mouse focused gave the page its focus back");

  // Space is the player's again: the hidden button must not be pressed by it.
  const before = await corner.evaluate(() => ({ sent: window.__sent.length, ipc: window.__ipc.length }));
  await corner.keyboard.press("Space");
  const after = await corner.evaluate(() => ({ sent: window.__sent.slice(), ipc: window.__ipc.length }));
  assert.deepEqual(after.sent.slice(before.sent), ["play_pause"], "Space plays and pauses");
  assert.equal(after.ipc, before.ipc, "and the hidden pill is not clicked");
  assert.deepEqual(env.allErrors(), []);
});
