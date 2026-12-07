// Shared helpers for the perf modes: argument parsing, the mock feed, process
// sampling (PowerShell), statistics, tables and the JSON output file.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PERF_DIR = path.resolve(HERE, "..");
export const ROOT = path.resolve(PERF_DIR, "..", "..");
export const VIEWS_DIR = path.join(ROOT, "web", "views");
export const PY = process.env.AFTERGLOW_PYTHON ||
  path.join(ROOT, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.error("[perf]", ...a);

// ---------- arguments ----------
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) out[a.slice(2)] = argv[++i];
      else out[a.slice(2)] = true;
    } else out._.push(a);
  }
  return out;
}

export function listViews() {
  return readdirSync(VIEWS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(VIEWS_DIR, d.name, "index.html")))
    .map((d) => d.name).sort();
}

export function pickViews(args) {
  const all = listViews();
  if (!args.views || args.views === true) return all;
  const want = String(args.views).split(",").map((s) => s.trim()).filter(Boolean);
  const bad = want.filter((v) => !all.includes(v));
  if (bad.length) throw new Error(`unknown view(s): ${bad.join(", ")} (have: ${all.join(", ")})`);
  return want;
}

// "--fps-cap fps=0", "--fps-cap ?fps=0" and "--fps-cap=fps=0" all give "?fps=0".
export function capQuery(args) {
  const v = args["fps-cap"];
  if (!v || v === true) return "";
  return "?" + String(v).replace(/^\?/, "");
}

export function outPath(args, mode) {
  if (args.out && args.out !== true) return path.resolve(String(args.out));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return path.join(os.tmpdir(), `afterglow-perf-${mode}-${stamp}.json`);
}

export function saveJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
  console.log(`\nRaw numbers written to ${file}`);
}

export function envInfo() {
  const cpus = os.cpus();
  return {
    node: process.version, platform: `${os.platform()} ${os.release()}`,
    cpu: cpus[0]?.model, logicalCores: cpus.length, totalMemGB: +(os.totalmem() / 2 ** 30).toFixed(1),
  };
}

// ---------- statistics ----------
export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
export function percentile(a, p) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
export const median = (a) => percentile(a, 0.5);
// Least-squares slope of y against x (same units per unit).
export function slope(xs, ys) {
  const n = xs.length;
  if (n < 2) return NaN;
  const mx = mean(xs), my = mean(ys);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return den ? num / den : NaN;
}

// Frame interval statistics from rAF timestamps (ms).
export function frameStats(ts, seconds) {
  const dts = [];
  for (let i = 1; i < ts.length; i++) dts.push(ts[i] - ts[i - 1]);
  return {
    rafCount: ts.length,
    rafPerSec: ts.length / seconds,
    intervalMedianMs: median(dts),
    intervalP95Ms: percentile(dts, 0.95),
    shareOver20msPct: dts.length ? (100 * dts.filter((d) => d > 20).length) / dts.length : NaN,
  };
}

// Count "renderer submitted a compositor frame" events per pid from trace events.
// Caution: this event fires about twice per real frame, so the figure reads ~2x high (120 for a
// page drawing at 60 Hz). Compare runs with each other; for the real rate count DrawFrame
// (category disabled-by-default-devtools.timeline.frame).
export function traceFrameCounts(events) {
  const submitted = {};
  for (const e of events) {
    if (e.ph !== "b") continue;
    if (e.name === "EndActivateToSubmitCompositorFrame") submitted[e.pid] = (submitted[e.pid] || 0) + 1;
  }
  return { submitted };
}

// ---------- system CPU ----------
function cpuTimes() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const [k, v] of Object.entries(c.times)) { total += v; if (k === "idle") idle += v; }
  }
  return { idle, total };
}
export function systemCpuMeter() {
  const a = cpuTimes();
  return () => {
    const b = cpuTimes();
    const dt = b.total - a.total;
    return dt > 0 ? +(100 * (1 - (b.idle - a.idle) / dt)).toFixed(1) : NaN;
  };
}

// ---------- tables ----------
const fmt = (v, d = 1) => (v === undefined || v === null || Number.isNaN(v) ? "-" : typeof v === "number" ? v.toFixed(d) : String(v));
export function printTable(title, columns, rows) {
  // columns: [{ h: header, k: key or fn(row), d: decimals }]
  const cells = rows.map((r) => columns.map((c) => fmt(typeof c.k === "function" ? c.k(r) : r[c.k], c.d ?? 1)));
  const widths = columns.map((c, i) => Math.max(c.h.length, ...cells.map((r) => r[i].length)));
  const line = (arr) => arr.map((s, i) => (i === 0 ? s.padEnd(widths[i]) : s.padStart(widths[i]))).join("  ");
  console.log(`\n${title}`);
  console.log(line(columns.map((c) => c.h)));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of cells) console.log(line(r));
}

