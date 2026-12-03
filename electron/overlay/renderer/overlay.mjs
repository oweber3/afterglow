// Glow overlay page. The main process runs the feed (web/shared/client.js) and
// forwards messages here through the preload bridge; this page turns them into
// layer opacities, at most 60 times a second. The frame loop stops while
// nothing changes (steady glow, reduced motion, faded out).
//
// URL options (defaults until the settings message says otherwise):
// ?border=4..8 (core border px), ?motion=reduced, ?style=orbit|pulse.
//
// Settings message fields read (all optional): glow_style ("orbit" | "pulse",
// default "orbit"), glow_enabled (bool, default true), glow_brightness (0..1,
// default 1), glow_beat_sensitivity (0..1, default 0.7), glow_border_px (4..8,
// default 6), reduced_motion (bool, default false).

import { GlowModel, normStyle, edgeHeads, pulseLayers } from "./glow.mjs";

const params = new URLSearchParams(location.search);
const root = document.documentElement;
const glow = document.getElementById("glow");
const slots = [...document.querySelectorAll(".slot")];
const flareGroups = [...document.querySelectorAll(".grp.flare")];
const queryStyle = normStyle(params.get("style")) || "orbit";
const model = new GlowModel({ style: queryStyle });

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
  model.setStyle(normStyle(s.glow_style) || queryStyle); // switching cross-fades (GlowModel)
  model.setEnabled(s.glow_enabled !== false);
  model.setBrightness(typeof s.glow_brightness === "number" ? s.glow_brightness : 1);
  model.setBeatSensitivity(typeof s.glow_beat_sensitivity === "number" ? s.glow_beat_sensitivity : undefined);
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

// -- comets (orbit style) -----------------------------------------------------------
// Per slot, two layers (ccore over the border, cglow over the wide glow), each
// with the four edge strips; each strip holds one sprite per comet: a gradient
// bar (faint tail -> bright head) slid along the strip with translate. A comet
// crossing a corner shows partly on both edges, so it bends round the corner.
const EDGES = ["t", "r", "b", "l"];
const COMETS = 2;           // opposite each other; the second a little dimmer
const COMET_LAYERS = ["ccore", "cglow"];
const strips = slots.map(() => ({ t: [], r: [], b: [], l: [] })); // slot -> edge -> strip elements
const sprites = slots.map((slot, si) => {
  const byEdge = { t: [], r: [], b: [], l: [] }; // edge -> comet -> [elements of both layers]
  for (const layer of COMET_LAYERS) {
    const g = document.createElement("div");
    g.className = `grp comet ${layer}`;
    for (const e of EDGES) {
      const strip = document.createElement("div");
      strip.className = `e ${e}`;
      strips[si][e].push(strip);
      for (let k = 0; k < COMETS; k++) {
        const c = document.createElement("div");
        c.className = `cm k${k}`;
        strip.appendChild(c);
        (byEdge[e][k] ||= []).push(c);
      }
      g.appendChild(strip);
    }
    slot.appendChild(g);
  }
  return byEdge;
});

// Geometry: tail = 20 % of the perimeter, a short glow ahead of the head.
let geo = null;
function measure() {
  const w = innerWidth;
  const h = innerHeight;
  const p = 2 * (w + h);
  const tail = Math.round(0.2 * p);
  const pad = Math.round(Math.max(24, 0.012 * p));
  geo = { w, h, p, tail, pad };
  glow.style.setProperty("--cl", `${tail + pad}px`);
  glow.style.setProperty("--hf", `${((tail / (tail + pad)) * 100).toFixed(2)}%`);
}
measure();
addEventListener("resize", () => { measure(); wake(); });

