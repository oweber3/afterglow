// npm run soak: each view for N minutes while the mock plays through track changes.
import { MB, Mock, capQuery, envInfo, log, outPath, pickViews, printTable, procSnapshot, saveJson, sleep, slope } from "../lib/common.mjs";
import { launchBrowser, openPage, pageMetrics, processInfo } from "../lib/measure.mjs";

async function sample(cdp, bcdp, t0) {
  await cdp.send("HeapProfiler.collectGarbage").catch(() => {}); // so the heap shows what is retained, not garbage
  const m = await pageMetrics(cdp);
  const rend = (await processInfo(bcdp)).filter((p) => p.type === "renderer").map((p) => p.id);
  const mem = procSnapshot(rend);
  return {
    tSec: Math.round((Date.now() - t0) / 1000),
    jsHeapMB: MB(m.JSHeapUsedSize),
    domNodes: m.domNodes,
    listeners: m.JSEventListeners,
    rendererPrivateMB: MB(mem.reduce((s, p) => s + p.priv, 0)),
  };
}

export async function run(args) {
  const views = pickViews(args);
  const minutes = Number(args.minutes) || 5;
  const every = Number(args["sample-seconds"]) || 30;
  const query = capQuery(args);
  const port = 8900;
  const mock = new Mock(port, ["--track", "0"]);
  await mock.start();
  const rows = [];
  try {
    for (const v of views) {
      const browser = await launchBrowser(args.channel && args.channel !== true ? String(args.channel) : undefined);
      try {
        const { ctx, cdp } = await openPage(browser, `http://127.0.0.1:${port}/views/${v}/${query}`);
        const bcdp = await browser.newBrowserCDPSession();
        await mock.restart();
        await sleep(3000);
        log(`${v}: soak ${minutes} min, sample every ${every}s`);
        const t0 = Date.now();
        const samples = [await sample(cdp, bcdp, t0)];
        const end = t0 + minutes * 60000;
        while (Date.now() + every * 1000 <= end + 500) {
          await sleep(every * 1000);
          samples.push(await sample(cdp, bcdp, t0));
        }
        const xs = samples.map((s) => s.tSec / 60);
        const first = samples[0], last = samples[samples.length - 1];
        const st = await fetch(`http://127.0.0.1:${port}/mock/state`).then((r) => r.json()).catch(() => ({}));
        rows.push({
          name: v, minutes, samples,
          heapStart: first.jsHeapMB, heapEnd: last.jsHeapMB, heapSlopePerMin: slope(xs, samples.map((s) => s.jsHeapMB)),
          nodesStart: first.domNodes, nodesEnd: last.domNodes, nodesSlopePerMin: slope(xs, samples.map((s) => s.domNodes)),
          memStart: first.rendererPrivateMB, memEnd: last.rendererPrivateMB, memSlopePerMin: slope(xs, samples.map((s) => s.rendererPrivateMB)),
          mockTrackAtEnd: st.track,
        });
        await bcdp.detach().catch(() => {});
        await ctx.close().catch(() => {});
      } finally { await browser.close().catch(() => {}); }
    }
  } finally {
    await mock.stop();
  }
  printTable(`Soak: ${minutes} min per view, sampled every ${every}s (heap after a forced garbage collection; slope = least squares per minute)`, [
    { h: "view", k: "name" },
    { h: "samples", k: (r) => r.samples.length, d: 0 },
    { h: "heap start MB", k: "heapStart" }, { h: "heap end MB", k: "heapEnd" }, { h: "heap MB/min", k: "heapSlopePerMin", d: 2 },
    { h: "DOM start", k: "nodesStart", d: 0 }, { h: "DOM end", k: "nodesEnd", d: 0 }, { h: "DOM/min", k: "nodesSlopePerMin", d: 1 },
    { h: "mem start MB", k: "memStart" }, { h: "mem end MB", k: "memEnd" }, { h: "mem MB/min", k: "memSlopePerMin", d: 2 },
  ], rows);
  console.log("mem = private bytes summed over the browser's renderer processes");
  saveJson(outPath(args, "soak"), { mode: "soak", date: new Date().toISOString(), env: envInfo(), options: { views, minutes, every, query }, rows });
}
