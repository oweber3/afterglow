// Pure glow logic: no DOM, no Electron. Used by overlay.mjs and the tests.
// All times are milliseconds on one monotonic clock (performance.now()).
//
//   const m = new GlowModel();
//   m.setTrack(track, now); m.setPlayback(playing, now); m.setAudio(msg, now);
//   m.setConnected(bool, now); m.setReducedMotion(bool, now);
//   const out = m.step(now);   // {visibility, brightness, flare, weights, palettes, ...}
//   const look = frameLook(out);   // the numbers one frame writes, rounded
//
// frameLook + OutputPacer are what keeps a glow page cheap: an update at the rate
// the beat and the palette move at, and no DOM writes at all for a frame whose
// picture is the one already on screen.

export const DEFAULT_PALETTE = Object.freeze(["#e0457b", "#7b2cbf", "#3a86ff"]);

export const DEFAULTS = Object.freeze({
  steady: 0.6,              // brightness with no audio (or reduced motion)
  floor: 0.3,               // brightness = floor + range * level
  range: 0.7,
  attackMs: 40,             // level smoothing before the spring
  releaseMs: 220,
  audioStaleMs: 750,        // no audio message for this long: steady glow
  spring: Object.freeze({ stiffness: 300, damping: 20, mass: 1 }),      // brightness
  flareSpring: Object.freeze({ stiffness: 1400, damping: 40, mass: 1 }), // beat flare: peak ~100 ms
  flareHoldMs: 80,          // flare target stays at 1 this long after a beat
  minBeatGapMs: 150,        // beats closer than this are one flare
  // Pulse: a second, softer spring for the beat "wave" that lights the wide
  // layers a little after the near ones, so each beat rolls in from the edges.
  waveSpring: Object.freeze({ stiffness: 600, damping: 34, mass: 1 }),
  waveDelayMs: 40,
  waveHoldMs: 110,
  // The beat is timed, not sampled: its flare is held for 80 ms and its wave runs
  // from 40 to 150 ms after it, so a page that only looked every 200 ms would step
  // over both and show next to nothing. For this long after a beat the page takes
  // every screen frame instead of its cap, so the flare and the wave are the ones the
  // screen's own rate shows. The burst ends at a fixed time, not when the beat's
  // springs settle: at 120 BPM the beats are 500 ms apart and orbit's push outlives
  // them, so waiting for rest would leave the page uncapped for good. Orbit's push is
  // usually still easing when the burst ends; the cap draws the rest of it, and the
  // values are still exact ones, because every beat is integrated from its own
  // arrival time rather than from the frame that noticed it (GlowModel.step).
  beatShowMs: 300,          // every screen frame for this long after a beat
  reducedEaseMs: 150,       // reduced motion: plain exponential approach, no overshoot
  crossfadeMs: 800,         // palette change on track change
  pauseFadeAfterMs: 5000,   // fade out after being paused this long
  fadeOutMs: 1500,
  fadeInMs: 600,
  maxStepMs: 250,           // longer frame gaps (sleep, hidden) are clamped
  // Styles ("orbit" | "pulse" | "drift" | "ambient") and settings
  style: "orbit",
  styleFadeMs: 700,         // switching style cross-fades over this long
  beatSensitivity: 0.7,     // default; gain = sensitivity / 0.7 (1 = the pulse flare as designed)
  // Orbit
  lapMs: 7000,              // one lap of the perimeter at base speed (constant speed along the edges)
  pushSpring: Object.freeze({ stiffness: 200, damping: 18, mass: 1 }), // beat push on the speed
  pushHoldMs: 90,
  pushAmount: 1.2,          // speed multiplier added at a full-strength beat (before the spring overshoot)
  minSpeed: 0.3,            // the push spring may undershoot; never slower than this, never backwards
  // Drift
  driftSurgePeriodMs: 2600, // surge rhythm period (2-3 s)
  driftSurgePower: 2.5,     // sharpens the ~1 s surge inside each period
  driftBaseSpeed: 0.032,    // laps per second at slow glide (at default sensitivity 0.7)
  driftSurgeAmp: 0.25,      // extra laps per second at surge peak (at default sensitivity 0.7)
  seed: 0,                  // deterministic starting phases (0 = reference prototype phases)
});

export const STYLES = Object.freeze(["orbit", "pulse", "drift", "ambient"]);

// "orbit" | "pulse" | "drift" | "ambient", or null for anything else.
export function normStyle(s) {
  if (typeof s !== "string") return null;
  const v = s.trim().toLowerCase();
  return STYLES.includes(v) ? v : null;
}

const TAU = Math.PI * 2;
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

export const DRIFT_WAVES = Object.freeze([
  Object.freeze({ freq: 2, amp: 0.38, drift: 0.17, phase: 0.4 }),
  Object.freeze({ freq: 3, amp: 0.30, drift: -0.23, phase: 1.9 }),
  Object.freeze({ freq: 5, amp: 0.20, drift: 0.31, phase: 3.7 }),
  Object.freeze({ freq: 7, amp: 0.12, drift: -0.13, phase: 5.1 }),
]);

// Deterministic starting phases for Drift's summed waves. Seed 0 / unset gives
// the prototype's reference phases; any integer seed gives reproducible phases.
export function driftPhases(seed = 0) {
  const s = seed == null ? 0 : (Number(seed) | 0);
  if (s === 0) return DRIFT_WAVES.map((w) => w.phase);
  let a = (s ^ 0x9e3779b9) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return DRIFT_WAVES.map(() => next() * TAU);
}

// Drift travel speed (laps per second) at active time `tMs` and `sensitivity` (0..1).
// Calm (0.3) -> slower & gentler surges; Normal (0.7) -> prototype; Lively (1) -> faster & punchier.
export function driftSpeedAt(tMs, sensitivity = DEFAULTS.beatSensitivity, o = DEFAULTS) {
  const s = clamp(Number.isFinite(Number(sensitivity)) ? Number(sensitivity) : DEFAULTS.beatSensitivity, 0, 1);
  const base = o.driftBaseSpeed * (0.5625 + 0.625 * s);
  const amp = o.driftSurgeAmp * (s / DEFAULTS.beatSensitivity);
  const pulse = Math.pow(0.5 + 0.5 * Math.sin((tMs / o.driftSurgePeriodMs) * TAU), o.driftSurgePower);
  return base + amp * pulse;
}

// Drift opacity and half-width at perimeter fraction `u` (0..1).
export function driftSample(u, pos, tMs, phases = DRIFT_WAVES.map((w) => w.phase)) {
  const tSec = tMs * 0.001;
  let wave = 0;
  for (let k = 0; k < DRIFT_WAVES.length; k++) {
    const wv = DRIFT_WAVES[k];
    wave += wv.amp * Math.sin(TAU * wv.freq * (u - pos) + phases[k] + tSec * wv.drift);
  }
  const level = clamp((wave + 0.62) / 1.32, 0, 1);
  return {
    level,
    alpha: 0.015 + 0.985 * Math.pow(level, 1.5),
    halfWidth: 0.35 + 2.85 * Math.pow(level, 1.15),
  };
}

// The offsets that turn driftSample's waves into sin(TAU * freq * u + offset): one per
// wave, for this frame. The shader (and driftField) evaluate the waves per pixel from these.
export function driftWaveOffsets(pos, tMs, phases = DRIFT_WAVES.map((w) => w.phase)) {
  const tSec = tMs * 0.001;
  return DRIFT_WAVES.map((wv, k) => phases[k] + tSec * wv.drift - TAU * wv.freq * pos);
}

// Where the drift colours sit along the line: the palette runs once round the edge,
// carried along by the travel and slowly turning on its own.
export const driftColorShift = (pos, tMs) => pos * 0.65 - tMs * 0.001 * 0.02;

