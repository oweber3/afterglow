// npm run startup: how long the desktop app takes to start, and to open its settings window.
// Each run starts Electron from this checkout (full screen, DevTools on 9300) and times, from the
// moment it was spawned: the backend's feed connecting (main-process log), the first view window's
// first paint, and its first lyric/line on screen ("view ready": the page's load event plus first
// contentful paint, whichever is later). Then it asks a view page for the settings window and times
// its first paint, its snapshot arriving (the logo gets its picture) and the live preview showing.
// --runs N (default 3; the first is a cold start for the disk cache, the rest warm),
// --view NAME: after start-up, switch the screens to that view (as the settings window would) and
// open settings over it; then the settings page is scrolled with the mouse wheel and its frame
// intervals are timed (scroll smoothness),
// --real: the real backend (python -m afterglow) on port 8904 with a temp config.json and a temp
// LOCALAPPDATA (your settings and caches are never used) instead of the mock on 8902.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { ROOT, descendants, electronRunning, envInfo, killTree, log, mean, outPath, portFree, printTable, saveJson, sleep } from "../lib/common.mjs";

const CDP_PORT = 9300;
// set up already, no update checks: a plain start straight into full screen
const DESKTOP = { setup_done: true, intro_seen: true, auto_update: false };
const ED = path.join(ROOT, "electron");

async function targets() {
  try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); } catch { return []; }
}

// Epoch ms of the page's first contentful paint and of its load event end (null until there).
const PAINT = `(() => {
  const fcp = performance.getEntriesByName("first-contentful-paint")[0];
  const nav = performance.getEntriesByType("navigation")[0];
  return { fcp: fcp ? performance.timeOrigin + fcp.startTime : null,
    load: nav && nav.loadEventEnd > 0 ? performance.timeOrigin + nav.loadEventEnd : null,
    origin: performance.timeOrigin };
})()`;

async function pageFor(browser, re) {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (re.test(p.url())) return p;
  return null;
}

async function waitFor(fn, ms, step = 25) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
}

// Private memory (MB) of the app's process tree: the Electron processes (also by --type: main,
// gpu-process, renderer, utility), and the Python backend.
function memory(root) {
  const pids = new Set(descendants(root));
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.Name)`t$($_.PrivatePageCount)`t$($_.CommandLine)\" }"], { encoding: "utf8" });
  const out = { electronMB: 0, electronProcs: 0, backendMB: 0, byType: {} };
  for (const l of (r.stdout || "").split(/\r?\n/)) {
    const [pid, name, bytes, cmd = ""] = l.split("\t");
    if (!pids.has(Number(pid))) continue;
    const mb = Number(bytes) / 2 ** 20;
    if (/^electron/i.test(name)) {
      out.electronMB += mb; out.electronProcs++;
      const type = (cmd.match(/--type=([\w-]+)/) || [, "main"])[1];
      out.byType[type] = (out.byType[type] || 0) + mb;
    } else if (/^python/i.test(name)) out.backendMB += mb;
  }
  return out;
}
// Switch every screen the backend reports to `view` (set_settings over the feed).
async function showView(port, view) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    const ids = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no monitors message")), 10000);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === "monitors") { clearTimeout(timer); resolve(m.monitors.map((x) => x.id)); }
      };
    });
    ws.send(JSON.stringify({ v: 1, type: "set_settings", settings: { monitors: Object.fromEntries(ids.map((id) => [id, { view }])) } }));
    await sleep(300);
  } finally { ws.close(); }
}

// Scroll the settings page down and up with the mouse wheel; frame intervals while it scrolls.
async function scrollSmoothness(page) {
  await page.evaluate(() => { window.__iv = []; let last = 0; const tick = (t) => { if (last) window.__iv.push(t - last); last = t; window.__raf = requestAnimationFrame(tick); }; window.__raf = requestAnimationFrame(tick); });
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.mouse.move(width / 2, height / 2);
  for (const dy of [...Array(12).fill(240), ...Array(12).fill(-240)]) { await page.mouse.wheel(0, dy); await sleep(80); }
  await sleep(300);
  const iv = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__iv; });
  const s = iv.slice().sort((a, b) => a - b);
  return { frames: iv.length, p95: s[Math.floor(s.length * 0.95)] ?? NaN, longest: s[s.length - 1] ?? NaN, over33: iv.filter((x) => x > 33.4).length };
}

