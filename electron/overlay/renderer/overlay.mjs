// Glow overlay page. The main process runs the feed (web/shared/client.js) and
// forwards messages here through the preload bridge; this page turns them into
// layer opacities and comet positions, at most 60 times a second. The frame
// loop stops while nothing changes (steady glow, reduced motion, faded out).
//
// URL options (defaults until the settings message says otherwise):
// ?border=4..8 (core border px), ?motion=reduced, ?style=orbit|pulse.
//
// Settings message fields read (all optional): glow_style ("orbit" | "pulse",
// default "orbit"), glow_enabled (bool, default true), glow_brightness (0..1,
// default 1), glow_beat_sensitivity (0..1, default 0.7), glow_border_px (4..8,
// default 6), reduced_motion (bool, default false), accent_color ("album" or "#rrggbb",
// default "album": a fixed colour replaces the track's palette).

import {
  GlowModel, normStyle, edgeHeads, pulseLayers, ringStops, fadeStops, fadeAt, cometAt, layerDepths, glowTone,
} from "./glow.mjs";

const params = new URLSearchParams(location.search);
const root = document.documentElement;
const glow = document.getElementById("glow");
const slots = [...document.querySelectorAll(".slot")];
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
let shownBorder = null;
function applyBorder() {
  const bw = settingsBorder ?? queryBorder;
  if (bw === shownBorder) return;
  shownBorder = bw;
  root.style.setProperty("--bw", `${bw}px`);
  measure();
}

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
  model.setAccent(s, performance.now());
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

// -- layers ----------------------------------------------------------------------------
// Per slot (two, for the palette cross-fade): the border layers, then the
// comet layers. Soft layers have four edge strips (.e) and four corner squares
// (.k); see overlay.css.
const EDGES = ["t", "r", "b", "l"];
const CORNERS = ["tl", "tr", "br", "bl"];
const COMETS = 2;           // opposite each other; the second a little dimmer
const COMET_ALPHA = [1, 0.7];
const el = (cls, tag = "div") => {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
};

const built = slots.map((slot) => {
  const s = { groups: {}, sprites: { ccore: {}, cglow: {} }, strips: { ccore: {}, cglow: {} }, corners: {} };
  for (const name of ["flare", "bloom", "halo"]) {
    const g = el(`grp ${name} mid soft`);
    for (const e of EDGES) g.appendChild(el(`e ${e}`));
    for (const k of CORNERS) g.appendChild(el(`k ${k}`));
    s.groups[name] = g;
    slot.appendChild(g);
  }
  const core = el("grp core");
  for (const e of EDGES) core.appendChild(el(`e ${e}`));
  s.groups.core = core;
  slot.appendChild(core);
  // Comets: a sprite per comet per edge strip (faint tail -> bright head), slid
  // along the strip with translate; the glow layer adds a canvas per corner.
  for (const layer of ["cglow", "ccore"]) {
    const g = el(layer === "cglow" ? "grp comet cglow mid" : "grp comet ccore");
    for (const e of EDGES) {
      const strip = el(`e ${e}`);
      s.strips[layer][e] = strip;
      s.sprites[layer][e] = [];
      for (let k = 0; k < COMETS; k++) {
        const c = el(`cm k${k}`);
        strip.appendChild(c);
        s.sprites[layer][e].push(c);
      }
      g.appendChild(strip);
    }
    if (layer === "cglow") {
      for (const k of CORNERS) {
        const c = el(`kc ${k} vacant`, "canvas");
        g.appendChild(c);
        s.corners[k] = { node: c, ctx: c.getContext("2d"), img: null, active: false };
      }
    }
    s.groups[layer] = g;
    slot.appendChild(g);
  }
  return s;
});
const groups = (name) => built.map((s) => s.groups[name]);
const flareGroups = groups("flare");
const cometGroups = [...groups("ccore"), ...groups("cglow")];

