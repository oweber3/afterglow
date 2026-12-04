// npm run backend: CPU and private memory of the Python process, three states.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import {
  MB, Mock, PY, ROOT, descendants, envInfo, killTree, log, mean, outPath, percentile, portFree, printTable,
  saveJson, sleep, startSampler,
} from "../lib/common.mjs";

// Sample pids every second for `seconds`; CPU % of one core from TotalProcessorTime deltas (summed over the tree).
async function sampleTree(rootPid, seconds) {
  const pids = descendants(rootPid);
  const raw = [];
  const sampler = startSampler(pids, 1000, (s) => raw.push(s));
  await sleep(seconds * 1000 + 1500);
  sampler.stop();
  const cpuPct = [], priv = [], ws = [];
  for (let i = 0; i < raw.length; i++) {
    priv.push(MB(raw[i].procs.reduce((s, p) => s + p.priv, 0)));
    ws.push(MB(raw[i].procs.reduce((s, p) => s + p.ws, 0)));
    if (i > 0) {
      const dt = (raw[i].t - raw[i - 1].t) / 1000;
      const cpu = (a) => a.procs.reduce((s, p) => s + p.cpu, 0);
      cpuPct.push((100 * (cpu(raw[i]) - cpu(raw[i - 1]))) / dt);
    }
  }
  return {
    pids, samples: cpuPct.length,
    cpuMeanPct: mean(cpuPct), cpuMedianPct: percentile(cpuPct, 0.5), cpuMaxPct: Math.max(...cpuPct),
    privateMeanMB: mean(priv), privateStartMB: priv[0], privateEndMB: priv[priv.length - 1], workingSetMeanMB: mean(ws),
    privateSeries: priv.map((x) => +x.toFixed(1)),
    cpuSeries: cpuPct.map((x) => +x.toFixed(2)),
  };
}

async function waitHttp(port, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return true; } catch { /* not yet */ }
    await sleep(300);
  }
  return false;
}

export async function run(args) {
  const seconds = Number(args.seconds) || 60;
  // --client-seconds N: a longer window for the realistic state (one client), e.g. 600 for 10 minutes.
  const clientSeconds = Number(args["client-seconds"]) || seconds;
  const channel = args.channel && args.channel !== true ? String(args.channel) : undefined;
  const rows = [];
  const notes = [];

  // 1. the mock, for reference
  const mock = new Mock(8900, ["--track", "1", "--position", "31000"]);
  await mock.start();
  try {
    log(`mock (reference), ${seconds}s`);
    rows.push({ name: "mock feed (reference, no client)", ...(await sampleTree(mock.proc.pid, seconds)) });
  } finally { await mock.stop(); }

  // 2 and 3. the real backend, with its caches in a temp folder
  const port = 8903;
  if (!(await portFree(port))) throw new Error(`port ${port} is in use; stop it first`);
  const localAppData = mkdtempSync(path.join(os.tmpdir(), "afterglow-perf-lad-"));
  const logLines = [];
  const proc = spawn(PY, ["-m", "afterglow", "--port", String(port)], {
    cwd: ROOT, env: { ...process.env, LOCALAPPDATA: localAppData }, stdio: ["ignore", "pipe", "pipe"],
  });
  const onOut = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) logLines.push(l.trim()); };
  proc.stdout.on("data", onOut);
  proc.stderr.on("data", onOut);
  let browser;
  try {
    if (!(await waitHttp(port))) throw new Error("the real backend did not come up on port 8903:\n" + logLines.join("\n"));
    await sleep(5000); // let start-up work (imports, first lyric lookups) settle
    log(`real backend, no client, ${seconds}s`);
    rows.push({ name: "real backend, no client", ...(await sampleTree(proc.pid, seconds)) });

    browser = await chromium.launch({ headless: true, channel });
    const page = await browser.newPage();
    const state = { track: null, status: null, playback: null, lyrics: null };
    page.on("websocket", (ws) => ws.on("framereceived", (f) => {
      try {
        const m = JSON.parse(f.payload);
        if (m.type === "track") state.track = m;
        else if (m.type === "status") state.status = m;
        else if (m.type === "playback") state.playback = m;
        else if (m.type === "lyrics") state.lyrics = { status: m.status, source: m.source, lines: m.lines?.length };
      } catch { /* not JSON */ }
    }));
    await page.goto(`http://127.0.0.1:${port}/test/`);
    await sleep(5000);
    log(`real backend, one client (test page, headless), ${clientSeconds}s`);
    rows.push({ name: `real backend, one client${clientSeconds !== seconds ? ` (${clientSeconds}s)` : ""}`, ...(await sampleTree(proc.pid, clientSeconds)) });
    const summary = {
      track: state.track && state.track.title ? `${state.track.artist ?? ""} - ${state.track.title}` : "none",
      status: state.status,
      playing: state.playback?.playing,
      lyrics: state.lyrics,
    };
    notes.push({ appleMusicState: summary });
    console.log(`\nPlayer state while measuring the real backend (not controlled by this tool): ${JSON.stringify(summary)}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    killTree(proc.pid);
    await sleep(1500);
    rmSync(localAppData, { recursive: true, force: true });
  }
  printTable(`Backend, ${seconds}s per state, sampled every second (CPU = % of ONE core)`, [
    { h: "state", k: "name" },
    { h: "CPU mean%", k: "cpuMeanPct", d: 2 }, { h: "CPU median%", k: "cpuMedianPct", d: 2 }, { h: "CPU max%", k: "cpuMaxPct", d: 1 },
    { h: "private MB (start)", k: "privateStartMB" }, { h: "private MB (mean)", k: "privateMeanMB" }, { h: "private MB (end)", k: "privateEndMB" }, { h: "working set MB", k: "workingSetMeanMB" },
    { h: "samples", k: "samples", d: 0 },
  ], rows);
  console.log("Process tree sampled: python launcher + its child(ren) (pids " + rows.map((r) => r.pids.join("+")).join(" | ") + ")");
  saveJson(outPath(args, "backend"), { mode: "backend", date: new Date().toISOString(), env: envInfo(), options: { seconds, clientSeconds, channel }, rows, notes, backendLogTail: logLines.slice(-30) });
}
