// npm run views: every view in a headed, full-screen 2560x1440 Chromium, one at a time.
import { Mock, capQuery, envInfo, gpuMeter, log, outPath, pickViews, printTable, saveJson, sleep } from "../lib/common.mjs";
import { launchBrowser, openPage, phaseA, phaseB } from "../lib/measure.mjs";

export const VIEW_COLUMNS = [
  { h: "view", k: "name" },
  { h: "main busy%", k: "mainBusyPct" },
  { h: "script%", k: "scriptPct" },
  { h: "layout%", k: "layoutPct" },
  { h: "style%", k: "stylePct" },
  { h: "layouts/s", k: "layoutsPerSec", d: 0 },
  { h: "styles/s", k: "stylesPerSec", d: 0 },
  { h: "renderer%", k: "rendererCpuPct" },
  { h: "GPU%", k: "gpuCpuPct" },
  { h: "browser%", k: "browserCpuPct" },
  { h: "total%", k: (r) => r.rendererCpuPct + r.gpuCpuPct + r.browserCpuPct },
  { h: "sys CPU%", k: "systemCpuPct" },
  { h: "GPU 3D%", k: "gpu3dPct" },
];
export const FRAME_COLUMNS = [
  { h: "view", k: "name" },
  { h: "rAF/s", k: "rafPerSec", d: 0 },
  { h: "painted/s", k: "paintedPerSec", d: 0 },
  { h: "interval med ms", k: "intervalMedianMs", d: 2 },
  { h: "p95 ms", k: "intervalP95Ms", d: 2 },
  { h: ">20ms %", k: "shareOver20msPct" },
  { h: "heap MB", k: "jsHeapMB" },
  { h: "DOM nodes", k: "domNodes", d: 0 },
  { h: "canvases", k: "canvases", d: 0 },
  { h: "rend. private MB", k: "rendererPrivateMB", d: 0 },
  { h: "visible", k: "visibility" },
];

// Measure one page in an already-launched browser: A (counters) then B (frames).
export async function measureOne({ browser, name, url, seconds, settle, frameSeconds, hide }) {
  const { ctx, page, cdp, windowId } = await openPage(browser, url);
  const bcdp = await browser.newBrowserCDPSession();
  let gpu = null;
  try {
    if (hide === "tab") {
      const other = await ctx.newPage();
      await other.goto("about:blank");
      await other.bringToFront();
    } else if (hide === "minimized") {
      await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
    }
    await sleep(settle * 1000);
    log(`${name}: measuring ${seconds}s + ${frameSeconds}s`);
    // Whole-machine GPU 3D use while the counters run (compare with the blank-page row).
    gpu = gpuMeter();
    await sleep(2500); // the counter's first samples cover start-up
    gpu.reset();
    const a = await phaseA({ page, cdp, bcdp, seconds });
    const gv = gpu.stop();
    gpu = null;
    const b = await phaseB({ page, bcdp, seconds: frameSeconds });
    return { name, url, ...a, ...b, gpu3dPct: gv.length ? gv.reduce((s, x) => s + x, 0) / gv.length : NaN };
  } finally {
    if (gpu) gpu.stop();
    await bcdp.detach().catch(() => {});
    await ctx.close().catch(() => {});
  }
}

export const QUALITIES = ["full", "balanced"];

// --quality full|balanced, or null when the flag is absent. Anything else is refused, so a
// typo cannot quietly measure the setting's own level twice.
export function qualityArg(args) {
  const raw = args.quality;
  if (raw === undefined) return null;
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!QUALITIES.includes(v)) {
    throw new Error(`--quality needs "full" or "balanced"${raw === true ? "" : `, not "${raw}"`}`);
  }
  return v;
}

// The query every view page is opened with: --fps-cap, --bg and --quality together
// (--bg art|cover|color|black is a view's own ?bg=; --quality is its ?quality=, see
// web/shared/quality.js). Pure, so the URLs can be checked without a browser
// (tests/test_perf_views.mjs).
export function viewQuery(args) {
  const params = new URLSearchParams(capQuery(args).slice(1));
  if (args.bg && args.bg !== true) params.set("bg", String(args.bg));
  const quality = qualityArg(args);
  if (quality) params.set("quality", quality);
  return params.toString() ? `?${params}` : "";
}

export async function run(args) {
  const views = pickViews(args);
  const seconds = Number(args.seconds) || 20;
  const settle = args.settle === undefined ? 3 : Number(args.settle);
  const frameSeconds = Number(args["frame-seconds"]) || 10;
  // --motion: the mock's tracks carry its test motion-artwork video (needs ffmpeg on PATH);
  // --paused: measure the paused look instead of playing. The query is built (and --quality
  // checked) before the mock or the browser starts.
  const query = viewQuery(args);
  const paused = !!args.paused;
  const port = Number(args.port) || 8900;
  const base = `http://127.0.0.1:${port}`;
  const mock = new Mock(port, ["--track", "1", "--position", "31000", ...(args.motion ? ["--motion"] : [])]);
  await mock.start();
  const rows = [];
  try {
    // A fresh browser per measurement: clean processes, nothing left from the previous view.
    const one = async (name, url, hide) => {
      await mock.reposition();
      if (paused) await mock.control({ playing: false });
      const browser = await launchBrowser(args.channel && args.channel !== true ? String(args.channel) : undefined, Number(args.dpr) || 1);
      try { rows.push(await measureOne({ browser, name, url, seconds, settle, frameSeconds, hide })); }
      catch (err) { log(`${name} failed: ${err.message}`); rows.push({ name: `${name} (FAILED)` }); }
      finally { await browser.close().catch(() => {}); }
    };
    if (!args["no-baseline"] && !args.views) {
      await mock.reposition();
      const browser = await launchBrowser(args.channel && args.channel !== true ? String(args.channel) : undefined, Number(args.dpr) || 1);
      try { rows.push(await measureOne({ browser, name: "(blank page)", url: "about:blank", seconds, settle: 1, frameSeconds: 4 })); }
      finally { await browser.close().catch(() => {}); }
    }
    for (const v of views) await one(v, `${base}/views/${v}/${query}`);
    if (views.includes("kinetic") && !args["no-hidden"]) {
      await one("kinetic (hidden tab)", `${base}/views/kinetic/${query}`, "tab");
      await one("kinetic (minimized)", `${base}/views/kinetic/${query}`, "minimized");
    }
  } finally {
    await mock.stop();
  }
  const title = `Views, headed Chromium full screen, ${paused ? "paused" : "playing"}${args.motion ? ", motion artwork" : ""}, ${seconds}s counters + ${frameSeconds}s frames, dpr ${Number(args.dpr) || 1}${query ? `, URL ${query}` : ""}`;
  printTable(`${title}\nCPU: % of ONE core per second (main busy = time the page's main thread ran tasks)`, VIEW_COLUMNS, rows);
  printTable("Frames and memory (painted = compositor frames the page submitted to the GPU)", FRAME_COLUMNS, rows);
  saveJson(outPath(args, "views"), { mode: "views", date: new Date().toISOString(), env: envInfo(), options: { views, seconds, settle, frameSeconds, query, dpr: Number(args.dpr) || 1 }, rows });
}
