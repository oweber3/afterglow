// npm run views: every view in a headed, full-screen 2560x1440 Chromium, one at a time.
import { Mock, capQuery, envInfo, log, outPath, pickViews, printTable, saveJson, sleep } from "../lib/common.mjs";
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
    const a = await phaseA({ page, cdp, bcdp, seconds });
    const b = await phaseB({ page, bcdp, seconds: frameSeconds });
    return { name, url, ...a, ...b };
  } finally {
    await bcdp.detach().catch(() => {});
    await ctx.close().catch(() => {});
  }
}

export async function run(args) {
  const views = pickViews(args);
  const seconds = Number(args.seconds) || 20;
  const settle = args.settle === undefined ? 3 : Number(args.settle);
  const frameSeconds = Number(args["frame-seconds"]) || 10;
  const query = capQuery(args);
  const port = 8900;
  const base = `http://127.0.0.1:${port}`;
  const mock = new Mock(port, ["--track", "1", "--position", "31000"]);
  await mock.start();
  const rows = [];
  try {
    // A fresh browser per measurement: clean processes, nothing left from the previous view.
    const one = async (name, url, hide) => {
      await mock.reposition();
      const browser = await launchBrowser();
      try { rows.push(await measureOne({ browser, name, url, seconds, settle, frameSeconds, hide })); }
      catch (err) { log(`${name} failed: ${err.message}`); rows.push({ name: `${name} (FAILED)` }); }
      finally { await browser.close().catch(() => {}); }
    };
    if (!args["no-baseline"] && !args.views) {
      await mock.reposition();
      const browser = await launchBrowser();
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
  const title = `Views, headed Chromium 2560x1440, ${seconds}s counters + ${frameSeconds}s frames${query ? `, URL ${query}` : ""}`;
  printTable(`${title}\nCPU: % of ONE core per second (main busy = time the page's main thread ran tasks)`, VIEW_COLUMNS, rows);
  printTable("Frames and memory (painted = compositor frames the page submitted to the GPU)", FRAME_COLUMNS, rows);
  saveJson(outPath(args, "views"), { mode: "views", date: new Date().toISOString(), env: envInfo(), options: { views, seconds, settle, frameSeconds, query }, rows });
}