// -- drift geometry and shading ---------------------------------------------------------
// The line runs on a rounded rectangle `margin` px in from the screen edge (corner radius
// `radius`). Every pixel near the edge is given two numbers: u, how far round the line it
// is (0..1, clockwise from the middle of the right edge), and d, its distance from the line
// (positive inward). Its brightness and colour follow from those alone (driftShade), so
// the glow is one smooth field: no polygon edges, no scaled-up low-resolution copies.
// Round each corner, inside a `turn` px square, u follows the angle round the square's
// inner corner point, so it runs on without a crease from one edge to the next.
// overlay.mjs draws this per pixel in a shader; the copy here is the reference the tests
// check, and the fallback when there is no WebGL.
export const DRIFT = Object.freeze({
  margin: 6,     // the line's distance from the screen edge, px
  radius: 14,    // the line's corner radius, px
  turn: 40,      // corner squares in which u follows the angle, px
  depth: 32,     // how far in from the screen edge anything is drawn (the strips), px
  outRate: 60,   // updates a second while drift moves (it is all motion), at most the screen's
});

// The line's rounded rectangle for a w x h screen, with the arc length at the start of
// each piece, clockwise from the middle of the right edge. Null when the screen is too small.
export function driftPath(w, h, o = DRIFT) {
  const W = w - 2 * o.margin, H = h - 2 * o.margin;
  if (!(W > 40 && H > 40)) return null;
  const r = Math.min(o.radius, W * 0.45, H * 0.45);
  const turn = Math.max(r, Math.min(o.turn, W * 0.5, H * 0.5));
  const arc = Math.PI * 0.5 * r;
  const L = o.margin, T = o.margin, R = w - o.margin, B = h - o.margin;
  const sB = H / 2 - r + arc;         // bottom edge, from x = R - r going left
  const sL = sB + W - 2 * r + arc;    // left edge, from y = B - r going up
  const sT = sL + H - 2 * r + arc;    // top edge, from x = L + r going right
  const sR = sT + W - 2 * r + arc;    // right edge, from y = T + r going down
  const perim = sR + H / 2 - r;
  return { w, h, L, T, R, B, W, H, r, turn, cx: w / 2, cy: h / 2, sB, sL, sT, sR, perim };
}

// Arc length round the line of the straight edges' nearest point (p: driftPath).
function edgeS(p, edge, x, y) {
  if (edge === "r") return y >= p.cy ? y - p.cy : p.sR + (y - p.T - p.r);
  if (edge === "b") return p.sB + (p.R - p.r - x);
  if (edge === "l") return p.sL + (p.B - p.r - y);
  return p.sT + (x - p.L - p.r);
}

// The corner squares: inner corner point, the direction the line comes in from (e),
// the one it leaves towards (x), and the edges before and after.
const DRIFT_CORNERS = [
  { k: "br", at: (p) => [p.R - p.turn, p.B - p.turn], e: [1, 0], x: [0, 1], from: "r", to: "b" },
  { k: "bl", at: (p) => [p.L + p.turn, p.B - p.turn], e: [0, 1], x: [-1, 0], from: "b", to: "l" },
  { k: "tl", at: (p) => [p.L + p.turn, p.T + p.turn], e: [-1, 0], x: [0, -1], from: "l", to: "t" },
  { k: "tr", at: (p) => [p.R - p.turn, p.T + p.turn], e: [0, -1], x: [1, 0], from: "t", to: "r" },
];

// { u, d } for the point (x, y): see DRIFT above.
export function driftLocate(p, x, y) {
  // d: the rounded rectangle's signed distance, turned to positive inward.
  const qx = Math.abs(x - p.cx) - (p.W / 2 - p.r), qy = Math.abs(y - p.cy) - (p.H / 2 - p.r);
  const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - p.r;
  const d = -sdf;
  let s;
  const inR = x > p.R - p.turn, inL = x < p.L + p.turn, inB = y > p.B - p.turn, inT = y < p.T + p.turn;
  const corner = inB && inR ? 0 : inB && inL ? 1 : inT && inL ? 2 : inT && inR ? 3 : -1;
  if (corner >= 0) {
    const c = DRIFT_CORNERS[corner];
    const [ax, ay] = c.at(p);
    const vx = x - ax, vy = y - ay;
    const t = clamp(Math.atan2(vx * c.x[0] + vy * c.x[1], vx * c.e[0] + vy * c.e[1]) / (Math.PI / 2), 0, 1);
    // Where the square meets the edge before it and the edge after it.
    const s0 = edgeS(p, c.from, ax + c.e[0] * p.turn, ay + c.e[1] * p.turn);
    let s1 = edgeS(p, c.to, ax + c.x[0] * p.turn, ay + c.x[1] * p.turn);
    if (s1 < s0) s1 += p.perim; // a screen so short the top-right square reaches the lap's start
    s = s0 + (s1 - s0) * t;
  } else {
    const dr = p.R - x, dl = x - p.L, db = p.B - y, dt = y - p.T;
    const m = Math.min(dr, dl, db, dt);
    s = edgeS(p, m === dr ? "r" : m === db ? "b" : m === dl ? "l" : "t", x, y);
  }
  return { u: mod(s / p.perim, 1), d };
}

// The waves' level at u (driftSample's, from driftWaveOffsets).
export function driftLevel(u, offsets) {
  let wave = 0;
  for (let k = 0; k < DRIFT_WAVES.length; k++) wave += DRIFT_WAVES[k].amp * Math.sin(TAU * DRIFT_WAVES[k].freq * u + offsets[k]);
  return clamp((wave + 0.62) / 1.32, 0, 1);
}

const DRIFT_INNER = DRIFT.depth - DRIFT.margin; // the strips' inner edge, from the line
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// One pixel's light at distance d from the line (positive inward) where the waves' level
// is `level`. `bw`: the border setting over 6 (thickness scale); `px`: one device pixel in
// px (the line's anti-aliasing). Returns the opacities of the bright line (core) and the
// soft glow round it (glow), and how far the line's colour runs to white (hot, 0..0.5):
// the middle of a wide stretch burns white-hot.
export function driftShade(d, level, bw = 1, px = 1, out = {}) {
  const alpha = 0.015 + 0.985 * Math.pow(level, 1.5);
  const hw = (0.35 + 2.85 * Math.pow(level, 1.15)) * bw;
  const ad = Math.abs(d);
  const beyond = Math.max(0, ad - hw);         // distance past the line's own edge
  const sigma = 2.0 + 1.6 * hw, reach = 3.0 + 1.6 * hw; // a close halo and a longer, fainter tail
  let glow = alpha * (0.7 * Math.exp(-((beyond / sigma) ** 2)) + 0.3 * Math.exp(-beyond / reach));
  // Inward, the glow is gone before the strips end (depth), so they have no visible edge.
  if (d > 0) glow *= 1 - smoothstep(DRIFT_INNER - 12, DRIFT_INNER, d);
  out.core = clamp((hw - ad) / px + 0.5, 0, 1) * alpha;
  out.hot = clamp(1 - ad / Math.max(hw * 0.7, px), 0, 1) * level * 0.5;
  out.glow = glow;
  return out;
}

// Colours along the line: 256 steps round the palette (c0 -> c1 -> c2 -> c0), blended in
// OKLab, as r, g, b bytes; `tone` is vivid (the line) or glowTone (the glow). The shader and
// the CPU copy blend linearly between neighbouring steps.
export function driftColorTable(palette, tone) {
  const pal = palette.map(tone);
  const rgb = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const seg = (i / 256) * 3;
    const j = Math.min(2, Math.floor(seg));
    const v = parseInt(mixOklab(pal[j], pal[(j + 1) % 3], seg - j).slice(1), 16);
    rgb[i * 3] = v >> 16; rgb[i * 3 + 1] = (v >> 8) & 255; rgb[i * 3 + 2] = v & 255;
  }
  return rgb;
}

