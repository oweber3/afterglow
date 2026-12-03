import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..", "..");
export const PORT = Number(process.env.AFTERGLOW_LATENCY_PORT || 8901);
export const BASE = `http://127.0.0.1:${PORT}`;
const PY = process.env.AFTERGLOW_PYTHON ||
  path.join(ROOT, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
export const ALL_VIEWS = ["kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade"];
export const BAR = { medianAbsMs: 50, p95Ms: 120 };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv) {
  const o = { views: ALL_VIEWS, seconds: 60, fpsCap: "", json: null, tracks: [0, 1, 2], repeats: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--views") o.views = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--seconds") o.seconds = Number(next());
    else if (a === "--fps-cap") o.fpsCap = next().replace(/^\?/, "");
    else if (a === "--json") o.json = next();
    else if (a === "--tracks") o.tracks = next().split(",").map(Number);
    else if (a === "--repeats") o.repeats = Number(next());
    else throw new Error(`unknown option ${a}`);
  }
  for (const v of o.views) if (!ALL_VIEWS.includes(v)) throw new Error(`unknown view ${v} (known: ${ALL_VIEWS.join(",")})`);
  return o;
}

export function defaultJsonPath(kind) {
  return path.join(os.tmpdir(), `afterglow-latency-${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
}
export function saveJson(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 1));
  console.log(`raw results: ${file}`);
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}

// Starts the mock on PORT. Returns {stop()}. Stops by PID (and its children), never by name.
export async function startMock() {
  if (PORT === 8765) throw new Error("port 8765 belongs to the real backend");
  if (!(await portFree(PORT))) throw new Error(`port ${PORT} is already in use`);
  if (!existsSync(PY)) throw new Error(`python not found at ${PY} (create .venv, see CLAUDE.md)`);
  const child = spawn(PY, [path.join(ROOT, "mock", "feed.py"), "--port", String(PORT), "--track", "1", "--paused"], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${BASE}/mock/state`); if (r.ok) break; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error("mock exited early:\n" + log);
    await sleep(100);
  }
  const stop = () => {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGTERM");
  };
  process.on("exit", stop);
  return { stop, child };
}

export async function control(body) {
  const r = await fetch(`${BASE}/mock/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`mock/control ${r.status}: ${await r.text()}`);
  return r.json().catch(() => ({}));
}

// The lyrics message of a mock track (made-up lyrics), read over a plain WebSocket.
export async function lyricsOf(track) {
  await control({ track, position_ms: 0, playing: false, lyrics_status: "auto" });
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const t = setTimeout(() => reject(new Error("no lyrics message")), 10000);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "lyrics" && m.status === "synced") { clearTimeout(t); ws.close(); resolve(m); }
    };
    ws.onerror = () => reject(new Error("ws error"));
  });
}

export async function launch() {
  const browser = await chromium.launch({
    headless: false,
    args: [
      "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
      "--disable-background-timer-throttling", "--window-size=2560,1440", "--window-position=0,0",
    ],
  });
  return browser;
}

// Opens one view with the observer injected. Returns {page, ctx}.
export async function openView(browser, view, fpsCap) {
  const ctx = await browser.newContext({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error(`[${view}] page error: ${e.message}`));
  await page.addInitScript(`window.__LAT_VIEW = ${JSON.stringify(view)};`);
  await page.addInitScript({ path: path.join(HERE, "observer.js") });
  const url = `${BASE}/views/${view}/${fpsCap ? "?" + fpsCap : ""}`;
  await page.goto(url);
  return { page, ctx, url };
}

export async function waitFor(page, fn, arg, timeout = 15000) {
  await page.waitForFunction(fn, arg, { timeout, polling: 50 });
}

// ---- statistics ----
export function stats(delays) {
  const n = delays.length;
  if (!n) return { n: 0 };
  const s = [...delays].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))];
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return { n, mean, median, p95: pct(95), worst: s[n - 1], best: s[0], early: s.filter((d) => d < 0).length };
}
export const fmt = (x) => (x === undefined || x === null || Number.isNaN(x) ? "-" : (Math.round(x * 10) / 10).toFixed(1));
export function table(rows, cols) {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length)));
  const line = (r) => cols.map((c, i) => String(r[c] ?? "").padEnd(w[i])).join("  ");
  console.log(line(Object.fromEntries(cols.map((c) => [c, c]))));
  console.log(w.map((x) => "-".repeat(x)).join("  "));
  for (const r of rows) console.log(line(r));
}