// -- geometry and gradients -------------------------------------------------------------
// Inward falloff shared by every soft layer: --fade for the strips (0 at the
// edge -> layer depth), --rfade for the corners (radius from the inner corner
// point: value at radius r is the strip's value at depth (depth - r)).
const FADE = fadeStops(20);
const a4 = (x) => Math.max(0, x).toFixed(4);
root.style.setProperty("--fade", FADE.map(([t, a]) => `rgb(0 0 0 / ${a4(a)}) ${(t * 100).toFixed(2)}%`).join(", "));
root.style.setProperty("--rfade", FADE.slice().reverse().map(([t, a]) => `rgb(0 0 0 / ${a4(a)}) ${((1 - t) * 100).toFixed(2)}%`).join(", "));

let geo = null;
function measure() {
  const w = innerWidth;
  const h = innerHeight;
  const p = 2 * (w + h);
  const tail = Math.round(0.2 * p);
  const pad = Math.round(Math.max(24, 0.012 * p));
  const d = layerDepths(w, h, shownBorder ?? queryBorder);
  geo = { w, h, p, tail, pad, ...d };
  glow.style.setProperty("--cl", `${tail + pad}px`);
  glow.style.setProperty("--hf", `${((tail / (tail + pad)) * 100).toFixed(2)}%`);
  for (const s of built) {
    s.groups.halo.style.setProperty("--w", `${d.halo}px`);
    s.groups.bloom.style.setProperty("--w", `${d.bloom}px`);
    s.groups.flare.style.setProperty("--w", `${d.flare}px`);
    s.groups.cglow.style.setProperty("--w", `${d.bloom}px`);
    for (const k of CORNERS) {
      const c = s.corners[k];
      const n = Math.ceil(d.bloom / CORNER_SCALE); // soft content: half resolution, scaled up
      c.node.width = c.node.height = n;
      c.img = c.ctx.createImageData(n, n); // reused every frame
      c.active = false; // resizing cleared it; hidden until a comet is in it
      c.node.classList.add("vacant");
    }
  }
  cornerMaps = null;
  lastXform.clear();
  shownLook.fill(null);
}