// The whole of it for one pixel: { u, d, level, core, hot, glow }.
export function driftField(p, x, y, offsets, bw = 1, px = 1) {
  const { u, d } = driftLocate(p, x, y);
  const level = driftLevel(u, offsets);
  return driftShade(d, level, bw, px, { u, d, level });
}

const mod = (a, n) => ((a % n) + n) % n;

// Point on the screen edge for `phase` (0..1, one lap) going clockwise from the
// top-left corner at constant speed along the perimeter (not constant angle).
export function perimeterPoint(phase, w, h) {
  const p = 2 * (w + h);
  let s = Math.round(mod(phase, 1) * p * 1e6) / 1e6; // exact at corners despite float phase
  if (s >= p) s -= p;
  if (s < w) return { edge: "t", x: s, y: 0 };
  s -= w;
  if (s < h) return { edge: "r", x: w, y: s };
  s -= h;
  if (s < w) return { edge: "b", x: w - s, y: h };
  s -= w;
  return { edge: "l", x: 0, y: h - s };
}

// Where a comet head at `phase` is relative to each edge: the distance along
// that edge's direction of travel from its starting corner (top: from the
// left, right: from the top, bottom: from the right, left: from the bottom),
// taken modulo the perimeter. A comet with a tail of length T shows on an edge
// when 0 <= u < edgeLength + T, so its tail runs around corners onto earlier edges.
export function edgeHeads(phase, w, h) {
  const p = 2 * (w + h);
  const s = mod(phase, 1) * p;
  return { t: mod(s, p), r: mod(s - w, p), b: mod(s - w - h, p), l: mod(s - 2 * w - h, p) };
}

// A 0..1 value moving linearly toward 0 or 1 over `durationMs`, eased on output.
export class Ramp {
  constructor(durationMs, value = 0) {
    this.durationMs = durationMs;
    this.v = value;
    this.target = value;
    this.lastMs = null;
  }
  advance(nowMs, target = this.target) {
    this.target = target;
    if (this.lastMs !== null && nowMs > this.lastMs) {
      const d = (nowMs - this.lastMs) / this.durationMs;
      this.v = this.target > this.v ? Math.min(this.target, this.v + d) : Math.max(this.target, this.v - d);
    }
    this.lastMs = nowMs;
    return easeInOut(this.v);
  }
  get done() {
    return this.v === this.target;
  }
}

// Smoothstep ease-in-out, 0..1 -> 0..1.
export function easeInOut(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

// One-pole smoothing with separate attack (rising) and release (falling) times.
export function smoothLevel(prev, target, dtMs, attackMs = DEFAULTS.attackMs, releaseMs = DEFAULTS.releaseMs) {
  if (!(dtMs > 0)) return prev;
  const tau = target > prev ? attackMs : releaseMs;
  if (!(tau > 0)) return target;
  return prev + (target - prev) * (1 - Math.exp(-dtMs / tau));
}

// Closed-form step response of a damped spring starting at rest at 0 with
// target 1. Underdamped springs overshoot 1, then settle.
export function springAt(tMs, { stiffness = 300, damping = 20, mass = 1 } = {}) {
  if (tMs <= 0) return 0;
  const t = tMs / 1000;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const s = w0 * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * w0 + s;
  const r2 = -zeta * w0 - s;
  return 1 + (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r1 - r2);
}

// Advance a spring {x, v} toward `target` by dtMs. Underdamped springs use the
// exact solution (any frame rate gives the same curve); others fall back to
// semi-implicit Euler in 0.5 ms substeps. Returns a new state.
export function springStep(state, target, dtMs, { stiffness = 300, damping = 20, mass = 1 } = {}) {
  let { x, v } = state;
  const t = clamp(dtMs, 0, DEFAULTS.maxStepMs) / 1000;
  if (t <= 0) return { x, v };
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const y0 = x - target;
    const e = Math.exp(-zeta * w0 * t);
    const c = Math.cos(wd * t);
    const s = Math.sin(wd * t);
    return {
      x: target + e * (y0 * c + ((v + zeta * w0 * y0) / wd) * s),
      v: e * (v * c - ((zeta * w0 * v + w0 * w0 * y0) / wd) * s),
    };
  }
  let left = t;
  while (left > 1e-9) {
    const h = Math.min(left, 0.0005);
    const a = (stiffness * (target - x) - damping * v) / mass;
    v += a * h;
    x += v * h;
    left -= h;
  }
  return { x, v };
}

export function isColor(c) {
  return typeof c === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c);
}

export const SIDES = Object.freeze(["top", "right", "bottom", "left"]);

// track.palette_sides ({top, right, bottom, left} of #rgb/#rrggbb lists, clockwise)
// or null when missing/invalid (ambient then falls back to paletteOf(track)).
export function sidesOf(track) {
  if (!track || !track.palette_sides || typeof track.palette_sides !== "object") return null;
  const out = {};
  for (const side of SIDES) {
    const raw = track.palette_sides[side];
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const colors = raw.filter(isColor);
    if (colors.length !== raw.length) return null;
    out[side] = colors;
  }
  return out;
}
// track.palette (3 colors), else track.color, else the default palette.
export function paletteOf(track) {
  if (!track) return null;
  const p = Array.isArray(track.palette) ? track.palette.filter(isColor) : [];
  if (p.length >= 3) return p.slice(0, 3);
  const base = p.length ? p : isColor(track.color) ? [track.color] : [];
  if (!base.length) return DEFAULT_PALETTE.slice();
  const out = base.slice();
  for (let i = 0; out.length < 3; i++) out.push(base[i % base.length]);
  return out;
}

// -- fixed accent colour ----------------------------------------------------------
// COPIED from web/shared/prefs.js (fixedAccent, paletteFromAccent and their helpers): the
// overlay page cannot import web/shared over file://. Keep them in step with that file;
// test/accent.test.mjs checks both give the same results.
const MIN_BRIGHTNESS = 0.55; // every colour must stay visible on black, as in afterglow/color.py

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}
function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}
function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

// A 3-colour palette from one colour: [the colour, a hue-shifted companion, a lighter
// opposite-shifted one], all lifted to at least the backend's minimum brightness so they glow
// on black. The first entry is the accent itself (lifted if it was too dark).
export function paletteFromAccent(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const [h, s, v] = rgbToHsv(hexToRgb(hex));
  const lift = (x) => Math.max(x, MIN_BRIGHTNESS);
  const main = rgbToHex(hsvToRgb(h, s, lift(v)));
  const second = rgbToHex(hsvToRgb(h + 28, s, lift(v * 0.85)));
  const third = rgbToHex(hsvToRgb(h - 28, s * 0.5, 1));
  return [main, second, third];
}

// accent_color: "#rrggbb" (any case) -> lower-case hex; "album" or anything else -> null.
export function fixedAccent(settings) {
  const v = settings ? settings.accent_color : undefined;
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null;
}

const samePalette = (a, b) => !!a && !!b && a.length === b.length && a.every((c, i) => c.toLowerCase() === b[i].toLowerCase());
const sameSides = (a, b) => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return SIDES.every((s) => samePalette(a[s], b[s]));
};

// Two palette slots cross-faded linearly (eased on output) over `durationMs`.
export class Crossfade {
  constructor(durationMs = DEFAULTS.crossfadeMs) {
    this.durationMs = durationMs;
    this.palettes = [null, null];
    this.sides = [null, null];
    this.target = 0;      // slot fading in (or fully shown)
    this.w = 1;           // linear weight of the target slot, 0..1
    this.lastMs = null;
  }

