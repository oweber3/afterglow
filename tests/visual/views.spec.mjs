import { test as base, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { VIEWPORTS, SCENARIOS } from "./scenarios.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const VIEWS_DIR = path.join(ROOT, "web", "views");
const PORT = Number(process.env.AFTERGLOW_MOCK_PORT || 8806);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535 || PORT === 8765) throw new Error("Choose a free mock port other than 8765");
const BASE = `http://127.0.0.1:${PORT}`;
const PY = process.env.AFTERGLOW_PYTHON ||
  path.join(ROOT, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

// Views are discovered from web/views/*/index.html, so a new view is picked up
// automatically and a missing one is simply not generated (skipped, not failed).
const views = readdirSync(VIEWS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(VIEWS_DIR, d.name, "index.html")))
  .map((d) => d.name)
  .sort();

// Word/line timings for motion captures, computed with the app's own timing.js
// from the mock's lyrics message (track 0). Lyric-driven animation is a pure
// function of position, so pausing N ms after a start freezes that frame.
const { wordTimings } = await import(pathToFileURL(path.join(ROOT, "web", "shared", "timing.js")).href);
const MOTION_LINE = 1;  // "Drifting slowly out of reach", starts at 10.5 s
const MOTION_WORD = 2;  // "out"
async function loadMotionPoints(mock) {
  await mock.control({ track: 0, position_ms: 0, playing: false, lyrics_status: "auto" });
  const lines = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const t = setTimeout(() => reject(new Error("no lyrics message")), 10000);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "lyrics" && m.lines?.length) { clearTimeout(t); ws.close(); resolve(m.lines); }
    };
    ws.onerror = () => reject(new Error("ws error"));
  });
  const line = lines[MOTION_LINE];
  const word = wordTimings(line)[MOTION_WORD];
  return {
    "motion-word-60": Math.round(word.start_ms + 60),
    "motion-word-150": Math.round(word.start_ms + 150),
    "motion-line-80": Math.round(line.start_ms + 80),
  };
}

async function waitForHttp(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`mock did not come up at ${url}`);
}

class Mock {
  async start() {
    let busy = false;
    try { busy = (await fetch(`${BASE}/mock/state`)).ok; } catch { /* free */ }
    if (busy) throw new Error(`port ${PORT} already serves a mock (another run, or an orphan): stop it first`);
    this.proc = spawn(PY, ["mock/feed.py", "--port", String(PORT), "--paused"], {
      cwd: ROOT, stdio: "ignore", windowsHide: true,
    });
    await waitForHttp(`${BASE}/mock/state`);
  }
  async stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    if (!p.pid || p.exitCode !== null || p.signalCode !== null) return;
    const exited = new Promise((r) => p.once("exit", r));
    // The venv python on Windows is a launcher with a child: kill the whole tree.
    if (process.platform === "win32") spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else p.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  async control(body) {
    const r = await fetch(`${BASE}/mock/control`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`mock control ${r.status}: ${await r.text()}`);
  }
}

const test = base.extend({
  mock: [async ({}, use) => {
    const m = new Mock();
    try { await m.start(); await use(m); }
    finally { await m.stop(); }
  }, { scope: "worker" }],

  // Some looks prefer Apple's SF Pro. Most Windows computers (and GitHub's) don't have it, but one
  // that does would draw other pictures. Take its name out of the files that ask for it, so every
  // computer draws with the Windows fonts next in the list.
  windowsFonts: [async ({ page }, use) => {
    await page.route(/\/(liquid\.js|bubbles\.css|fonts\.js|tokens\.css)(\?|$)/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(/SF Pro (Display|Text)/g, "No Such Font") });
    });
    await use();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }, { auto: true }],

  // Every test fails on console errors / uncaught page errors.
  errors: [async ({ page }, use) => {
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    await use(errors);
    // Refused WebSocket connections are expected only while the mock is down on purpose.
    const real = errors.filter((e) => !(test.info().title.includes("reconnects") &&
      /WebSocket connection to .* failed|ERR_CONNECTION_REFUSED/.test(e)));
    expect(real, "console/page errors").toEqual([]);
  }, { auto: true }],
});

// Wait until fonts are loaded, the page received data, and layout/transitions settled.
async function settle(page, ms = 3000) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(ms);
}

async function showScenario(mock, page, view, scenario) {
  // Hold the song and wall clocks at reproducible times. Wait for actual
  // messages and font loads before advancing the cursor and entrance timers.
  await page.clock.install({ time: new Date("2026-01-05T12:00:00Z") });
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.received = {};
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", event => {
          const { type } = JSON.parse(event.data);
          window.received[type] = true;
        });
      }
    };
  });
  let s = SCENARIOS[scenario];
  if (scenario.startsWith("motion-")) s = { track: 0, position_ms: (await loadMotionPoints(mock))[scenario] };
  const url = `${BASE}/views/${view}/?still=1`;
  if (scenario === "track-change") {
    // Show track 0 first, then switch while the page is open.
    await mock.control({ track: 0, position_ms: 12500, playing: false, lyrics_status: "auto" });
    await page.goto(url);
    await settleShot(page);
    await page.evaluate(() => { window.received = {}; });
    await mock.control({ ...s, playing: false });
  } else {
    await mock.control({ lyrics_status: "auto" });
    await mock.control({ ...s, playing: false });
    await page.goto(url);
  }
  await settleShot(page);
}

