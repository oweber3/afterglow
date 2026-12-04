// npm run multi: several screens at once. One view window per "screen" (default
// bubbles, kinetic, album) plus a glow page per screen, all animating together
// in one headed Chromium (each window its own renderer process, as in Electron),
// optionally with CPU throttling to act like a weaker machine.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MB, Mock, killTree, ROOT, envInfo, frameStats, log, outPath, percentile, portFree, printTable, procSnapshot, saveJson, sleep, systemCpuMeter } from "../lib/common.mjs";
// Playwright (and measure.mjs, which loads it) are imported when run() needs them, so the
// cleanup can be tested without a browser (tests/test_perf_multi.mjs).

const GLOW_ORIGIN = "http://glow.test";
const GLOW_DIR = path.join(ROOT, "electron", "overlay", "renderer");
const TYPES = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css" };

// The glow page gets its messages from Electron's preload (window.afterglowOverlay).
// In a browser this stand-in connects to the mock and forwards what overlay/index.js forwards.
const glowBridge = (wsUrl) => `
  window.afterglowOverlay = {
    onMessage(fn) {
      const open = () => {
        const ws = new WebSocket(${JSON.stringify(wsUrl)});
        const st = { track: null, playback: null, settings: {} };
        let ready = false;
        ws.onmessage = (ev) => {
          let m; try { m = JSON.parse(ev.data); } catch { return; }
          if (m.type === "track") st.track = m.track || null;
          if (m.type === "playback") st.playback = m;
          if (m.type === "settings") st.settings = { ...st.settings, ...m };
          if (!ready && st.track && st.playback) { ready = true; fn({ type: "snapshot", ...st, connected: true }); return; }
          if (ready && ["track", "playback", "settings", "audio"].includes(m.type)) fn(m);
        };
      };
      open();
    },
    ready() {},
  };`;

const COLUMNS = [
  { h: "window", k: "name" },
  { h: "main busy%", k: "mainBusyPct" },
  { h: "script%", k: "scriptPct" },
  { h: "style+layout%", k: (r) => r.stylePct + r.layoutPct },
  { h: "rAF/s", k: "rafPerSec", d: 0 },
  { h: "frames >33ms", k: "over33", d: 0 },
  { h: ">33ms /min", k: "over33PerMin", d: 1 },
  { h: "longest ms", k: "longestMs", d: 0 },
  { h: "p99 ms", k: "intervalP99Ms", d: 1 },
  { h: "heap MB", k: "jsHeapMB" },
];
const TOTAL_COLUMNS = [
  { h: "run", k: "name" },
  { h: "renderers%", k: "rendererCpuPct" },
  { h: "GPU%", k: "gpuCpuPct" },
  { h: "browser%", k: "browserCpuPct" },
  { h: "total%", k: (r) => r.rendererCpuPct + r.gpuCpuPct + r.browserCpuPct },
  { h: "rend. private MB", k: "rendererPrivateMB", d: 0 },
  { h: "sys CPU%", k: "systemCpuPct" },
  { h: "GPU 3D%", k: "gpu3dPct" },
  { h: "GPU 3D max%", k: "gpu3dMaxPct" },
];

// Whole-machine 3D engine use (% of the GPU, Windows performance counters), one value a second.
function gpuMeter() {
  const ps = "while ($true) { $s = (Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples;" +
    " [Console]::Out.WriteLine((($s | Measure-Object CookedValue -Sum).Sum)); [Console]::Out.Flush() }";
  const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: ["ignore", "pipe", "ignore"] });
  const vals = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) { const v = Number(l.trim().replace(",", ".")); if (l.trim() && Number.isFinite(v)) vals.push(v); }
  });
  let on = true;
  return {
    reset: () => { vals.length = 0; },
    stop: () => { if (on) { on = false; killTree(child.pid); } return vals.slice(); },
  };
}