  // Show `palette` (and optional `sides`). `instant` skips the fade (first palette, glow invisible).
  set(palette, nowMs, instant = false, sides = null) {
    this.advance(nowMs);
    if (samePalette(palette, this.palettes[this.target]) && sameSides(sides, this.sides[this.target])) return false;
    if (instant || !this.palettes[this.target]) {
      this.palettes[this.target] = palette;
      this.sides[this.target] = sides;
      this.palettes[1 - this.target] = null;
      this.sides[1 - this.target] = null;
      this.w = 1;
      return true;
    }
    // Fade into the slot that is showing less (fully hidden once a fade is done).
    const other = 1 - this.target;
    if (this.w >= 0.5) {
      this.target = other;
      this.w = 1 - this.w;
    }
    this.palettes[this.target] = palette;
    this.sides[this.target] = sides;
    return true;
  }

  advance(nowMs) {
    if (this.lastMs !== null && nowMs > this.lastMs) {
      this.w = Math.min(1, this.w + (nowMs - this.lastMs) / this.durationMs);
    }
    this.lastMs = nowMs;
    if (this.w >= 1) {
      this.palettes[1 - this.target] = null;
      this.sides[1 - this.target] = null;
    }
  }

  // Eased weights per slot; they always add up to 1.
  weights() {
    const e = easeInOut(this.w);
    return this.target === 0 ? [e, 1 - e] : [1 - e, e];
  }

  get done() {
    return this.w >= 1;
  }
}

// Pulse look: layer opacities (before glow_brightness and the fades) from the
// model's output. The level drives both intensity and reach: quiet music
// lights little more than the border and a short halo, loud music fills the
// wide bloom too. Beats kick the near layers first (flare, ~80 ms) and the
// wide ones a little later (wave, ~155 ms), so the kick rolls inward.
export const PULSE = Object.freeze({
  levelLo: 0.15,            // smoothed level at which the glow is at its quietest
  levelHi: 0.9,             // ... and at its fullest
});

// Smoothed level (0..1, may overshoot slightly with the spring) from the
// brightness the model reports (floor + range * level).
export function energyOf(brightness, o = DEFAULTS) {
  const level = (brightness - o.floor) / o.range;
  return clamp((level - PULSE.levelLo) / (PULSE.levelHi - PULSE.levelLo), -0.1, 1.15);
}

export function pulseLayers({ brightness, flare = 0, wave = 0 }, o = DEFAULTS) {
  const e = energyOf(brightness, o);
  const fN = Math.max(flare, -0.2);
  const fW = Math.max(wave, -0.2);
  return {
    core: 0.55 + 0.45 * e + 0.3 * fN,
    halo: 0.2 + 0.75 * e + 0.45 * fN,
    bloom: 0.03 + 0.62 * Math.max(e, 0) ** 1.2 + 0.35 * (fN + fW) / 2,
    flare: 0.8 * fW,
  };
}

// Ambient look: fuller glow than pulse's quiet rest (a strong halo and a bloom
// reaching ~10 % inward). CSS drives the slow edge shimmer and per-edge breathing;
// smoothed audio level (`out.brightness`) nudges halo and bloom gently when loud,
// with zero beat flashes. No audio / reduced motion keeps { core: 1, halo: 0.95, bloom: 0.8 }.
export function ambientLayers(out = null, o = DEFAULTS) {
  const base = { core: 1, halo: 0.95, bloom: 0.8 };
  if (!out || out.reduced || typeof out.brightness !== "number") return base;
  const span = o.floor + o.range - o.steady;
  if (!(span > 0)) return base;
  const d = clamp((out.brightness - o.steady) / span, -0.75, 1);
  if (Math.abs(d) < 1e-6) return base;
  return {
    core: 1,
    halo: clamp(base.halo + (d >= 0 ? 0.05 : 0.06) * d, 0.88, 1),
    bloom: clamp(base.bloom + (d >= 0 ? 0.14 : 0.10) * d, 0.70, 0.94),
  };
}

// Beats held for the next step: at most one per minBeatGapMs inside a step of at most
// maxStepMs, so two or three; a page that was not stepping at all keeps the newest.
const MAX_QUEUED_BEATS = 4;

export class GlowModel {
  constructor(options = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.reduced = false;
    this.connected = false;
    this.track = null;
    this.accent = null;               // fixed accent_color palette, or null: follow the album
    this.playing = false;
    this.pausedSinceMs = -Infinity;   // -Infinity: hidden (never seen playing)
    this.rawLevel = 0;
    this.level = 0;                   // smoothed
    this.lastAudioMs = -Infinity;
    this.lastBeatMs = -Infinity;
    this.beatQueue = [];              // beats that arrived since the last step (their own times)
    this.beatAtMs = -Infinity;        // the beat the model has integrated up to
    this.bright = { x: this.o.steady, v: 0 };
    this.flare = { x: 0, v: 0 };
    this.wave = { x: 0, v: 0 };
    this.vis = 0;                     // linear 0..1
    this.fade = new Crossfade(this.o.crossfadeMs);
    this.lastMs = null;
    // settings
    this.style = normStyle(this.o.style) || "orbit";
    this.enabled = true;
    this.brightnessScale = 1;
    this.beatGain = 1;
    this.setBeatSensitivity(this.o.beatSensitivity);
    // orbit
    this.orbit = new Ramp(this.o.styleFadeMs, this.style === "orbit" ? 1 : 0);
    this.phase = 0;
    this.push = { x: 0, v: 0 };
    // drift
    this.drift = new Ramp(this.o.styleFadeMs, this.style === "drift" ? 1 : 0);
    this.driftPos = 0;
    this.driftTimeMs = 0;
    this.driftPhases = driftPhases(this.o.seed);
    // ambient
    this.ambient = new Ramp(this.o.styleFadeMs, this.style === "ambient" ? 1 : 0);
  }

  // -- settings ---------------------------------------------------------------
  setStyle(style) {
    const s = normStyle(style);
    if (s) this.style = s;
    this._snapIfHidden();
  }

  // Nothing on screen yet (startup, faded out): switch looks without a fade.
  _snapIfHidden() {
    if (this.vis > 0) return;
    if (this.orbit) this.orbit.v = this.orbit.target = this.orbitTarget();
    if (this.drift) this.drift.v = this.drift.target = this.driftTarget();
    if (this.ambient) this.ambient.v = this.ambient.target = this.ambientTarget();
  }

  setEnabled(enabled) {
    this.enabled = enabled !== false;
  }

  // 0..1 multiplier on the whole glow.
  setBrightness(x) {
    const n = Number(x);
    this.brightnessScale = Number.isFinite(n) ? clamp(n, 0, 1) : 1;
  }

  // 0..1: how strongly beats flare (pulse) or push (orbit), and travel/surge energy in drift.
  // The default (0.7) gives gain 1; 0 turns beats/surges off.
  setBeatSensitivity(x) {
    const n = Number(x);
    const s = Number.isFinite(n) ? clamp(n, 0, 1) : DEFAULTS.beatSensitivity;
    this.sensitivity = s;
    this.beatGain = s / DEFAULTS.beatSensitivity;
  }

  orbitTarget() {
    return this.style === "orbit" && !this.reduced ? 1 : 0;
  }

  driftTarget() {
    return this.style === "drift" && !this.reduced ? 1 : 0;
  }

  ambientTarget() {
    return this.style === "ambient" ? 1 : 0;
  }

  ignoresAudio() {
    return this.reduced;
  }

  // Do beats move this look? Pulse and orbit flare and push; ambient has no beat
  // flashes, and reduced motion has nothing.
  beatsOn() {
    return !this.reduced && this.style !== "ambient";
  }

