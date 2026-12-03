// Glow overlay page. The main process runs the feed (web/shared/client.js) and
// forwards messages here through the preload bridge; this page turns them into
// layer opacities, at most 60 times a second. The frame loop stops while
// nothing changes (steady glow, reduced motion, faded out).
//
// URL options: ?border=4..8 (core border px), ?motion=reduced.

import { GlowModel } from "./glow.mjs";

const params = new URLSearchParams(location.search);
const root = document.documentElement;
const glow = document.getElementById("glow");
const slots = [...document.querySelectorAll(".slot")];
const flareGroups = [...document.querySelectorAll(".grp.flare")];
const model = new GlowModel();

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

// -- configuration ---------------------------------------------------------------
function borderPx(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(Math.round(n), 4, 8) : null;
}
const queryBorder = borderPx(params.get("border")) ?? 6;
let settingsBorder = null;
function applyBorder() {
  root.style.setProperty("--bw", `${settingsBorder ?? queryBorder}px`);
}
applyBorder();

const mq = matchMedia("(prefers-reduced-motion: reduce)");
const forcedReduced = params.get("motion") === "reduced";
let settingsReduced = false;
function applyReduced() {
  model.setReducedMotion(forcedReduced || settingsReduced || mq.matches);
  wake();
}
mq.addEventListener("change", applyReduced);

function handleSettings(s) {
  if (!s) return;
  settingsReduced = s.reduced_motion === true;
  settingsBorder = borderPx(s.glow_border_px);
  applyBorder();
  applyReduced();
}

// -- feed ----------------------------------------------------------------------------
function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  const now = performance.now();
  switch (msg.type) {
    case "snapshot":
      handleSettings(msg.settings);
      model.setConnected(!!msg.connected, now);
      model.setTrack(msg.track || null, now);
      model.setPlayback(!!(msg.playback && msg.playback.playing), now);
      break;
    case "status": model.setConnected(!!msg.connected, now); break;
    case "track": model.setTrack(msg.track || null, now); break;
    case "playback": model.setPlayback(!!msg.playing, now); break;
    case "settings": handleSettings(msg); break;
    case "audio":
      model.setAudio(msg, now);
      if (model.reduced || model.isHidden(now)) return; // audio changes nothing on screen
      break;
    default: return;
  }
  wake();
}

// -- rendering -----------------------------------------------------------------------
// Opacity is written straight onto the composited layers (not through
// inherited custom properties, which would restyle every strip), and only when
// it changes by a visible step (1/255).
const groups = (name) => [...document.querySelectorAll(`.grp.${name}`)];
const layers = { vis: [glow], core: groups("core"), halo: groups("halo"), bloom: groups("bloom"), flare: flareGroups,
  w0: [slots[0]], w1: [slots[1]] };
const written = new Map();
function setOpacity(name, value) {
  const q = Math.round(clamp(value, 0, 1) * 255);
  if (written.get(name) === q) return;
  written.set(name, q);
  const s = (q / 255).toFixed(4);
  for (const el of layers[name]) el.style.opacity = s;
}

const shownPalettes = [undefined, undefined];
function render(out) {
  const off = out.visibility <= 0.001;
  glow.classList.toggle("off", off);
  setOpacity("vis", out.visibility);
  if (off) return;

  const b = out.brightness;
  const f = Math.max(out.flare, -0.2);
  // Brightness drives core/halo/bloom; the flare lights the widest layer and
  // lifts the halo. Both springs overshoot a little; only the final opacity
  // is clamped.
  setOpacity("core", 0.6 + 0.4 * b);
  setOpacity("halo", 0.15 + 0.75 * b + 0.15 * f);
  setOpacity("bloom", 0.05 + 0.3 * b + 0.1 * f);
  const flareO = clamp(0.55 * f, 0, 1);
  setOpacity("flare", flareO);
  for (const el of flareGroups) el.classList.toggle("idle", flareO < 0.5 / 255);
  setOpacity("w0", out.weights[0]);
  setOpacity("w1", out.weights[1]);

  out.palettes.forEach((pal, i) => {
    if (pal && pal !== shownPalettes[i]) {
      slots[i].style.setProperty("--c0", pal[0]);
      slots[i].style.setProperty("--c1", pal[1]);
      slots[i].style.setProperty("--c2", pal[2]);
    }
    shownPalettes[i] = pal;
    slots[i].classList.toggle("empty", !pal || out.weights[i] <= 0.001);
  });
}

// At most ~60 updates a second, also on 144/240 Hz screens: a soft glow gains
// nothing from more, and each update costs CPU and GPU.
const FRAME_MS = 1000 / 60 - 1;
let raf = 0;
let pending = false; // a frame is scheduled (rAF or the throttle timer)
let pauseTimer = 0;  // wakes the loop when the 5 s pause timer runs out
let lastFrameMs = -Infinity;
let lastOut = null;
function wake() {
  clearTimeout(pauseTimer);
  if (pending) return;
  pending = true;
  const wait = lastFrameMs + FRAME_MS - performance.now();
  if (wait > 1) setTimeout(() => { raf = requestAnimationFrame(frame); }, wait);
  else raf = requestAnimationFrame(frame);
}
const trace = params.get("trace") === "1" ? [] : null;
let traceBeat = -Infinity;
function frame() {
  raf = 0;
  pending = false;
  const now = performance.now();
  lastFrameMs = now;
  const out = model.step(now);
  lastOut = out;
  render(out);
  if (trace) {
    trace.push([Math.round(now), +out.visibility.toFixed(3), +out.brightness.toFixed(3), +out.flare.toFixed(3),
      +out.weights[0].toFixed(3), model.lastBeatMs !== traceBeat ? 1 : 0]);
    traceBeat = model.lastBeatMs;
    if (trace.length > 4000) trace.splice(0, 1000);
  }
  if (!out.settled) {
    wake();
  } else if (out.wakeAtMs !== null) {
    pauseTimer = setTimeout(wake, Math.max(0, out.wakeAtMs - performance.now()) + 20);
  }
}

// For inspection from the main process (smoke tests).
window.__glow = { model, trace, get lastOut() { return lastOut; }, get running() { return pending; } };

applyReduced();
if (window.afterglowOverlay) {
  window.afterglowOverlay.onMessage(handle);
  window.afterglowOverlay.ready();
}