async function oneRun({ real, port, n, view: wantView }) {
  const exe = createRequire(path.join(ED, "package.json"))("electron");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterglow-startup-"));
  const env = { ...process.env, AFTERGLOW_PORT: String(port), AFTERGLOW_START: "fullscreen", AFTERGLOW_QUIT_AFTER_MS: "90000" };
  if (real) {
    const cfg = path.join(tmp, "config.json");
    writeFileSync(cfg, JSON.stringify({ port, desktop_app: DESKTOP }));
    Object.assign(env, { AFTERGLOW_CONFIG: cfg, LOCALAPPDATA: tmp });
  } else {
    Object.assign(env, { AFTERGLOW_MOCK: "1", AFTERGLOW_APP_STATE: path.join(tmp, "app-state.json") });
    writeFileSync(env.AFTERGLOW_APP_STATE, JSON.stringify({ desktop_app: DESKTOP }));
  }
  const t0 = Date.now();
  const proc = spawn(exe, [`--remote-debugging-port=${CDP_PORT}`, "."], { cwd: ED, stdio: ["ignore", "pipe", "pipe"], env });
  let exited = false;
  proc.once("exit", () => { exited = true; });
  const lines = [];
  let feedAt = null;
  const onOut = (d) => {
    for (const l of String(d).split(/\r?\n/)) {
      if (!l.trim()) continue;
      lines.push(l.trim());
      if (feedAt === null && /feed connected/.test(l)) feedAt = Date.now();
    }
  };
  proc.stdout.on("data", onOut); proc.stderr.on("data", onOut);
  const row = { name: `${real ? "real" : "mock"} #${n}` };
  let browser = null;
  try {
    // the first view window's target, then its paint times
    const t = await waitFor(async () => (await targets()).find((x) => x.type === "page" && /\/views\/[^/]+\//.test(x.url)), 60000, 50);
    if (!t) throw new Error("no view window within 60 s:\n" + lines.slice(-10).join("\n"));
    row.view = (t.url.match(/\/views\/([^/]+)\//) || [])[1];
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const page = await waitFor(() => pageFor(browser, /\/views\/[^/]+\//), 10000);
    const paint = await waitFor(async () => { const p = await page.evaluate(PAINT); return p.fcp && p.load ? p : null; }, 30000);
    row.feedMs = feedAt ? feedAt - t0 : NaN;
    row.viewPaintMs = paint ? paint.fcp - t0 : NaN;
    row.viewReadyMs = paint ? Math.max(paint.fcp, paint.load) - t0 : NaN;
    // electron's own share: from spawn to the view page starting to load
    row.viewNavStartMs = paint ? paint.origin - t0 : NaN;
    let host = page;
    if (wantView) {
      await showView(port, wantView);
      const re = new RegExp(`/views/${wantView}/`);
      host = await waitFor(() => pageFor(browser, re), 15000, 50);
      if (!host) throw new Error(`the screen did not switch to ${wantView}`);
      row.view = wantView;
    }
    await sleep(4000); // let it settle before opening settings
    const m1 = memory(proc.pid);
    Object.assign(row, { electronMB: m1.electronMB, electronProcs: m1.electronProcs, backendMB: m1.backendMB, electronByType: m1.byType });
    log(`memory by process type (MB): ${Object.entries(m1.byType).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
    // settings: asked from the view page, as its gear button does
    const s0 = await host.evaluate(() => { const t = Date.now(); window.afterglow.openSettings(); return t; });
    const sp = await waitFor(() => pageFor(browser, /settings[\\/]renderer[\\/]index\.html/), 10000, 10);
    if (sp) {
      const spaint = await waitFor(async () => { const p = await sp.evaluate(PAINT); return p.fcp ? p : null; }, 10000, 10);
      const filled = await waitFor(() => sp.evaluate(() => (document.getElementById("logo")?.getAttribute("src") ? Date.now() : null)), 10000, 10);
      const preview = await waitFor(() => sp.evaluate(() => (document.querySelector("iframe.ready") ? Date.now() : null)), 10000, 20);
      row.settingsPaintMs = spaint ? spaint.fcp - s0 : NaN;
      row.settingsFilledMs = filled ? filled - s0 : NaN;
      row.settingsPreviewMs = preview ? preview - s0 : NaN;
      await sleep(2000);
      row.electronSettingsMB = memory(proc.pid).electronMB;
      if (wantView) {
        const sc = await scrollSmoothness(sp);
        Object.assign(row, { scrollFrames: sc.frames, scrollP95: sc.p95, scrollLongest: sc.longest, scrollOver33: sc.over33 });
      }
    }
    return row;
  } finally {
    if (browser) await browser.close().catch(() => {});
    killTree(proc.pid);
    const until = Date.now() + 15000;
    while (!exited && Date.now() < until) await sleep(250);
    await sleep(1500);
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* still in use */ }
  }
}

export async function run(args) {
  const runs = Number(args.runs) || 3;
  const real = !!args.real;
  const port = real ? 8904 : 8902;
  const view = args.view && args.view !== true ? String(args.view) : null;
  if (electronRunning() > 0) throw new Error("another Electron copy is running: close it first (single-instance lock)");
  if (!(await portFree(port)) || !(await portFree(CDP_PORT))) throw new Error(`port ${port} or ${CDP_PORT} is in use`);
  const rows = [];
  for (let i = 1; i <= runs; i++) {
    log(`start-up run ${i}/${runs} (${real ? "real backend" : "mock"})`);
    try { rows.push(await oneRun({ real, port, n: i, view })); } catch (err) { log(`run ${i} failed: ${err.message}`); rows.push({ name: `#${i} (FAILED)` }); }
  }
  const ok = rows.filter((r) => Number.isFinite(r.viewReadyMs));
  const avg = (k) => mean(ok.map((r) => r[k]).filter(Number.isFinite));
  if (ok.length > 1) rows.push({ name: "mean", feedMs: avg("feedMs"), viewNavStartMs: avg("viewNavStartMs"), viewPaintMs: avg("viewPaintMs"), viewReadyMs: avg("viewReadyMs"), settingsPaintMs: avg("settingsPaintMs"), settingsFilledMs: avg("settingsFilledMs"), settingsPreviewMs: avg("settingsPreviewMs"),
    electronMB: avg("electronMB"), electronProcs: avg("electronProcs"), electronSettingsMB: avg("electronSettingsMB"), backendMB: avg("backendMB"),
    ...(view ? { scrollFrames: avg("scrollFrames"), scrollP95: avg("scrollP95"), scrollLongest: avg("scrollLongest"), scrollOver33: avg("scrollOver33") } : {}) });
  printTable(`Start-up (ms from spawning Electron) and settings window (ms from asking for it)`, [
    { h: "run", k: "name" }, { h: "view", k: "view" },
    { h: "feed up", k: "feedMs", d: 0 }, { h: "view nav start", k: "viewNavStartMs", d: 0 },
    { h: "view 1st paint", k: "viewPaintMs", d: 0 }, { h: "view ready", k: "viewReadyMs", d: 0 },
    { h: "settings paint", k: "settingsPaintMs", d: 0 }, { h: "settings filled", k: "settingsFilledMs", d: 0 },
    { h: "settings preview", k: "settingsPreviewMs", d: 0 },
    { h: "Electron MB", k: "electronMB", d: 0 }, { h: "procs", k: "electronProcs", d: 0 },
    { h: "+settings MB", k: "electronSettingsMB", d: 0 }, { h: "backend MB", k: "backendMB", d: 0 },
    ...(view ? [{ h: "scroll frames", k: "scrollFrames", d: 0 }, { h: "scroll p95 ms", k: "scrollP95", d: 1 },
      { h: "scroll longest ms", k: "scrollLongest", d: 1 }, { h: "scroll >33ms", k: "scrollOver33", d: 0 }] : []),
  ], rows);
  saveJson(outPath(args, "startup"), { mode: "startup", date: new Date().toISOString(), env: envInfo(), options: { runs, real, port, view }, rows });
}