  // A beat is on screen: the page takes every screen frame while this is true, so the
  // beat's flare and wave are the ones the screen's own rate shows, whatever its cap.
  // The burst is a fixed beatShowMs rather than "until the beat has settled": at
  // 120 BPM orbit's push is still easing when the next beat arrives, so waiting for
  // rest would take every frame, which is the cost the cap exists to avoid. What the
  // push still has to ease after the burst is drawn at the cap's rate, and its values
  // are the exact ones at those instants: the interval a beat landed in is cut at the
  // beat's own time (step), so the curve never depends on when the page last looked.
  beatLive(nowMs) {
    return this.beatsOn() && nowMs - this.lastBeatMs < this.o.beatShowMs;
  }

  isAudioSettled(nowMs) {
    if (this.reduced) return true;
    if (this.style !== "ambient" || !this.ambient.done || !this.orbit.done || !this.drift.done ||
        this.orbit.v !== 0 || this.drift.v !== 0) {
      return false;
    }
    const bt = this.brightnessTarget(nowMs);
    return (
      Math.abs(this.level - this.rawLevel) < 1e-3 &&
      Math.abs(this.bright.x - bt) < 1e-3 &&
      Math.abs(this.bright.v) < 1e-3
    );
  }

  // -- inputs -----------------------------------------------------------------
  setConnected(connected, nowMs) {
    if (connected === this.connected) return;
    this.connected = connected;
    if (!connected) this._pause(nowMs);
  }

  setTrack(track, nowMs) {
    this.track = track || null;
    if (!this.track) {
      this._pause(nowMs);
      return;
    }
    this._showPalette(nowMs);
  }

  // accent_color from settings: "#rrggbb" fixes the palette, anything else follows the album.
  // A change cross-fades like a track change.
  setAccent(settings, nowMs) {
    const pal = paletteFromAccent(fixedAccent(settings));
    const same = pal ? this.accent && samePalette(pal, this.accent) : !this.accent;
    if (same) return;
    this.accent = pal;
    if (this.track) this._showPalette(nowMs);
  }

  _showPalette(nowMs) {
    const pal = this.accent || paletteOf(this.track);
    const sides = this.accent ? null : sidesOf(this.track);
    this.fade.set(pal, nowMs, this.vis <= 0, sides);
  }

  setPlayback(playing, nowMs) {
    if (playing) {
      this.playing = true;
      return;
    }
    if (this.playing) this._pause(nowMs);
  }

  _pause(nowMs) {
    if (this.playing) this.pausedSinceMs = nowMs;
    this.playing = false;
  }

  setAudio(msg, nowMs) {
    if (!msg) return;
    const level = Number(msg.level);
    this.rawLevel = Number.isFinite(level) ? clamp(level, 0, 1) : 0;
    if (this.lastAudioMs === -Infinity || nowMs - this.lastAudioMs > this.o.audioStaleMs) {
      this.level = this.rawLevel; // first message after a gap: no slow ramp from 0
    }
    this.lastAudioMs = nowMs;
    if (msg.beat === true && this.playing && !this.reduced && this.style !== "ambient" &&
        this.beatGain > 0 && nowMs - this.lastBeatMs >= this.o.minBeatGapMs) {
      this.lastBeatMs = nowMs;
      // The beat's own time, for the frame that steps over it: its flare, wave and push
      // start there, not where that frame happens to land.
      if (this.beatQueue.length >= MAX_QUEUED_BEATS) this.beatQueue.shift();
      this.beatQueue.push(nowMs);
    }
  }

  setReducedMotion(reduced) {
    this.reduced = !!reduced;
    if (this.reduced) {
      this.flare = { x: 0, v: 0 };
      this.wave = { x: 0, v: 0 };
      this.lastBeatMs = -Infinity;
      this.beatQueue.length = 0;
    }
    this._snapIfHidden();
  }

  // -- derived ----------------------------------------------------------------
  audioLive(nowMs) {
    return nowMs - this.lastAudioMs <= this.o.audioStaleMs;
  }

  // Should the glow be shown at all right now?
  shown(nowMs) {
    if (!this.enabled) return false;
    if (!this.connected || !this.track) {
      return this.pausedSinceMs > -Infinity && nowMs - this.pausedSinceMs < this.o.pauseFadeAfterMs;
    }
    if (this.playing) return true;
    return nowMs - this.pausedSinceMs < this.o.pauseFadeAfterMs;
  }

  brightnessTarget(nowMs) {
    if (this.reduced || !this.audioLive(nowMs)) return this.o.steady;
    return this.o.floor + this.o.range * this.level;
  }

  // -- per frame --------------------------------------------------------------
  step(nowMs) {
    const prevMs = this.lastMs;
    const dt = prevMs === null ? 0 : clamp(nowMs - prevMs, 0, this.o.maxStepMs);
    this.lastMs = nowMs;
    const o = this.o;
    const beatsOn = this.beatsOn();
    const levelOn = !this.reduced;

    if (this.audioLive(nowMs)) this.level = smoothLevel(this.level, this.rawLevel, dt, o.attackMs, o.releaseMs);

    const bt = this.brightnessTarget(nowMs);
    if (this.reduced) {
      const k = dt > 0 ? 1 - Math.exp(-dt / o.reducedEaseMs) : 0;
      this.bright = { x: this.bright.x + (bt - this.bright.x) * k, v: 0 };
    } else {
      this.bright = springStep(this.bright, bt, dt, o.spring);
    }

    const show = this.shown(nowMs);
    if (show) this.vis = Math.min(1, this.vis + dt / o.fadeInMs);
    else this.vis = Math.max(0, this.vis - dt / o.fadeOutMs);

    this.fade.advance(nowMs);
    const orbitW = this.orbit.advance(nowMs, this.orbitTarget());
    const driftW = this.drift.advance(nowMs, this.driftTarget());
    const ambientW = this.ambient.advance(nowMs, this.ambientTarget());
    const hidden = !show && this.vis <= 0;

    // A beat that landed inside this interval starts its flare, its wave and the push at
    // its own time, never at the interval's start: a page that last looked 50 ms (or 200)
    // ago would otherwise hand all of that time to a beat it has only just heard, and the
    // first value after a beat would depend on the update rate. So the interval is cut
    // where each beat landed, and every piece runs with the beat that is in force during
    // it: before the first cut the one from the last step, after it the new one.
    // After a long gap (a hidden window, a stalled frame) dt is capped: the interval
    // integrated is the last dt of the gap, ending now, so a beat heard just before this
    // frame still starts here. A beat earlier in the gap counts as the one in force.
    const endMs = prevMs === null ? nowMs : Math.max(nowMs, prevMs + dt);
    const startMs = endMs - dt;
    const orbitOn = orbitW > 0 && !hidden;
    let atMs = startMs;
    let beatMs = this.beatAtMs;
    for (const cutMs of this.beatQueue) {
      if (cutMs <= startMs && (prevMs === null || cutMs > prevMs)) { beatMs = cutMs; continue; }
      if (!(cutMs > startMs && cutMs <= endMs)) continue;
      this._beatStep(cutMs - atMs, cutMs, beatMs, orbitOn);
      atMs = cutMs;
      beatMs = cutMs;
    }
    const speed = this._beatStep(endMs - atMs, endMs, beatMs, orbitOn);
    this.beatQueue.length = 0;
    // The beat the model has integrated up to, for the next frame's first piece. A beat
    // stamped ahead of the clock (a dev harness holding the flare at its peak) counts as now.
    this.beatAtMs = Math.min(this.lastBeatMs, nowMs);

    let driftSpeed = 0;
    if (driftW > 0 && !hidden && !this.reduced) {
      this.driftTimeMs += dt;
      driftSpeed = driftSpeedAt(this.driftTimeMs, this.sensitivity, o);
      this.driftPos = mod(this.driftPos + (dt * 0.001) * driftSpeed, 1);
    }

    const settled = hidden || (
      Math.abs(this.bright.x - bt) < 1e-3 && Math.abs(this.bright.v) < 1e-3 &&
      Math.abs(this.flare.x) < 1e-3 && Math.abs(this.flare.v) < 1e-3 &&
      Math.abs(this.wave.x) < 1e-3 && Math.abs(this.wave.v) < 1e-3 &&
      (!beatsOn || nowMs - this.lastBeatMs >= Math.max(o.flareHoldMs, o.pushHoldMs, o.waveDelayMs + o.waveHoldMs)) &&
      this.fade.done && this.vis >= 1 &&
      orbitW <= 0 && this.orbit.done &&   // comets always move
      driftW <= 0 && this.drift.done &&   // drift always moves unless reduced/hidden
      this.ambient.done &&
      (!levelOn || !this.audioLive(nowMs) || Math.abs(this.level - this.rawLevel) < 1e-3));

    return {
      visibility: easeInOut(this.vis),
      gain: this.brightnessScale,  // glow_brightness, multiply the whole glow by it
      brightness: this.bright.x,   // may overshoot a little
      flare: this.flare.x,         // 0 at rest, ~beatGain at peak, may overshoot/undershoot
      wave: this.wave.x,           // the slower beat wave (pulse's wide layers), peaks ~0.95 * beatGain
      weights: this.fade.weights(),
      palettes: this.fade.palettes.slice(),
      sides: this.fade.sides.slice(),
      orbit: orbitW,               // 0..1 orbit style weight (cross-fades)
      drift: driftW,               // 0..1 drift style weight (cross-fades)
      ambient: ambientW,           // 0..1 ambient style weight (cross-fades)
      phase: this.phase,           // comet head position, 0..1 around the perimeter
      speed,                       // current lap speed multiplier (1 = base)
      driftPos: this.driftPos,     // drift pattern position, 0..1 around the perimeter
      driftSpeed,                  // current drift speed in laps/sec (0 when reduced/hidden)
      driftTimeMs: this.driftTimeMs,
      driftPhases: this.driftPhases,
      reduced: this.reduced,
      shown: show,
      // A beat is on screen (beatLive): the page takes every screen frame, whatever its
      // update rate, for beatShowMs after the beat.
      beatLive: this.beatLive(nowMs),
      // Nothing will change until the next input or `wakeAtMs` (the pause
      // timer, or audio going stale): the renderer may stop its frame loop.
      settled,
      wakeAtMs: hidden ? null : this._nextTimer(nowMs, show),
    };
  }