// ---------- the mock feed ----------
export class Mock {
  constructor(port, extraArgs = []) {
    this.port = port;
    this.base = `http://127.0.0.1:${port}`;
    this.extra = extraArgs;
  }
  async start() {
    let busy = false;
    try { busy = (await fetch(`${this.base}/mock/state`)).ok; } catch { /* free */ }
    if (busy) throw new Error(`port ${this.port} already serves a mock (another run, or an orphan): stop it first`);
    this.proc = spawn(PY, ["mock/feed.py", "--port", String(this.port), ...this.extra], { cwd: ROOT, stdio: "ignore" });
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      try { if ((await fetch(`${this.base}/mock/state`)).ok) return; } catch { /* not up yet */ }
      await sleep(150);
    }
    throw new Error(`mock did not come up on port ${this.port}`);
  }
  async stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    killTree(p.pid);
    await Promise.race([new Promise((r) => p.once("exit", r)), sleep(3000)]);
  }
  async control(body) {
    const r = await fetch(`${this.base}/mock/control`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`mock control ${r.status}: ${await r.text()}`);
  }
  // Every view sees the same lyrics: track 1 (word-synced), playing, inside the sung lines
  // (31 s: "Last night in Tokyo ..." then the fast section; 23 s of playing stays in lyrics).
  async reposition() {
    await this.control({ track: 1, position_ms: 31000, playing: true, lyrics_status: "auto" });
  }
  // Start of a soak: track 0 from the beginning; the mock then moves on by itself.
  async restart() {
    await this.control({ track: 0, position_ms: 0, playing: true, lyrics_status: "auto" });
  }
}

export function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else { try { process.kill(pid); } catch { /* gone */ } }
}

export async function portFree(port) {
  try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }); return false; } catch { return true; }
}

// ---------- processes (Windows, PowerShell) ----------
const SAMPLER = path.join(HERE, "procsampler.ps1");
function psArgs(pids, intervalMs, count) {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SAMPLER,
    "-Pids", pids.join(","), "-IntervalMs", String(intervalMs), "-Count", String(count)];
}

// One snapshot: [{ pid, cpu (seconds), priv (bytes), ws (bytes) }]
export function procSnapshot(pids) {
  if (!pids.length) return [];
  if (process.platform === "darwin") return macProcSnapshot(pids);
  const r = spawnSync("powershell", psArgs(pids, 0, 1), { encoding: "utf8" });
  const line = (r.stdout || "").trim().split(/\r?\n/).filter(Boolean).pop();
  if (!line) return [];
  return JSON.parse(line).procs;
}

// Long-running sampler: calls onSample({ t, procs }) every intervalMs until stop().
export function startSampler(pids, intervalMs, onSample) {
  if (process.platform === "darwin") {
    const timer = setInterval(() => onSample({ t: Date.now(), procs: macProcSnapshot(pids) }), intervalMs);
    return { stop: () => clearInterval(timer) };
  }
  const child = spawn("powershell", psArgs(pids, intervalMs, 0), { stdio: ["ignore", "pipe", "ignore"] });
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { onSample(JSON.parse(line)); } catch { /* partial */ } }
    }
  });
  return { stop: () => killTree(child.pid) };
}

// Process ids of `root` and all its descendants.
export function descendants(root) {
  const r = process.platform === "darwin"
    ? spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    : spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"], { encoding: "utf8" });
  const parent = new Map();
  for (const l of (r.stdout || "").split(/\r?\n/)) {
    const [p, pp] = l.trim().split(/\s+/).map(Number);
    if (p) parent.set(p, pp);
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) {
    for (const [p, pp] of parent) if (pp === out[i] && !out.includes(p)) out.push(p);
  }
  return out;
}

export function electronRunning() {
  const r = spawnSync("tasklist", ["/FI", "IMAGENAME eq electron.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" });
  return (r.stdout || "").split(/\r?\n/).filter((l) => /electron\.exe/i.test(l)).length;
}

export const MB = (bytes) => bytes / 2 ** 20;

// Whole-machine 3D engine use (% of the GPU, Windows performance counters), one value a second.
export function gpuMeter() {
  if (process.platform === "darwin") return macGpuMeter();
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

// ---------- macOS equivalents ----------
// `ps` CPU time ("[[dd-]hh:]mm:ss.cc") in seconds.
function psSeconds(t) {
  const [d, rest] = t.includes("-") ? t.split("-") : ["0", t];
  return rest.split(":").map(Number).reduce((s, x) => s * 60 + x, 0) + Number(d) * 86400;
}
// One snapshot from `ps`. macOS has no per-process private-bytes figure without
// root, so `priv` and `ws` are both the resident size (RSS): compare runs made on a
// Mac with each other, not with Windows numbers.
function macProcSnapshot(pids) {
  const r = spawnSync("ps", ["-o", "pid=,time=,rss=", "-p", pids.join(",")], { encoding: "utf8" });
  return (r.stdout || "").split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length === 3)
    .map(([pid, time, rss]) => ({ pid: Number(pid), cpu: psSeconds(time), priv: Number(rss) * 1024, ws: Number(rss) * 1024 }));
}
// Whole-machine GPU use on a Mac: IOAccelerator's "Device Utilization %" (no root
// needed), one value a second. Same role as Windows' GPU Engine 3D counter.
function macGpuMeter() {
  const vals = [];
  const read = () => {
    const r = spawnSync("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"], { encoding: "utf8" });
    const m = /"Device Utilization %"=(\d+)/.exec(r.stdout || "");
    if (m) vals.push(Number(m[1]));
  };
  const timer = setInterval(read, 1000);
  let on = true;
  return {
    reset: () => { vals.length = 0; },
    stop: () => { if (on) { on = false; clearInterval(timer); } return vals.slice(); },
  };
}
