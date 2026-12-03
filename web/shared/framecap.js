// Frame cap: render at most 60 times a second (default) while staying evenly paced.
//
// Drop-in for an existing loop (two extra lines):
//
//   import { frameGate } from "../../shared/framecap.js";
//   const gate = frameGate();
//   function frame(now) { requestAnimationFrame(frame); if (!gate(now)) return; ...work... }
//
// Or let the helper own the loop:  const stop = startLoop((now) => { ...work... });
//
// Always pass the timestamp requestAnimationFrame gives you (or performance.now()). No timers.
// Skipping is by timestamp on a fixed grid (the target advances by the interval, not "now + interval"),
// with a tolerance of half the measured refresh period so 240 Hz renders exactly every 4th refresh,
// 144/165 Hz as evenly as possible, and 60 Hz or slower renders every frame. After a long gap
// (hidden page, breakpoint, one slow frame) the grid restarts from the current frame: no catch-up burst.
//
// URL override, read once at load: ?fps=30, ?fps=120, ?fps=0 or ?fps=max (no cap). Invalid -> 60.
// frameCap() returns the effective cap (Infinity when off).

export const DEFAULT_FPS = 60;

// Pure: parse a location.search string. Returns fps (a positive number) or Infinity (cap off).
export function parseFps(search) {
  let raw = null;
  try { raw = new URLSearchParams(search || "").get("fps"); } catch { return DEFAULT_FPS; }
  if (raw === null) return DEFAULT_FPS;
  const s = String(raw).trim().toLowerCase();
  if (s === "max" || s === "0") return Infinity;
  if (!/^\d+(\.\d+)?$/.test(s)) return DEFAULT_FPS;
  const n = Number(s);
  if (!(n > 0) || !Number.isFinite(n)) return DEFAULT_FPS;
  return Math.min(n, 1000);
}

// Pure: returns gate(now) -> boolean (true = render this frame).
export function createGate(fps = DEFAULT_FPS) {
  if (!(fps > 0) || !Number.isFinite(fps)) return () => true;
  const interval = 1000 / fps;
  let next = null;       // next grid slot
  let last = null;       // previous timestamp seen
  let period = 0;        // smoothed refresh period estimate
  return function gate(now) {
    if (next === null) { last = now; next = now + interval; return true; }
    const dt = now - last;
    last = now;
    if (dt > 0 && dt < 100) period = period ? period * 0.8 + dt * 0.2 : dt;
    else if (dt >= 100) { next = now + interval; return true; } // long gap: restart the grid
    else return false; // non-advancing timestamp
    const tol = Math.min(period * 0.5, interval * 0.5);
    if (now + tol < next) return false;
    next += interval;
    if (next < now - interval * 0.5) next = now + interval; // fell far behind: resync, no burst
    return true;
  };
}

let cap = null;
export function frameCap() {
  if (cap === null) cap = parseFps(globalThis.location?.search || "");
  return cap;
}

export function frameGate() { return createGate(frameCap()); }

// Convenience: owns the requestAnimationFrame loop. Returns stop().
export function startLoop(fn) {
  const gate = frameGate();
  let id = 0, on = true;
  function frame(now) {
    if (!on) return;
    id = requestAnimationFrame(frame);
    if (gate(now)) fn(now);
  }
  id = requestAnimationFrame(frame);
  return () => { on = false; cancelAnimationFrame(id); };
}