  // One piece of a frame: the beat's three springs advanced by `pieceMs` and ending at
  // `atMs`, with `beatMs` the beat in force during it (whose flare, wave and push
  // windows apply). The comets move on by the speed the push leaves behind. Returns that
  // speed, which is the frame's speed once the last piece has run.
  _beatStep(pieceMs, atMs, beatMs, orbitOn) {
    const o = this.o;
    if (this.reduced) {
      this.flare = { x: 0, v: 0 };
      this.wave = { x: 0, v: 0 };
      this.push = { x: 0, v: 0 };
    } else {
      const beatsOn = this.beatsOn();
      const since = atMs - beatMs;
      const flareOn = beatsOn && since < o.flareHoldMs;
      this.flare = springStep(this.flare, flareOn ? this.beatGain : 0, pieceMs, o.flareSpring);
      const waveOn = beatsOn && since >= o.waveDelayMs && since < o.waveDelayMs + o.waveHoldMs;
      this.wave = springStep(this.wave, waveOn ? this.beatGain : 0, pieceMs, o.waveSpring);
      const pushOn = beatsOn && since < o.pushHoldMs;
      this.push = springStep(this.push, pushOn ? o.pushAmount * this.beatGain : 0, pieceMs, o.pushSpring);
    }
    const speed = Math.max(o.minSpeed, 1 + this.push.x);
    if (orbitOn) this.phase = mod(this.phase + (pieceMs / o.lapMs) * speed, 1);
    return speed;
  }

  _nextTimer(nowMs, show) {
    const t = [];
    if (show && !this.playing && this.pausedSinceMs > -Infinity) t.push(this.pausedSinceMs + this.o.pauseFadeAfterMs);
    if (this.audioLive(nowMs) && !this.reduced) t.push(this.lastAudioMs + this.o.audioStaleMs + 1);
    return t.length ? Math.min(...t) : null;
  }

  // Faded out and staying out: audio messages need no frames.
  isHidden(nowMs) {
    return this.vis <= 0 && !this.shown(nowMs);
  }
}

// -- look: colours, falloff, comet profile (pure; used to build the gradients) --------