const lastXform = new Map();
const lastVacant = new Map();
function placeComets(slotIndex, phase) {
  const { w, h, p, tail, pad } = geo;
  const used = { t: false, r: false, b: false, l: false };
  for (let k = 0; k < COMETS; k++) {
    const heads = edgeHeads(phase + k / COMETS, w, h);
    for (const e of EDGES) {
      let u = heads[e];
      if (u > p - pad) u -= p; // just about to enter this edge: its leading glow already shows
      const len = e === "t" || e === "b" ? w : h;
      let tf;
      if (u - tail >= len || u + pad <= 0) tf = "translate3d(-99999px,0,0)"; // not on this edge
      else {
        used[e] = true;
        if (e === "t") tf = `translate3d(${(u - tail).toFixed(1)}px,0,0)`;
        else if (e === "r") tf = `translate3d(0,${(u - tail).toFixed(1)}px,0)`;
        else if (e === "b") tf = `translate3d(${(w - u - pad).toFixed(1)}px,0,0)`;
        else tf = `translate3d(0,${(h - u - pad).toFixed(1)}px,0)`;
      }
      const key = `${slotIndex}${e}${k}`;
      if (lastXform.get(key) === tf) continue;
      lastXform.set(key, tf);
      for (const el of sprites[slotIndex][e][k]) el.style.transform = tf;
    }
  }
  // A strip with no comet on it is hidden, so the compositor skips it (its
  // clip and mask cost GPU time every frame even when empty).
  for (const e of EDGES) {
    const key = `${slotIndex}${e}`;
    if (lastVacant.get(key) === !used[e]) continue;
    lastVacant.set(key, !used[e]);
    for (const el of strips[slotIndex][e]) el.classList.toggle("vacant", !used[e]);
  }
}

// -- rendering -----------------------------------------------------------------------
// Opacity is written straight onto the composited layers (not through
// inherited custom properties, which would restyle every strip), and only when
// it changes by a visible step (1/255).
const groups = (name) => [...document.querySelectorAll(`.grp.${name}`)];
const cometGroups = groups("comet");
const layers = { vis: [glow], core: groups("core"), halo: groups("halo"), bloom: groups("bloom"), flare: flareGroups,
  ccore: groups("ccore"), cglow: groups("cglow"), w0: [slots[0]], w1: [slots[1]] };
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
  setOpacity("vis", out.visibility * out.gain);
  if (off) return;

  const b = out.brightness;
  const f = Math.max(out.flare, -0.2);
  const o = out.orbit; // 0 = pulse, 1 = orbit; in between while switching
  const mix = (pulse, orbit) => pulse * (1 - o) + orbit * o;
  // Pulse (pulseLayers in glow.mjs): the level drives intensity and reach
  // (how much of the wide bloom lights), beats kick the near layers first and
  // the wide ones a little later. Orbit: the border stays softly lit and the
  // comets carry the music (brightness, beat flare). Springs overshoot a
  // little; only the final opacity is clamped.
  const p = pulseLayers(out);
  setOpacity("core", mix(p.core, 0.4 + 0.15 * b));
  setOpacity("halo", mix(p.halo, 0.12 + 0.2 * b));
  setOpacity("bloom", mix(p.bloom, 0.04 + 0.06 * b));
  const flareO = clamp(p.flare * (1 - o), 0, 1);
  setOpacity("flare", flareO);
  for (const el of flareGroups) el.classList.toggle("idle", flareO < 0.5 / 255);
  const comet = o * clamp(0.35 + 0.75 * b + 0.35 * f, 0, 1.2);
  setOpacity("ccore", comet);
  setOpacity("cglow", comet * 0.9);
  const cometsOn = comet >= 0.5 / 255;
  for (const el of cometGroups) el.classList.toggle("idle", !cometsOn);
  setOpacity("w0", out.weights[0]);
  setOpacity("w1", out.weights[1]);
  if (cometsOn) {
    out.palettes.forEach((pal, i) => { if (pal && out.weights[i] > 0.001) placeComets(i, out.phase); });
  }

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
      +out.wave.toFixed(3),
      +out.weights[0].toFixed(3), model.lastBeatMs !== traceBeat ? 1 : 0,
      +out.orbit.toFixed(3), +out.phase.toFixed(4), +out.speed.toFixed(3)]);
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
window.__glow = {
  model, trace,
  get lastOut() { return lastOut; },
  get running() { return pending; },
  setStyle(s) { model.setStyle(s); wake(); }, // dev: live style switch (as a settings change would)
};

applyReduced();
if (window.afterglowOverlay) {
  window.afterglowOverlay.onMessage(handle);
  window.afterglowOverlay.ready();
}
