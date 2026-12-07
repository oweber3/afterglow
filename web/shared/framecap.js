// Frame cap: render at most 60 times a second (default) while staying evenly paced.
//
// Drop-in for an existing loop (two extra lines):
//
//   import { frameGate } from "../../shared/framecap.js";
//   import { startVisibleLoop } from "../../shared/visibility.js";
//   const gate = frameGate();
//   function frame(now) { if (!gate(now)) return; ...work... }
//   startVisibleLoop(frame);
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
//
// gate.setFps(n) changes a gate's rate on the fly (Infinity or 0 = no cap). Views whose only motion
// while the music is paused is slow ambient drift use it to render at QUIET_FPS then:
//   gate.setFps(quietCap(playing));   // every frame, cheap when unchanged
// An explicit ?fps= in the URL (?fps=0 / ?fps=max included) is what was asked for: it holds while
// paused too, and quietCap leaves it alone.
//
// Render quality (quality.js): with quality "balanced", ambient/background motion runs at
// BALANCED_FPS (30); "full" changes nothing. For a loop that only draws ambient motion:
//   gate.setFps(ambientCap(renderQuality(settings)));
// or together with the paused cap:  gate.setFps(ambientCap(level, quietCap(playing)));
// An explicit ?fps= wins here too.
//
// The whole view follows the Quality setting too: with "balanced", frameCap() (and so every
// frameGate() and startLoop()) is BALANCED_FPS instead of 60, lyric animation included: on a
// Retina laptop GPU a steady 30 beats a 60 that drops frames. Each view calls followQuality(ag)
// once; gates made by frameGate() then change rate when the setting changes.

import { BALANCED_FPS, onPowerChange, renderQuality } from "./quality.js";
import { startVisibleLoop } from "./visibility.js";

export const DEFAULT_FPS = 60;
// Paused, with nothing but slow ambient motion (stars twinkling, a drifting camera): half the work,
// and motion that moves a fraction of a pixel per frame looks the same.
export const QUIET_FPS = 30;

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

// Pure: whether a location.search string sets a valid fps (one parseFps reads, not its default).
export function hasFpsOverride(search) {
  let raw = null;
  try { raw = new URLSearchParams(search || "").get("fps"); } catch { return false; }
  if (raw === null) return false;
  const s = String(raw).trim().toLowerCase();
  return s === "max" || s === "0" || (/^\d+(\.\d+)?$/.test(s) && Number(s) > 0);
}

// Pure: returns gate(now) -> boolean (true = render this frame).
export function createGate(fps = DEFAULT_FPS) {
  let interval = 0;      // 0 = no cap
  let cur = NaN;
  let next = null;       // next grid slot
  let last = null;       // previous timestamp seen
  let period = 0;        // smoothed refresh period estimate
  let drawn = null;      // timestamp of the last frame rendered
  const setFps = (n) => {
    const v = n > 0 && Number.isFinite(n) ? n : Infinity;
    if (v === cur) return;
    cur = v;
    interval = Number.isFinite(v) ? 1000 / v : 0;
    // New rate from the last rendered frame; if that slot has already passed, render the next
    // frame and start the new grid there (no stall, no catch-up burst).
    if (next !== null && drawn !== null) next = drawn + interval > last ? drawn + interval : null;
  };
  setFps(fps);
  function gate(now) {
    if (!interval) { last = drawn = now; return true; }
    if (next === null) { last = drawn = now; next = now + interval; return true; }
    const dt = now - last;
    last = now;
    if (dt > 0 && dt < 100) period = period ? period * 0.8 + dt * 0.2 : dt;
    else if (dt >= 100) { next = now + interval; drawn = now; return true; } // long gap: restart the grid
    else return false; // non-advancing timestamp
    const tol = Math.min(period * 0.5, interval * 0.5);
    if (now + tol < next) return false;
    next += interval;
    if (next < now - interval * 0.5) next = now + interval; // fell far behind: resync, no burst
    drawn = now;
    return true;
  }
  gate.setFps = setFps;
  gate.fps = () => cur;
  return gate;
}

// The cap for a view's ambient-only moments: QUIET_FPS while paused (never above the page's own cap),
// the page's cap while playing, or always when the URL set it explicitly.
export function quietCap(playing, cap = frameCap(), explicit = frameCapExplicit()) {
  return playing || explicit ? cap : Math.min(cap, QUIET_FPS);
}

// The cap for ambient/background motion at a render quality level ("full" or "balanced", from
// renderQuality()): at most BALANCED_FPS when balanced (never above the given cap), the cap
// unchanged when full or anything else, and always the cap when the URL set it explicitly.
export function ambientCap(level, cap = frameCap(), explicit = frameCapExplicit()) {
  return level === "balanced" && !explicit ? Math.min(cap, BALANCED_FPS) : cap;
}

// Pure: the page's cap at a render quality level: BALANCED_FPS at most when balanced, unless
// the URL set the rate explicitly.
export function capForQuality(urlCap, level, explicit) {
  return level === "balanced" && !explicit ? Math.min(urlCap, BALANCED_FPS) : urlCap;
}

let cap = null;
let quality = "full";
const followers = new Set();   // gates made by frameGate(): they follow the quality level
export function frameCap() {
  if (cap === null) cap = parseFps(globalThis.location?.search || "");
  return capForQuality(cap, quality, frameCapExplicit());
}

// Set the render quality level ("full" or "balanced"); every frameGate() gate takes the new cap.
export function setRenderQuality(level) {
  const next = level === "balanced" ? "balanced" : "full";
  if (next === quality) return;
  quality = next;
  const c = frameCap();
  for (const g of followers) g.setFps(c);
}

// Keep the frame cap in step with the Quality setting: now, and on every settings message.
// A power change (charger, heat: quality.js) is not a settings message, but Auto may now resolve
// differently: the settings are announced again, so this cap and every view's own settings handler
// (effect layer scales) pick up the new level at once.
export function followQuality(ag) {
  const apply = () => setRenderQuality(renderQuality(ag.settings));
  apply();
  ag.on("settings", apply);
  onPowerChange(() => { if (typeof ag._emit === "function") ag._emit("settings", ag.settings); });
}

let explicitCap = null;
export function frameCapExplicit() {
  if (explicitCap === null) explicitCap = hasFpsOverride(globalThis.location?.search || "");
  return explicitCap;
}

export function frameGate() { const g = createGate(frameCap()); followers.add(g); return g; }

// Convenience: owns the requestAnimationFrame loop. Returns stop().
export function startLoop(fn) {
  const gate = frameGate();
  return startVisibleLoop((now) => {
    if (gate(now)) fn(now);
  }).stop;
}