const hexRgb = (hex) => {
  let h = hex.slice(1);
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLin = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

// sRGB hex -> OKLab [L, a, b] (Björn Ottosson's matrices).
export function hexToOklab(hex) {
  const [r, g, b] = hexRgb(hex).map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// OKLab -> linear sRGB (may be out of gamut).
function oklabToLin([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
const inGamut = (rgb) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

// OKLab -> "#rrggbb", reducing chroma (keeping lightness and hue) until it fits sRGB.
export function oklabToHex(lab) {
  let [L, a, b] = lab;
  let rgb = oklabToLin([L, a, b]);
  for (let k = 0; k < 30 && !inGamut(rgb); k++) {
    a *= 0.92;
    b *= 0.92;
    rgb = oklabToLin([L, a, b]);
  }
  return "#" + rgb.map((c) => Math.round(clamp(fromLin(clamp(c, 0, 1)), 0, 1) * 255).toString(16).padStart(2, "0")).join("");
}

export const LOOK = Object.freeze({
  minL: 0.64,        // OKLab lightness range for glow colours: dark palette colours are lifted
  maxL: 0.79,        // (a glow can't be dark) and near-whites pulled down so they stay coloured
  minChroma: 0.12,   // coloured (not grey) palette entries get at least this much chroma
  greyChroma: 0.03,  // below this a colour counts as grey and keeps its (lack of) hue
  headWhite: 0.22,   // comet head: this much white mixed in (OKLab), so it stays coloured
  glowL: [0.58, 0.72], // the soft inward glow: deeper and more saturated than the line, so a
  glowChroma: 0.17,    // pale palette colour glows as colour, not as grey haze over black
});

// A palette colour made fit to glow on black: lightness kept within LOOK's
// range, colour kept vivid (no muddy greys from dark palette entries, no
// near-white that reads as plain white).
export function vivid(hex) {
  const [L, a, b] = hexToOklab(hex);
  const C = Math.hypot(a, b);
  const L2 = clamp(L, LOOK.minL, LOOK.maxL);
  if (C < LOOK.greyChroma) return oklabToHex([L2, a, b]);
  const C2 = Math.max(C, LOOK.minChroma) / C;
  return oklabToHex([L2, a * C2, b * C2]);
}

// The tone of a palette colour for the soft inward glow layers.
export function glowTone(hex) {
  const [L, a, b] = hexToOklab(hex);
  const C = Math.hypot(a, b);
  const L2 = clamp(L, LOOK.glowL[0], LOOK.glowL[1]);
  if (C < LOOK.greyChroma) return oklabToHex([L2, a, b]);
  const k = Math.max(C, LOOK.glowChroma) / C;
  return oklabToHex([L2, a * k, b * k]);
}

export function mixOklab(hexA, hexB, t) {
  const A = hexToOklab(hexA);
  const B = hexToOklab(hexB);
  return oklabToHex(A.map((v, i) => v + (B[i] - v) * t));
}

function perimeterStopAngles(w, h, fromDeg, n, colorAt) {
  const cx = w / 2;
  const cy = h / 2;
  const P = 2 * (w + h);
  const angleOf = (x, y) => mod((Math.atan2(x - cx, cy - y) * 180) / Math.PI, 360);
  // perimeter position of the start direction
  const rad = (fromDeg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const k = Math.min(dx ? (dx > 0 ? w - cx : -cx) / dx : Infinity, dy ? (dy > 0 ? h - cy : -cy) / dy : Infinity);
  const sx = cx + dx * k;
  const sy = cy + dy * k;
  let s0;
  if (sy <= 1e-6) s0 = sx;
  else if (sx >= w - 1e-6) s0 = w + sy;
  else if (sy >= h - 1e-6) s0 = w + h + (w - sx);
  else s0 = 2 * w + h + (h - sy);
  s0 = mod(s0, P);
  const stops = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const s = i === n ? s0 : mod(s0 + f * P, P);
    const { x, y } = perimeterPoint(s / P, w, h);
    // Stop 0 is the start direction itself (0); computed, float error can put it at 359.99..
    let deg = i === 0 ? 0 : i === n ? 360 : mod(angleOf(x, y) - fromDeg, 360);
    if (i > 0 && i < n && deg > 350 && i < n / 2) deg = 0; // same float wrap just after the start
    if (i > 0 && deg < stops[i - 1][1]) deg = stops[i - 1][1];
    stops.push([colorAt(f, s), deg]);
  }
  return { fromDeg, stops };
}

// Colour stops for the border's conic gradient: the (vivid) palette runs
// evenly along the perimeter, c0 -> c1 -> c2 -> c0, starting at the edge
// point in direction `fromDeg` (CSS angle: 0 = up, clockwise). Stops are
// placed by perimeter length, not by angle, so the colours flow at the same
// pace along long and short edges. Returns {fromDeg, stops: [[hex, deg]]}
// with degrees from fromDeg, 0..360, the last stop equal to the first (no seam).
// `tone` maps each palette colour first (vivid for the line, glowTone for the glow).
export function ringColorAt(palette, s, w, h, tone = vivid) {
  const pal = tone ? palette.map(tone) : palette;
  const P = 2 * (w + h);
  const seg = (mod(s, P) / P) * 3;
  const j = Math.min(2, Math.floor(seg));
  return mixOklab(pal[j], pal[(j + 1) % 3], seg - j);
}

export function ringStops(palette, w, h, fromDeg = 200, n = 48, tone = vivid) {
  const pal = palette.map(tone);
  return perimeterStopAngles(w, h, fromDeg, n, (f) => {
    const seg = f * 3;
    const j = Math.min(2, Math.floor(seg));
    return mixOklab(pal[j], pal[(j + 1) % 3], seg - j);
  });
}

function sampleSideArray(arr, prevArr, nextArr, u) {
  const k = arr.length;
  const x = u * k - 0.5;
  if (x < 0) return mixOklab(prevArr[prevArr.length - 1], arr[0], x + 1);
  if (x >= k - 1) return mixOklab(arr[k - 1], nextArr[0], x - (k - 1));
  const idx = Math.floor(x);
  return mixOklab(arr[idx], arr[idx + 1], x - idx);
}

// Color at perimeter distance `s` (clockwise from top-left) for the ambient
// style, blending smoothly along each edge and around corners in OKLab.
export function ambientColorAt(sides, s, w, h, tone = vivid) {
  const pal = tone ? {
    top: sides.top.map(tone),
    right: sides.right.map(tone),
    bottom: sides.bottom.map(tone),
    left: sides.left.map(tone),
  } : sides;
  const P = 2 * (w + h);
  let d = mod(s, P);
  if (d < w) return sampleSideArray(pal.top, pal.left, pal.right, d / w);
  d -= w;
  if (d < h) return sampleSideArray(pal.right, pal.top, pal.bottom, d / h);
  d -= h;
  if (d < w) return sampleSideArray(pal.bottom, pal.right, pal.left, d / w);
  d -= w;
  return sampleSideArray(pal.left, pal.bottom, pal.top, d / h);
}

// Colour stops for the ambient border's conic gradient: each screen edge gets
// the colors sampled from the matching side of the album cover, blended in OKLab.
export function ambientRingStops(sides, w, h, fromDeg = 200, n = 96, tone = vivid) {
  const toned = tone ? {
    top: sides.top.map(tone),
    right: sides.right.map(tone),
    bottom: sides.bottom.map(tone),
    left: sides.left.map(tone),
  } : sides;
  return perimeterStopAngles(w, h, fromDeg, n, (_f, s) => ambientColorAt(toned, s, w, h, null));
}

const EDGE_DIRS = Object.freeze({ t: "to right", r: "to bottom", b: "to left", l: "to top" });

// Linear-gradient stops for an oversized, gently drifting ambient edge strip.
// Endpoints are padded inside [padPct, 100 - padPct] so CSS translate3d drift
// never creates a seam against the fixed corner squares at `inset`.
export function ambientEdgeStops(source, edge, w, h, inset = 0, n = 32, tone = vivid, padPct = 21) {
  const dir = EDGE_DIRS[edge];
  if (!dir) throw new Error(`unknown edge ${edge}`);
  const isHoriz = edge === "t" || edge === "b";
  const span = Math.max(1, (isHoriz ? w : h) - 2 * inset);
  const startS = edge === "t" ? inset
    : edge === "r" ? w + inset
    : edge === "b" ? w + h + inset
    : 2 * w + h + inset;
  const isPal = Array.isArray(source);
  const toned = isPal
    ? (tone ? source.map(tone) : source)
    : (tone ? {
      top: source.top.map(tone),
      right: source.right.map(tone),
      bottom: source.bottom.map(tone),
      left: source.left.map(tone),
    } : source);
  const stops = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const pct = padPct + (100 - 2 * padPct) * t;
    const s = startS + t * span;
    const hex = isPal ? ringColorAt(toned, s, w, h, null) : ambientColorAt(toned, s, w, h, null);
    stops.push([hex, pct]);
  }
  return { dir, stops };
}

// Inward falloff of the soft glow layers: 1 at the edge, 0 at the layer's
// depth, smooth (zero slope) at the inner end so there's no visible inner edge.
export function fadeAt(t) {
  const x = clamp(t, 0, 1);
  return (1 - x) ** 2.2;
}

// [t, alpha] stops for the falloff, denser near the edge where it changes fastest.
export function fadeStops(n = 20) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) ** 1.35;
    out.push([t, fadeAt(t)]);
  }
  return out;
}

// Orbit comet along the perimeter, by distance `o` behind the head (px;
// negative = ahead of it). Returns [hexColour, alpha]. The tail fades in
// softly from nothing (zero slope at its end), the head is the brightest
// point, a little whiter than c0, and the light ahead of it falls off softly.
export function cometAt(o, tail, pad, palette) {
  const pal = palette.map(vivid);
  if (o < 0) {
    const x = -o / pad;
    return [mixOklab(pal[0], "#ffffff", LOOK.headWhite), x >= 1 ? 0 : (1 - x * x) ** 2];
  }
  const t = clamp(o / tail, 0, 1);
  const alpha = (1 - t) ** 2 * (1 - 0.15 * t);
  let colour;
  if (t < 0.04) colour = mixOklab(mixOklab(pal[0], "#ffffff", LOOK.headWhite), pal[0], t / 0.04);
  else if (t < 0.45) colour = mixOklab(pal[0], pal[1], (t - 0.04) / 0.41);
  else colour = mixOklab(pal[1], pal[2], Math.min(1, (t - 0.45) / 0.55));
  return [colour, alpha];
}

// -- page layout: the border bands ---------------------------------------------------
// Nothing is ever drawn further in than the deepest layer (flare), so the glow
// page is built as four edge bands. Every layer is built inside the band it
// draws in, so no composited layer is bigger than that band: a full-screen layer
// of transparent pixels still costs the GPU its whole area every frame.
export const BANDS = Object.freeze(["t", "r", "b", "l"]);

