// npm run app: the real Electron app (windows, overlay, settings) against the mock on port 8902.
// Chrome DevTools Protocol on 9300 (pages) and the Node inspector on 9301 (main process: process list,
// window-to-process map, tracing). No Playwright _electron (it would pick random debug ports).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";
import { startTrace, stopTrace } from "../lib/measure.mjs";
import {
  ROOT, electronRunning, envInfo, frameStats, killTree, log, outPath, portFree, printTable, saveJson, sleep,
  systemCpuMeter, traceFrameCounts,
} from "../lib/common.mjs";

const CDP_PORT = 9300, INSPECT_PORT = 9301, MOCK_PORT = 8902;
const ED = path.join(ROOT, "electron");
const QUIT_AFTER_MS = 180000;

// ---------- Node inspector client (main process) ----------
async function inspector() {
  const list = await (await fetch(`http://127.0.0.1:${INSPECT_PORT}/json`)).json();
  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  // Evaluate JS in the Electron main process; `body` is an expression that may use `electron`; JSON-serialized back.
  const evalMain = async (body, awaitPromise = false) => {
    const expr = `(async () => { const electron = process.mainModule.require('electron'); return JSON.stringify(await (${body})); })()`;
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error("main eval failed: " + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    const v = r.result?.result?.value;
    return v === undefined ? undefined : JSON.parse(v);
  };
  return { evalMain, close: () => ws.close() };
}

const APP_INFO = `(() => ({
  procs: electron.app.getAppMetrics().map((x) => ({ pid: x.pid, type: x.type, name: x.name || x.serviceName || '', cpu: x.cpu.cumulativeCPUUsage, privKB: x.memory.privateBytes ?? null, wsKB: x.memory.workingSetSize })),
  wins: electron.webContents.getAllWebContents().map((w) => { const b = electron.BrowserWindow.fromWebContents(w); return { id: w.id, url: w.getURL(), pid: w.getOSProcessId(), bounds: b ? b.getBounds() : null, title: b ? b.getTitle() : '' }; }),
}))()`;

function windowLabel(w) {
  const u = w.url;
  const size = w.bounds ? `${w.bounds.width}x${w.bounds.height} @${w.bounds.x},${w.bounds.y}` : "?";
  let kind = "window";
  const v = u.match(/\/views\/([^/]+)\//);
  if (v) kind = `view ${v[1]}`;
  else if (/overlay/.test(u)) kind = "glow overlay";
  else if (/settings/.test(u)) kind = "settings";
  return `${kind} (${size})`;
}

async function pageMetricsOf(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  const { nodes } = await cdp.send("Memory.getDOMCounters");
  return { ...m, domNodes: nodes };
}

// Measure every window for `seconds`. Returns { windows: [...], procs: [...] }.
async function measureWindows({ insp, wins, seconds, label }) {
  const sys = systemCpuMeter();
  const m0 = await Promise.all(wins.map((w) => pageMetricsOf(w.cdp)));
  const a0 = await insp.evalMain(APP_INFO);
  const t0 = process.hrtime.bigint();
  await sleep(seconds * 1000);
  const m1 = await Promise.all(wins.map((w) => pageMetricsOf(w.cdp)));
  const a1 = await insp.evalMain(APP_INFO);
  const wall = Number(process.hrtime.bigint() - t0) / 1e9;
  const sysPct = sys();
  const cpuOf = (list, pid) => list.procs.find((p) => p.pid === pid);
  const pidUse = new Map();
  for (const w of wins) pidUse.set(w.pid, (pidUse.get(w.pid) || 0) + 1);
  const windows = wins.map((w, i) => {
    const dm = (k) => (m1[i][k] - m0[i][k]) / (m1[i].Timestamp - m0[i].Timestamp);
    const p0 = cpuOf(a0, w.pid), p1 = cpuOf(a1, w.pid);
    return {
      name: w.label, run: label, pid: w.pid, sharedProcess: pidUse.get(w.pid) > 1,
      mainBusyPct: 100 * dm("TaskDuration"), scriptPct: 100 * dm("ScriptDuration"), layoutPct: 100 * dm("LayoutDuration"),
      stylePct: 100 * dm("RecalcStyleDuration"), layoutsPerSec: dm("LayoutCount"), stylesPerSec: dm("RecalcStyleCount"),
      rendererCpuPct: p0 && p1 ? (100 * (p1.cpu - p0.cpu)) / wall : NaN,
      rendererPrivateMB: p1?.privKB != null ? p1.privKB / 1024 : NaN,
      rendererWorkingSetMB: p1 ? p1.wsKB / 1024 : NaN,
      jsHeapMB: m1[i].JSHeapUsedSize / 2 ** 20, domNodes: m1[i].domNodes,
    };
  });
  const procs = a1.procs.map((p1) => {
    const p0 = cpuOf(a0, p1.pid);
    const owners = wins.filter((w) => w.pid === p1.pid).map((w) => w.label);
    return {
      pid: p1.pid, type: p1.type, name: p1.name, windows: owners.join("; "), run: label,
      cpuPct: p0 ? (100 * (p1.cpu - p0.cpu)) / wall : NaN,
      privateMB: p1.privKB != null ? p1.privKB / 1024 : NaN, workingSetMB: p1.wsKB / 1024,
    };
  });
  return { seconds: +wall.toFixed(2), systemCpuPct: sysPct, windows, procs };
}

async function measureFrames({ browser, wins, seconds }) {
  for (const w of wins) {
    await w.page.evaluate(() => {
      const P = (window.__perfRaf = { ts: [], stop: false });
      const tick = (t) => { if (P.stop) return; P.ts.push(t); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
  }
  const bcdp = await browser.newBrowserCDPSession();
  const tr = await startTrace(bcdp);
  const t0 = process.hrtime.bigint();
  await sleep(seconds * 1000);
  const wall = Number(process.hrtime.bigint() - t0) / 1e9;
  const series = await Promise.all(wins.map((w) => w.page.evaluate(() => { window.__perfRaf.stop = true; return window.__perfRaf.ts; })));
  const events = await stopTrace(bcdp, tr);
  const { submitted } = traceFrameCounts(events);
  return wins.map((w, i) => ({
    name: w.label, ...frameStats(series[i], wall),
    paintedPerSec: (submitted[w.pid] || 0) / wall, sharedProcess: wins.filter((x) => x.pid === w.pid).length > 1,
  }));
}

async function bindWindows(browser, insp) {
  const info = await insp.evalMain(APP_INFO);
  const out = [];
  for (const ctx of browser.contexts()) {
    for (const page of ctx.pages()) {
      const geo = await page.evaluate(() => [location.href, screenX, screenY, innerWidth, innerHeight]).catch(() => null);
      if (!geo) continue;
      const [href, sx, sy] = geo;
      const cand = info.wins.filter((w) => w.url === href && w.bounds && Math.abs(w.bounds.x - sx) <= 2 && Math.abs(w.bounds.y - sy) <= 2)
        .concat(info.wins.filter((w) => w.url === href));
      const w = cand[0];
      if (!w || out.some((o) => o.id === w.id)) continue;
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Performance.enable");
      out.push({ id: w.id, pid: w.pid, label: windowLabel(w), page, cdp });
    }
  }
  return out;
}

async function waitForNoElectron() {
  const give = Date.now() + 15 * 60000;
  while (electronRunning() > 0) {
    if (Date.now() > give) throw new Error("another Electron copy kept running for 15 minutes; gave up (nothing was measured)");
    log("another Electron process is running (single-instance lock); waiting a minute");
    await sleep(60000);
  }
}

export async function run(args) {
  const open = !args["no-settings"];
  let seconds = Number(args.seconds) || 60;
  const settingsSeconds = Number(args["settings-seconds"]) || 20;
  const frameSeconds = Number(args["frame-seconds"]) || 10;
  const budget = (QUIT_AFTER_MS / 1000) - 15 - (open ? settingsSeconds + 6 : 0) - frameSeconds - 15; // start-up, margins
  const notes = [];
  if (seconds > budget) { notes.push(`--seconds ${seconds} cut to ${Math.floor(budget)} to stay inside the 180 s quit timer`); seconds = Math.floor(budget); }

  await waitForNoElectron();
  for (const p of [CDP_PORT, INSPECT_PORT, MOCK_PORT]) if (!(await portFree(p)) && p === MOCK_PORT) throw new Error(`port ${p} is in use`);

  const exe = createRequire(path.join(ED, "package.json"))("electron");
  const proc = spawn(exe, [`--inspect=${INSPECT_PORT}`, `--remote-debugging-port=${CDP_PORT}`, "."], {
    cwd: ED, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, AFTERGLOW_MOCK: "1", AFTERGLOW_PORT: String(MOCK_PORT), AFTERGLOW_QUIT_AFTER_MS: String(QUIT_AFTER_MS) },
  });
  const logLines = [];
  const onOut = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) logLines.push(l.trim()); };
  proc.stdout.on("data", onOut); proc.stderr.on("data", onOut);
  let exited = false;
  proc.once("exit", () => { exited = true; });

  let browser, insp;
  const result = { runs: [], frames: [], notes };
  try {
    // wait for the windows
    const end = Date.now() + 40000;
    let stable = 0, last = -1;
    while (Date.now() < end && stable < 3) {
      await sleep(1000);
      try {
        if (!insp) insp = await inspector();
        const n = (await insp.evalMain(APP_INFO)).wins.length;
        stable = n > 0 && n === last ? stable + 1 : 0;
        last = n;
      } catch { /* not up yet */ }
    }
    if (!insp || last < 1) throw new Error("the app opened no windows:\n" + logLines.slice(-15).join("\n"));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    let wins = await bindWindows(browser, insp);
    log(`${wins.length} windows: ${wins.map((w) => w.label).join(", ")}`);
    await sleep(3000);

    log(`measuring ${wins.length} windows for ${seconds}s`);
    result.runs.push({ title: "app windows", ...(await measureWindows({ insp, wins, seconds, label: "windows" })) });

    if (open) {
      const kin = wins.find((w) => /view /.test(w.label)) || wins[0];
      await kin.page.evaluate(() => window.afterglow?.openSettings?.()).catch(() => {});
      await sleep(3000);
      wins = await bindWindows(browser, insp);
      const hasSettings = wins.some((w) => /^settings/.test(w.label));
      if (!hasSettings) notes.push("the settings window did not open (window.afterglow.openSettings() had no effect)");
      log(`settings open: ${hasSettings}; measuring ${settingsSeconds}s`);
      result.runs.push({ title: "with settings window open", ...(await measureWindows({ insp, wins, seconds: settingsSeconds, label: "settings open" })) });
    }
    log(`frames for ${frameSeconds}s`);
    result.frames = await measureFrames({ browser, wins, seconds: frameSeconds });
    const info = await insp.evalMain(APP_INFO);
    result.windowMap = info.wins.map((w) => ({ id: w.id, pid: w.pid, url: w.url, bounds: w.bounds }));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (insp) { await insp.evalMain("electron.app.quit()").catch(() => {}); insp.close(); }
    const until = Date.now() + 15000;
    while (!exited && Date.now() < until) await sleep(500);
    if (!exited) killTree(proc.pid);
    await sleep(1500);
  }

  const cols = [
    { h: "window", k: "name" },
    { h: "main busy%", k: "mainBusyPct" }, { h: "script%", k: "scriptPct" }, { h: "layout%", k: "layoutPct" }, { h: "style%", k: "stylePct" },
    { h: "layouts/s", k: "layoutsPerSec", d: 0 }, { h: "styles/s", k: "stylesPerSec", d: 0 },
    { h: "proc CPU%", k: "rendererCpuPct" }, { h: "proc priv MB", k: "rendererPrivateMB", d: 0 },
    { h: "heap MB", k: "jsHeapMB" }, { h: "DOM nodes", k: "domNodes", d: 0 },
  ];
  for (const r of result.runs) {
    printTable(`Desktop app, ${r.title}, ${r.seconds}s (CPU = % of ONE core; system CPU ${r.systemCpuPct}%)`, cols, r.windows);
    printTable(`Electron processes, ${r.title}`, [
      { h: "type", k: "type" }, { h: "name", k: "name" }, { h: "pid", k: "pid", d: 0 }, { h: "CPU%", k: "cpuPct" },
      { h: "private MB", k: "privateMB", d: 0 }, { h: "working set MB", k: "workingSetMB", d: 0 }, { h: "window(s)", k: "windows" },
    ], r.procs);
  }
  if (result.frames.length) {
    printTable(`Frames per window (${frameSeconds}s; painted = compositor frames the window's process submitted to the GPU)`, [
      { h: "window", k: "name" }, { h: "rAF/s", k: "rafPerSec", d: 0 }, { h: "painted/s", k: "paintedPerSec", d: 0 },
      { h: "interval med ms", k: "intervalMedianMs", d: 2 }, { h: "p95 ms", k: "intervalP95Ms", d: 2 }, { h: ">20ms %", k: "shareOver20msPct" },
    ], result.frames);
  }
  for (const n of notes) console.log("note:", n);
  console.log("Windows are matched to processes with webContents.getOSProcessId() (one renderer process per window; see 'window(s)').");
  saveJson(outPath(args, "app"), { mode: "app", date: new Date().toISOString(), env: envInfo(), options: { seconds, settingsSeconds, frameSeconds }, ...result, appLogTail: logLines.slice(-30) });
  if (!(await portFree(MOCK_PORT))) console.log(`warning: port ${MOCK_PORT} still answers after the app quit`);
}