// Per slot: the palette's border ring and comet colours, rebuilt when the
// palette or the size changes (a repaint, once).
const shownLook = [null, null];
const cometTables = [null, null];
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16} ${(n >> 8) & 255} ${n & 255} / ${a4(a)})`;
};
function applyLook(i, pal) {
  const key = `${pal.join()}|${geo.w}x${geo.h}`;
  if (shownLook[i] === key) return;
  shownLook[i] = key;
  const ring = (tone) => {
    const { fromDeg, stops } = ringStops(pal, geo.w, geo.h, 200, 48, tone);
    return `conic-gradient(from ${fromDeg}deg at 50% 50%, ${stops.map(([c, deg]) => `${c} ${deg.toFixed(2)}deg`).join(", ")})`;
  };
  slots[i].style.setProperty("--ring", ring(undefined));
  slots[i].style.setProperty("--ring-glow", ring(glowTone));
  // Comet sprite: tail end at 0, head at --hf, the light ahead fading out by 100 %.
  const { tail, pad } = geo;
  const len = tail + pad;
  const cs = [];
  for (let j = 0; j <= 24; j++) {
    const o = tail * (1 - (j / 24) ** 0.8);  // denser towards the head
    const [c, a] = cometAt(o, tail, pad, pal);
    cs.push(`${rgba(c, a)} ${(((tail - o) / len) * 100).toFixed(2)}%`);
  }
  for (let j = 1; j <= 6; j++) {
    const o = -pad * (j / 6);
    const [c, a] = cometAt(o, tail, pad, pal);
    cs.push(`${rgba(c, a)} ${(((tail - o) / len) * 100).toFixed(2)}%`);
  }
  slots[i].style.setProperty("--comet", cs.join(", "));
  // Lookup table for the corners: 1 px steps from `pad` ahead to the tail end,
  // r, g, b (0..255) and alpha (0..1).
  const n = tail + pad + 1;
  const rgb = new Uint8Array(n * 3);
  const alpha = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const [c, a] = cometAt(j - pad, tail, pad, pal);
    const v = parseInt(c.slice(1), 16);
    rgb[j * 3] = v >> 16;
    rgb[j * 3 + 1] = (v >> 8) & 255;
    rgb[j * 3 + 2] = v & 255;
    alpha[j] = a;
  }
  cometTables[i] = { rgb, alpha, n };
}
addEventListener("resize", () => { measure(); wake(); });

// -- comets (orbit style) -----------------------------------------------------------
// Positions are in "edge coordinates": u = distance of the head along the
// edge's direction of travel from its starting corner (edgeHeads). A sprite
// covers [u - tail, u + pad] there. The border line's strips: top and bottom
// span the whole edge, left and right [bw, len - bw]; the glow's strips span
// [depth, len - depth] and the corners are small canvases (drawCorners).
const lastXform = new Map();
const lastVacant = new Map();
function placeSprites(si, layer, heads, inset) {
  const { w, h, tail, pad } = geo;
  const used = { t: false, r: false, b: false, l: false };
  for (let k = 0; k < COMETS; k++) {
    for (const e of EDGES) {
      const len = e === "t" || e === "b" ? w : h;
      const lo = layer === "ccore" && (e === "t" || e === "b") ? 0 : inset; // strip span in edge coordinates
      const hi = len - lo;
      let u = heads[k][e];
      if (u > geo.p - pad) u -= geo.p; // about to enter this edge: its leading light already shows
      let tf;
      if (u - tail >= hi || u + pad <= lo) tf = "translate3d(-99999px,0,0)";
      else {
        used[e] = true;
        // sprite's near end along the strip's own x/y axis
        const pos = (e === "t" || e === "r" ? u - tail : len - u - pad) - lo;
        tf = e === "t" || e === "b" ? `translate3d(${pos.toFixed(1)}px,0,0)` : `translate3d(0,${pos.toFixed(1)}px,0)`;
      }
      const key = `${si}${layer}${e}${k}`;
      if (lastXform.get(key) === tf) continue;
      lastXform.set(key, tf);
      built[si].sprites[layer][e][k].style.transform = tf;
    }
  }
  // A strip with no comet on it is hidden, so the compositor skips it.
  for (const e of EDGES) {
    const key = `${si}${layer}${e}`;
    if (lastVacant.get(key) === !used[e]) continue;
    lastVacant.set(key, !used[e]);
    built[si].strips[layer][e].classList.toggle("vacant", !used[e]);
  }
}

// Corners of the comet glow: a small canvas per corner, filled pixel by
// pixel while a comet passes (into a reused buffer: no garbage per frame).
// Inside a corner square the comet runs on quarter circles round the square's
// inner corner point: the direction towards the edge before the corner is
// perimeter position (corner - depth), the one towards the edge after it
// (corner + depth), linear in angle between; the fade is the same radial one
// as the border's corners. Per pixel, both are looked up from maps made once
// per size. (Only one comet can be in a corner at a time: they are half the
// perimeter apart.)
const CORNER_GEO = {   // perimeter position of the corner; inner point; directions before / after
  tr: { s: (w) => w,          at: (d) => [0, d], before: [0, -1], after: [1, 0] },
  br: { s: (w, h) => w + h,   at: () => [0, 0],  before: [1, 0],  after: [0, 1] },
  bl: { s: (w, h) => 2 * w + h, at: (d) => [d, 0], before: [0, 1], after: [-1, 0] },
  tl: { s: () => 0,           at: (d) => [d, d], before: [-1, 0], after: [0, -1] },
};
const CORNER_SCALE = 2;  // corner canvases are drawn at half resolution (the glow is soft)
let cornerMaps = null; // corner -> {soff: Float32Array (perimeter offset per pixel), fade: Float32Array}
function makeCornerMaps(d) {
  const maps = {};
  const n = Math.ceil(d / CORNER_SCALE);
  const f = d / n; // screen px per canvas px
  for (const k of CORNERS) {
    const g = CORNER_GEO[k];
    const [cx, cy] = g.at(d);
    const soff = new Float32Array(n * n);
    const fade = new Float32Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const vx = (x + 0.5) * f - cx;
        const vy = (y + 0.5) * f - cy;
        const q = clamp(Math.atan2(vx * g.after[0] + vy * g.after[1], vx * g.before[0] + vy * g.before[1]) / (Math.PI / 2), 0, 1);
        soff[y * n + x] = -d + q * 2 * d;
        fade[y * n + x] = fadeAt(1 - Math.hypot(vx, vy) / d);
      }
    }
    maps[k] = { soff, fade };
  }
  return maps;
}

function drawCorners(si, phase) {
  const { w, h, p, tail, pad, bloom: d } = geo;
  const table = cometTables[si];
  if (!table) return;
  for (const k of CORNERS) {
    const c = built[si].corners[k];
    const sc = CORNER_GEO[k].s(w, h);
    let live = -1;
    let off = 0;
    for (let m = 0; m < COMETS && live < 0; m++) {
      off = ((phase + m / COMETS) * p - sc) % p; // head relative to the corner, wrapped to (-p/2, p/2]
      if (off > p / 2) off -= p;
      if (off <= -p / 2) off += p;
      if (off - tail < d && off + pad > -d) live = m;
    }
    if (live < 0) {
      if (c.active) {
        c.active = false;
        c.node.classList.add("vacant");
      }
      continue;
    }
    if (!c.active) {
      c.active = true;
      c.node.classList.remove("vacant");
    }
    cornerMaps ||= makeCornerMaps(d);
    const { soff, fade } = cornerMaps[k];
    const px = c.img.data;
    const { rgb, alpha, n } = table;
    const kA = 255 * COMET_ALPHA[live];
    for (let i = 0, j = 0; i < soff.length; i++, j += 4) {
      const idx = (off - soff[i] + pad + 0.5) | 0; // distance behind the head, + pad (|0: no Math.round)
      if (!(idx >= 0 && idx < n) || fade[i] === 0) {
        px[j + 3] = 0;
        continue;
      }
      px[j] = rgb[idx * 3];
      px[j + 1] = rgb[idx * 3 + 1];
      px[j + 2] = rgb[idx * 3 + 2];
      px[j + 3] = alpha[idx] * fade[i] * kA;
    }
    c.ctx.putImageData(c.img, 0, 0);
  }
}

function placeComets(si, phase) {
  const heads = [];
  for (let k = 0; k < COMETS; k++) heads.push(edgeHeads(phase + k / COMETS, geo.w, geo.h));
  placeSprites(si, "ccore", heads, shownBorder ?? queryBorder);
  placeSprites(si, "cglow", heads, geo.bloom);
  drawCorners(si, phase);
}

// -- rendering -----------------------------------------------------------------------
// Opacity is written straight onto the composited layers (not through
// inherited custom properties, which would restyle every strip), and only when
// it changes by a visible step (1/255).
const layers = { vis: [glow], core: groups("core"), halo: groups("halo"), bloom: groups("bloom"), flare: flareGroups,
  ccore: groups("ccore"), cglow: groups("cglow"), w0: [slots[0]], w1: [slots[1]] };
const written = new Map();
function setOpacity(name, value) {
  const q = Math.round(clamp(value, 0, 1) * 255);
  if (written.get(name) === q) return;
  written.set(name, q);
  const s = (q / 255).toFixed(4);
  for (const e of layers[name]) e.style.opacity = s;
}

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
  const pl = pulseLayers(out);
  setOpacity("core", mix(pl.core, 0.4 + 0.15 * b));
  setOpacity("halo", mix(pl.halo, 0.12 + 0.2 * b));
  setOpacity("bloom", mix(pl.bloom, 0.04 + 0.06 * b));
  const flareO = clamp(pl.flare * (1 - o), 0, 1);
  setOpacity("flare", flareO);
  for (const g of flareGroups) g.classList.toggle("idle", flareO < 0.5 / 255);
  const comet = o * clamp(0.35 + 0.75 * b + 0.35 * f, 0, 1.2);
  setOpacity("ccore", comet);
  setOpacity("cglow", comet * 0.9);
  const cometsOn = comet >= 0.5 / 255;
  for (const g of cometGroups) g.classList.toggle("idle", !cometsOn);
  setOpacity("w0", out.weights[0]);
  setOpacity("w1", out.weights[1]);

  out.palettes.forEach((pal, i) => {
    if (pal) applyLook(i, pal);
    slots[i].classList.toggle("empty", !pal || out.weights[i] <= 0.001);
  });
  if (cometsOn) {
    out.palettes.forEach((pal, i) => { if (pal && out.weights[i] > 0.001) placeComets(i, out.phase); });
  }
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

applyBorder();
applyReduced();
if (window.afterglowOverlay) {
  window.afterglowOverlay.onMessage(handle);
  window.afterglowOverlay.ready();
}