// Which pieces of a layer fall in which band. Soft layers have an edge strip
// (.e) along each side and a corner square (.k) at each end of the top and
// bottom ones; the core and comet layers have one strip per band. Each piece
// exists once: the side bands run the full height (the side strips are as tall
// as the screen minus twice their depth), so a side strip is always inside its
// own band.
export const SOFT_PIECES = Object.freeze({
  t: Object.freeze([Object.freeze(["e", "t"]), Object.freeze(["k", "tl"]), Object.freeze(["k", "tr"])]),
  r: Object.freeze([Object.freeze(["e", "r"])]),
  b: Object.freeze([Object.freeze(["e", "b"]), Object.freeze(["k", "bl"]), Object.freeze(["k", "br"])]),
  l: Object.freeze([Object.freeze(["e", "l"])]),
});
export const CORNER_BAND = Object.freeze({
  t: Object.freeze(["tl", "tr"]), r: Object.freeze([]), b: Object.freeze(["bl", "br"]), l: Object.freeze([]),
});

// Each band's box in CSS px. The top and bottom bands are as deep as the deepest
// layer; the side bands are that wide and run the full height.
export function bandBoxes(w, h, borderPx = 6) {
  const d = layerDepths(w, h, borderPx).flare;
  return {
    t: { x: 0, y: 0, w, h: d },
    r: { x: w - d, y: 0, w: d, h },
    b: { x: 0, y: h - d, w, h: d },
    l: { x: 0, y: 0, w: d, h },
  };
}

// Layer depths in whole px (pieces must abut on whole pixels) for a screen
// and border width: the glow reaches a little further with a wider border.
export function layerDepths(w, h, borderPx = 6) {
  const vmin = Math.min(w, h);
  const k = Math.sqrt(clamp(borderPx, 4, 8) / 6);
  return {
    halo: Math.round(Math.max(36, 0.034 * vmin) * k),
    bloom: Math.round(Math.max(100, 0.1 * vmin) * k),
    flare: Math.round(Math.max(160, 0.17 * vmin) * k),
  };
}

// -- one picture at a time ------------------------------------------------------------
// The glow follows the beat (springs of 100-300 ms) and the palette, not the screen:
// nothing it shows needs a new value 60 times a second. Two pure pieces keep the page
// from paying for the screen's refresh rate anyway:
//
//   OutputPacer  how often a frame may be written (default OUT_RATE a second). The page
//                steps the model by the real time between updates, and every spring it
//                uses is solved exactly (springStep), so fewer updates take the same
//                curve at the same speed: only the values in between are missing. A beat
//                is the exception: its flare and wave are timed windows (40-150 ms), so
//                the page takes every screen frame for beatShowMs after it
//                (GlowModel.beatLive) and the cap is back at once afterwards. The beat's
//                own time cuts the interval it landed in, so no beat is late or early at
//                any rate, and the values the cap draws after the burst are the exact
//                ones at those instants too.
//   frameLook    the numbers one frame writes, already rounded to what the screen can
//                tell apart (opacity in 1/255 steps). Two frames with the same key are
//                the same picture, so the page writes no look values at all.

export const OUT_RATE = 20;      // updates a second (a third of the 60 on the screen)
export const MIN_OUT_RATE = 5;   // slower than this and the level and the fades step visibly
export const MAX_OUT_RATE = 60;  // more than one update per screen frame is waste

// ?rate= from a URL, or OUT_RATE for anything missing or nonsensical.
export function outRate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? clamp(n, MIN_OUT_RATE, MAX_OUT_RATE) : OUT_RATE;
}

// The update rate for this frame: drift drawn by the GPU glides at DRIFT.outRate (it is all
// motion, and a GPU frame of it costs the main thread a few uniforms); everything else, and
// drift without WebGL or holding still, keeps `base`. A ?rate= given on the page (`fixed`) wins.
export function frameRate(out, { gpu = true, base = OUT_RATE, fixed = false } = {}) {
  const glide = !fixed && gpu && out.drift > 0 && !out.reduced && !out.settled;
  return glide ? Math.max(base, outRate(DRIFT.outRate)) : base;
}

// When the next update is due. `lastMs` is the time of the last one written.
export class OutputPacer {
  constructor(rateHz = OUT_RATE) {
    this.rateHz = outRate(rateHz);
    this.lastMs = -Infinity;
  }

  get intervalMs() {
    return 1000 / this.rateHz;
  }

  setRate(rateHz) {
    this.rateHz = outRate(rateHz);
    return this.rateHz;
  }

  mark(nowMs) {
    this.lastMs = nowMs;
  }

  // Milliseconds to wait (0: now). One ms of slack, or a frame landing a hair early
  // would push the next one out by a whole interval.
  waitMs(nowMs) {
    return Math.max(0, this.lastMs + this.intervalMs - nowMs - 1);
  }

  due(nowMs) {
    return this.waitMs(nowMs) <= 0;
  }
}

// An opacity as the byte the compositor can tell apart (0..255, clamped).
export const opacityByte = (x) => Math.round(clamp(x, 0, 1) * 255);

// The byte as the CSS opacity string.
export const opacityCss = (q) => (q / 255).toFixed(4);

// Every number one frame writes (overlay.mjs, render), from the model's output: the
// layer opacities as bytes, the flags, the fades. The look's formulas live here, once.
//
// Pulse (pulseLayers): the level drives intensity and reach (how much of the wide
// bloom lights), beats kick the near layers first and the wide ones a little later.
// Orbit: the border stays softly lit and the comets carry the music (brightness, beat
// flare). Drift: its own continuous edge line in .de. Ambient: a steady pulse-like
// rest level with per-side album cover colours. Springs overshoot a little; only the
// final opacity is clamped (opacityByte).
export function frameLook(out) {
  const b = out.brightness;
  const f = Math.max(out.flare, -0.2);
  const o = out.orbit;                  // 0..1 orbit look
  const d = out.drift;                  // 0..1 drift look
  const a = out.ambient;                // 0..1 ambient look
  const p = Math.max(0, 1 - o - d - a); // pulse look
  const pl = pulseLayers(out);
  const al = ambientLayers(out);
  const comet = o * clamp(0.35 + 0.75 * b + 0.35 * f, 0, 1.2);
  const w0 = out.weights[0];
  const w1 = out.weights[1];
  const dark = p + o + a <= 0.001;      // no look is on screen
  return {
    off: out.visibility <= 0.001,
    reduced: !!out.reduced,
    vis: opacityByte(out.visibility * out.gain),
    core: opacityByte(p * pl.core + o * (0.4 + 0.15 * b)),
    halo: opacityByte(p * pl.halo + o * (0.12 + 0.2 * b)),
    bloom: opacityByte(p * pl.bloom + o * (0.04 + 0.06 * b)),
    flare: opacityByte(pl.flare * p),
    acore: opacityByte(a * al.core),
    ahalo: opacityByte(a * al.halo),
    abloom: opacityByte(a * al.bloom),
    ccore: opacityByte(comet),
    cglow: opacityByte(comet * 0.9),
    drift: opacityByte(d),
    w0: opacityByte(w0),
    w1: opacityByte(w1),
    xfade: !!(out.palettes[0] && out.palettes[1]) && w0 > 0.001 && w1 > 0.001,
    empty0: !out.palettes[0] || w0 <= 0.001 || dark,
    empty1: !out.palettes[1] || w1 <= 0.001 || dark,
  };
}

// The fields of a look, in a fixed order, for frameKey.
export const LOOK_FIELDS = Object.freeze([
  "off", "reduced", "vis", "core", "halo", "bloom", "flare", "acore", "ahalo", "abloom",
  "ccore", "cglow", "drift", "w0", "w1", "xfade", "empty0", "empty1",
]);

// One string per picture: two looks with the same key would write the same values.
export function frameKey(look) {
  let key = "";
  for (const name of LOOK_FIELDS) key += (look[name] === true ? "1" : look[name] === false ? "0" : look[name]) + ",";
  return key;
}