// Whatever still listens on `port` (Windows): the mock's server, if killing its process tree
// left it running.
function killPortListeners(port) {
  if (process.platform !== "win32") return;
  const ps = `Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  for (const pid of String(r.stdout || "").split(/\s+/).map(Number).filter((n) => n > 0)) killTree(pid);
}

// Stops the mock this run started (never one that was already on the port: Mock.start refuses
// those without spawning): its process tree, then anything left listening on its port.
async function stopMock(mock, port) {
  if (!mock.proc) return;
  await mock.stop();
  if (!(await portFree(port))) killPortListeners(port);
}

const sumType = (list, type) => list.filter((p) => p.type === type).reduce((s, p) => s + p.cpuTime, 0);

async function openWindow(browser, { url, x, y, w, h, glow, wsUrl, throttle }) {
  const ctx = await browser.newContext({ viewport: null, bypassCSP: !!glow });
  if (glow) {
    await ctx.route(`${GLOW_ORIGIN}/**`, (route) => {
      const rel = new URL(route.request().url()).pathname.replace(/^\/+/, "") || "index.html";
      const file = path.join(GLOW_DIR, rel);
      if (!file.startsWith(GLOW_DIR)) return route.fulfill({ status: 403 });
      try { route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: readFileSync(file) }); }
      catch { route.fulfill({ status: 404 }); }
    });
    await ctx.addInitScript(glowBridge(wsUrl));
  }
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: x, top: y, width: w, height: h } });
  await cdp.send("Performance.enable");
  if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  await page.goto(url, { waitUntil: "load" });
  return { ctx, page, cdp };
}

// deps: stand-ins for tests (Mock, launch, gpuMeter, processInfo, pageMetrics, sleep).
export async function run(args, deps = {}) {
  const views = String(args.views && args.views !== true ? args.views : "bubbles,kinetic,album").split(",").map((s) => s.trim()).filter(Boolean);
  const glow = args["no-glow"] ? false : true;
  const throttle = Number(args.throttle ?? 4) || 1;
  const seconds = Number(args.seconds) || 30;
  const settle = args.settle === undefined ? 4 : Number(args.settle);
  const [w, h] = String(args.size || "1707x1067").split("x").map(Number);
  const query = args["fps-cap"] && args["fps-cap"] !== true ? "?" + String(args["fps-cap"]).replace(/^\?/, "") : "";
  const label = args.label && args.label !== true ? String(args.label) : `${views.join("+")}${glow ? " +glow" : ""} cpu/${throttle}`;
  const port = Number(args.port) || 8950;
  const dpr = Number(args.dpr) || 1; // 2: like a Retina screen (four times the pixels)
  const base = `http://127.0.0.1:${port}`;
  const channel = args.channel && args.channel !== true ? String(args.channel) : undefined; // e.g. msedge
  const nap = deps.sleep || sleep;
  const measure = deps.pageMetrics && deps.processInfo ? null : await import("../lib/measure.mjs");
  const pageMetrics = deps.pageMetrics || measure.pageMetrics;
  const processInfo = deps.processInfo || measure.processInfo;
  const launch = deps.launch || (async (o) => (await import("playwright")).chromium.launch(o));
  // One cleanup scope for everything this run starts (mock, browser, GPU sampler): each is
  // stopped on success and on any error, whatever step failed.
  const mock = new (deps.Mock || Mock)(port, ["--track", "1", "--position", "31000"]);
  let browser = null;
  let gpu = null;
  const wins = [];
  try {
    await mock.start();
    // Playwright's own flags keep occluded windows rendering: the windows overlap
    // on one monitor here, but each stands for a screen of its own.
    browser = await launch({
      headless: false,
      channel,
      args: [`--force-device-scale-factor=${dpr}`, "--autoplay-policy=no-user-gesture-required",
        // Chromium's Local Network Access check blocks the glow page (http://glow.test)
        // from reaching the mock on ws://127.0.0.1, leaving it blank and measured as free.
        "--disable-features=LocalNetworkAccessChecks"],
    });
    await mock.reposition();
    if (args.paused) await mock.control({ playing: false });
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      wins.push({ name: v, ...(await openWindow(browser, { url: `${base}/views/${v}/${query}`, x: 0, y: 0, w, h, throttle })) });
      if (glow) {
        const q = new URLSearchParams(query.slice(1));
        const gurl = `${GLOW_ORIGIN}/index.html${q.toString() ? "?" + q : ""}`;
        wins.push({ name: `glow ${i + 1}`, ...(await openWindow(browser, { url: gurl, x: 0, y: 0, w, h, glow: true, wsUrl: `ws://127.0.0.1:${port}/ws`, throttle })) });
      }
    }
    await nap(settle * 1000);
    const bcdp = await browser.newBrowserCDPSession();
    log(`${label}: measuring ${seconds}s (${wins.length} windows)`);
    gpu = (deps.gpuMeter || gpuMeter)();
    await nap(2500); // the counter's first samples cover start-up
    gpu.reset();
    const sys = systemCpuMeter();
    const m0 = await Promise.all(wins.map((x) => pageMetrics(x.cdp)));
    const p0 = await processInfo(bcdp);
    await Promise.all(wins.map((x) => x.page.evaluate(() => {
      const P = (window.__perfRaf = { ts: [], stop: false });
      const tick = (t) => { if (P.stop) return; P.ts.push(t); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    })));
    const w0 = process.hrtime.bigint();
    await nap(seconds * 1000);
    const wall = Number(process.hrtime.bigint() - w0) / 1e9;
    const tss = await Promise.all(wins.map((x) => x.page.evaluate(() => { window.__perfRaf.stop = true; return window.__perfRaf.ts; })));
    const gpuVals = gpu.stop();
    gpu = null;
    const m1 = await Promise.all(wins.map((x) => pageMetrics(x.cdp)));
    const p1 = await processInfo(bcdp);
    const cpu = (type) => (100 * (sumType(p1, type) - sumType(p0, type))) / wall;
    const rendererPids = p1.filter((p) => p.type === "renderer").map((p) => p.id);
    const mem = procSnapshot(rendererPids);
    const rows = wins.map((x, i) => {
      const a = m0[i], b = m1[i];
      const dm = (k) => (b[k] - a[k]) / (b.Timestamp - a.Timestamp);
      const ts = tss[i];
      const dts = ts.slice(1).map((t, j) => t - ts[j]);
      const over33 = dts.filter((d) => d > 33.4).length;
      return {
        name: x.name,
        mainBusyPct: 100 * dm("TaskDuration"),
        scriptPct: 100 * dm("ScriptDuration"),
        stylePct: 100 * dm("RecalcStyleDuration"),
        layoutPct: 100 * dm("LayoutDuration"),
        ...frameStats(ts, wall),
        over33,
        over33PerMin: (over33 * 60) / wall,
        longestMs: dts.length ? Math.max(...dts) : NaN,
        intervalP99Ms: percentile(dts, 0.99),
        jsHeapMB: MB(b.JSHeapUsedSize),
        domNodes: b.domNodes,
      };
    });
    const total = {
      name: label,
      rendererCpuPct: cpu("renderer"),
      gpuCpuPct: cpu("GPU"),
      browserCpuPct: cpu("browser"),
      rendererPrivateMB: MB(mem.reduce((s, p) => s + p.priv, 0)),
      systemCpuPct: sys(),
      gpu3dPct: gpuVals.length ? gpuVals.reduce((a, b) => a + b, 0) / gpuVals.length : NaN,
      gpu3dMaxPct: gpuVals.length ? Math.max(...gpuVals) : NaN,
    };
    printTable(`multi: ${label}, ${seconds}s, ${w}x${h} per window at dpr ${dpr} (per window)`, COLUMNS, rows);
    printTable("multi: whole browser", TOTAL_COLUMNS, [total]);
    const file = outPath(args, "multi");
    saveJson(file, { mode: "multi", env: envInfo(), options: { views, glow, throttle, seconds, size: [w, h], dpr, query, channel }, rows, total });
    log(`saved ${file}`);
  } finally {
    if (gpu) gpu.stop();
    if (browser) await browser.close().catch(() => {});
    await stopMock(mock, port);
  }
}
