// Headed-browser measurement building blocks (views and soak modes).
import { MB, frameStats, procSnapshot, sleep, systemCpuMeter, traceFrameCounts } from "./common.mjs";

// Playwright adds flags that stop Chromium from throttling background pages and
// occluded windows; for a hidden-page test they must be removed.
const NO_THROTTLE_FLAGS = [
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
];

// channel: e.g. "msedge" (the installed Edge) when Playwright's own Chromium can't run here.
// dpr: device pixel ratio (2 = a Retina Mac screen: four times the pixels to draw).
export async function launchBrowser(channel, dpr = 1) {
  // Loaded here, not at the top: the pure helpers the tests import must not need Playwright,
  // which only the measuring machine installs (CI does not).
  const { chromium } = await import("playwright");
  return chromium.launch({
    headless: false,
    channel: channel || undefined,
    ignoreDefaultArgs: NO_THROTTLE_FLAGS,
    args: ["--window-position=0,0", `--force-device-scale-factor=${dpr}`, "--autoplay-policy=no-user-gesture-required"],
  });
}

// Open `url` in a fresh context, in a full-screen window on the primary monitor
// (the page then sees exactly 2560x1440 at devicePixelRatio 1).
export async function openPage(browser, url) {
  const ctx = await browser.newContext({ viewport: null });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
  await cdp.send("Performance.enable");
  await page.goto(url, { waitUntil: "load" });
  return { ctx, page, cdp, windowId };
}

export async function pageMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  const { nodes } = await cdp.send("Memory.getDOMCounters");
  return { ...m, domNodes: nodes };
}

export async function processInfo(bcdp) {
  const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo");
  return processInfo; // [{ type, id, cpuTime (s) }]
}

const sumType = (list, type) => list.filter((p) => p.type === type).reduce((s, p) => s + p.cpuTime, 0);

// Phase A: `seconds` of CDP counters, nothing injected into the page.
// Returns per-second rates; process times are % of one core.
export async function phaseA({ page, cdp, bcdp, seconds }) {
  const sys = systemCpuMeter();
  const m0 = await pageMetrics(cdp);
  const p0 = await processInfo(bcdp);
  const w0 = process.hrtime.bigint();
  await sleep(seconds * 1000);
  const m1 = await pageMetrics(cdp);
  const p1 = await processInfo(bcdp);
  const wall = Number(process.hrtime.bigint() - w0) / 1e9;
  const dm = (k) => (m1[k] - m0[k]) / (m1.Timestamp - m0.Timestamp); // per second of page time
  const cpu = (type) => (100 * (sumType(p1, type) - sumType(p0, type))) / wall;
  const rendererPids = p1.filter((p) => p.type === "renderer").map((p) => p.id);
  const mem = procSnapshot(rendererPids);
  const canvases = await page.evaluate(() => document.querySelectorAll("canvas").length).catch(() => NaN);
  const state = await page.evaluate(() => document.visibilityState).catch(() => "?");
  return {
    seconds: +wall.toFixed(2),
    mainBusyPct: 100 * dm("TaskDuration"),
    mainThreadCpuPct: 100 * dm("ThreadTime"),
    scriptPct: 100 * dm("ScriptDuration"),
    layoutPct: 100 * dm("LayoutDuration"),
    stylePct: 100 * dm("RecalcStyleDuration"),
    layoutsPerSec: dm("LayoutCount"),
    stylesPerSec: dm("RecalcStyleCount"),
    rendererCpuPct: cpu("renderer"),
    gpuCpuPct: cpu("GPU"),
    browserCpuPct: cpu("browser"),
    rendererProcs: rendererPids.length,
    rendererPrivateMB: MB(mem.reduce((s, p) => s + p.priv, 0)),
    rendererWorkingSetMB: MB(mem.reduce((s, p) => s + p.ws, 0)),
    jsHeapMB: MB(m1.JSHeapUsedSize),
    domNodes: m1.domNodes,
    canvases,
    visibility: state,
    systemCpuPct: sys(),
  };
}

// Phase B: frames. A tiny requestAnimationFrame recorder in the page (frame rate seen by the page)
// plus a Chromium trace (frames the page's compositor really submitted to the GPU process).
export async function installRecorder(page) {
  await page.evaluate(() => {
    const P = (window.__perfRaf = { ts: [], stop: false });
    const tick = (t) => { if (P.stop) return; P.ts.push(t); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
}
export async function readRecorder(page) {
  return page.evaluate(() => { window.__perfRaf.stop = true; return window.__perfRaf.ts; });
}

export async function startTrace(bcdp) {
  const events = [];
  const onData = (d) => events.push(...d.value);
  bcdp.on("Tracing.dataCollected", onData);
  await bcdp.send("Tracing.start", {
    traceConfig: { includedCategories: ["cc", "viz", "benchmark", "disabled-by-default-devtools.timeline.frame"], recordMode: "recordUntilFull" },
    transferMode: "ReportEvents",
  });
  return { events, onData };
}
export async function stopTrace(bcdp, t) {
  const done = new Promise((r) => bcdp.once("Tracing.tracingComplete", r));
  await bcdp.send("Tracing.end");
  await done;
  bcdp.off("Tracing.dataCollected", t.onData);
  return t.events;
}

export async function phaseB({ page, bcdp, seconds }) {
  await installRecorder(page);
  const trace = await startTrace(bcdp);
  const rendererPids = (await processInfo(bcdp)).filter((p) => p.type === "renderer").map((p) => p.id);
  const w0 = process.hrtime.bigint();
  await sleep(seconds * 1000);
  const wall = Number(process.hrtime.bigint() - w0) / 1e9;
  const ts = await readRecorder(page);
  const events = await stopTrace(bcdp, trace);
  const { submitted } = traceFrameCounts(events);
  const best = Math.max(0, ...rendererPids.map((p) => submitted[p] || 0));
  return {
    seconds: +wall.toFixed(2),
    ...frameStats(ts, wall),
    paintedPerSec: best / wall,   // compositor frames submitted by the busiest renderer
  };
}