async function settleShot(page) {
  await page.waitForFunction(() => received.track && received.lyrics && received.playback);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await document.fonts.ready;
    await Promise.all([...document.images].map(img => img.decode().catch(() => {})));
  });
  await page.clock.fastForward(3200);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

function sanityText(text) {
  expect(text).not.toMatch(/\b(undefined|NaN|null)\b|\[object/);
}

for (const [vpName, viewport] of Object.entries(VIEWPORTS)) {
  for (const view of views) {
    test.describe(`${view} ${vpName}`, () => {
      test.use({ viewport });
      for (const scenario of Object.keys(SCENARIOS)) {
        test(scenario, async ({ page, mock }) => {
          await showScenario(mock, page, view, scenario);
          sanityText(await page.evaluate(() => document.body.innerText));
          await expect(page).toHaveScreenshot(`${view}-${vpName}-${scenario}.png`);
        });
      }
    });
  }
}

for (const view of views) {
  test.describe(`${view} behavior`, () => {
    test.use({ viewport: VIEWPORTS.landscape });

    test("reconnects after the mock restarts", async ({ page, mock }) => {
      await page.addInitScript(() => {
        const Native = window.WebSocket;
        window.__ws = { opens: 0, messagesSinceLastOpen: 0 };
        window.WebSocket = class extends Native {
          constructor(...a) {
            super(...a);
            this.addEventListener("open", () => { window.__ws.opens++; window.__ws.messagesSinceLastOpen = 0; });
            this.addEventListener("message", () => { window.__ws.messagesSinceLastOpen++; });
          }
        };
      });
      await mock.control({ track: 0, position_ms: 12500, playing: true, lyrics_status: "auto" });
      await page.goto(`${BASE}/views/${view}/`);
      await page.waitForFunction(() => window.__ws.opens >= 1 && window.__ws.messagesSinceLastOpen > 0);

      await mock.stop();
      await page.waitForTimeout(1500);
      await mock.start();

      await page.waitForFunction(() => window.__ws.opens >= 2 && window.__ws.messagesSinceLastOpen > 0,
        null, { timeout: 30000 });
      // Page is still healthy and showing the restarted mock's data (track 0 at start).
      await mock.control({ track: 0, position_ms: 12500, playing: false });
      await settle(page, 1200);
      sanityText(await page.evaluate(() => document.body.innerText));
    });
  });
}

test("Album shows replacement lyrics for the same track and length", async ({ page, mock }) => {
  const track = { id: "paper-lanterns", title: "Paper Lanterns", artist: "Made Up Band",
    duration_ms: 120_000, color: "#a66b67", palette: ["#a66b67"] };
  let openSocket;
  const connected = new Promise((resolve) => { openSocket = resolve; });
  await page.routeWebSocket("**/ws", openSocket);
  await page.goto(`${BASE}/views/album/?lyrics=1&still=1`);
  const socket = await connected;
  const messages = [];
  socket.onMessage((msg) => messages.push(JSON.parse(msg)));
  const send = (msg) => socket.send(JSON.stringify({ v: 1, ...msg }));
  send({ type: "track", track });
  send({ type: "playback", track_id: track.id, position_ms: 3000,
    playing: false, sampled_at_ms: Date.now(), controls: { seek: true } });
  const panel = page.locator("#lyrScroll");
  const synced = (text, start_ms) => send({ type: "lyrics", track_id: track.id,
    status: "synced", lines: [{ text, start_ms, end_ms: start_ms + 1000 }] });
  synced("First line", 1000);
  await expect(panel).toHaveText("First line");
  synced("Updated line", 3000);
  await expect(panel).toHaveText("Updated line");
  await panel.getByText("Updated line").dispatchEvent("click");
  await expect.poll(() => messages.find((msg) => msg.action === "seek")?.position_ms).toBe(2920);

  const plain = (text) => send({ type: "lyrics", track_id: track.id, status: "plain", plain: text });
  plain("First verse");
  await expect(panel).toHaveText("First verse");
  plain("Other verse");
  await expect(panel).toHaveText("Other verse");
});

test("Album places its visualizer directly on the background in both orientations", async ({ page, mock }) => {
  await mock.control({ track: 0, position_ms: 3000, playing: false });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${BASE}/views/album/?still=1&monitor=visualizer-test`);
  const toggle = page.getByRole("button", { name: "Show visualizer" });
  await page.keyboard.press("Tab");
  await toggle.click();

  const chart = page.locator("#visualizer");
  const cover = page.locator("#cover");
  await expect(chart).toBeVisible();
  await expect(chart).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(chart).toHaveCSS("background-image", "none");
  await expect(chart).toHaveCSS("box-shadow", "none");
  await expect(chart.locator(".album-band").first()).toBeVisible();
  const landscapeChart = await chart.boundingBox();
  const landscapeCover = await cover.boundingBox();
  expect(landscapeChart.x).toBeGreaterThan(landscapeCover.x + landscapeCover.width);

  await page.setViewportSize({ width: 480, height: 900 });
  await page.reload();
  await expect(chart).toBeVisible();
  const portraitChart = await chart.boundingBox();
  const portraitCover = await cover.boundingBox();
  expect(portraitChart.y).toBeGreaterThan(portraitCover.y + portraitCover.height);
  expect(portraitChart.y + portraitChart.height).toBeLessThan(900);
});

// Frame-rate check (run alone: npm run fps). HEADED Chromium: headless rAF is a
// fixed 60.0 timer and says nothing. Two 10 s runs per view, the better one is
// judged (shared, noisy machine); both are printed. Playing live in the lyric
// section of track 0. Tests run serially, one view at a time.
async function measureFps(page) {
  const stamps = await page.evaluate(() => new Promise((resolve) => {
    const t = []; const t0 = performance.now();
    const f = (n) => { t.push(n); if (n - t0 < 10000) requestAnimationFrame(f); else resolve(t); };
    requestAnimationFrame(f);
  }));
  const dts = stamps.slice(1).map((v, i) => v - stamps[i]);
  return {
    fps: (dts.length * 1000) / (stamps.at(-1) - stamps[0]),
    slow: (100 * dts.filter((d) => d > 33).length) / dts.length,
  };
}

for (const view of views) {
  test(`${view} frame rate @fps`, async ({ mock }) => {
    test.setTimeout(90_000);
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ headless: false });
    try {
      const ctx = await browser.newContext({ viewport: VIEWPORTS.landscape, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await mock.control({ track: 0, position_ms: 30000, playing: true, lyrics_status: "auto" });
      await page.goto(`${BASE}/views/${view}/`);
      await settle(page, 2000);
      const runs = [await measureFps(page), await measureFps(page)];
      const best = runs.reduce((a, b) => (b.fps - b.slow > a.fps - a.slow ? b : a));
      console.log(`FPS ${view}: ` + runs.map((r, i) => `run${i + 1} ${r.fps.toFixed(1)} fps ${r.slow.toFixed(2)}% >33ms`).join(" | "));
      expect(best.fps, `${view} avg fps (best of 2)`).toBeGreaterThanOrEqual(55);
      expect(best.slow, `${view} % slow frames (best of 2)`).toBeLessThanOrEqual(1);
    } finally {
      await browser.close();
    }
  });
}

test("at least one view exists", () => {
  expect(views.length).toBeGreaterThan(0);
});

test("Karaoke switch stays in the look panel and resets after a failed start", async ({ page, mock }) => {
  await mock.control({ track: 0, playing: false, position_ms: 12500 });
  let route;
  const requests = [];
  await page.routeWebSocket((url) => url.pathname === "/ws", (ws) => {
    route = ws;
    const server = ws.connectToServer();
    ws.onMessage((data) => {
      const msg = JSON.parse(data);
      if (msg.type === "set_karaoke") {
        requests.push(msg);
        ws.send(JSON.stringify({ v: 1, type: "karaoke", available: true, enabled: false,
          state: "error", reason: "Allow Afterglow Karaoke in System Settings." }));
      } else server.send(data);
    });
  });
  await page.setViewportSize({ width: 840, height: 680 });
  await page.goto(`${BASE}/views/album/?still=1`);
  await page.mouse.move(420, 600);
  await page.locator(".ag-qp-gear").click();
  const karaoke = page.getByRole("switch", { name: "Karaoke" });
  await expect(karaoke).toHaveCount(0);
  await expect.poll(() => !!route).toBe(true);
  route.send(JSON.stringify({ v: 1, type: "karaoke", available: true, enabled: false, state: "off" }));
  await expect(karaoke).toBeVisible();
  await expect(karaoke).not.toBeChecked();
  await karaoke.click();
  await expect(page.getByText("Allow Afterglow Karaoke in System Settings.")).toBeVisible();
  await expect(karaoke).not.toBeChecked();
  expect(requests).toEqual([{ v: 1, type: "set_karaoke", enabled: true }]);
  await expect(page.locator(".ag-karaoke")).toHaveCount(0);
});

// "Show full line" (lyrics_full_line): the whole line is there, gray, from its first word.
for (const view of ["bubbles", "cascade", "constellation", "eclipse", "liquid", "neon", "notifications", "ribbon"]) {
  test(`${view} shows the full line in gray ahead of the song`, async ({ page, mock }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await mock.control({ lyrics_full_line: true });
    try {
      await showScenario(mock, page, view, "motion-word-150");
      await expect(page).toHaveScreenshot(`${view}-full-line.png`);
    } finally {
      await mock.control({ lyrics_full_line: false });
    }
  });
}
