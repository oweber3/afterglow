// Pure glow logic: no DOM, no Electron. Used by overlay.mjs and the tests.
// All times are milliseconds on one monotonic clock (performance.now()).
//
//   const m = new GlowModel();
//   m.setTrack(track, now); m.setPlayback(playing, now); m.setAudio(msg, now);
//   m.setConnected(bool, now); m.setReducedMotion(bool, now);
//   const out = m.step(now);   // {visibility, brightness, flare, weights, palettes, ...}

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
  reducedEaseMs: 150,       // reduced motion: plain exponential approach, no overshoot
  crossfadeMs: 800,         // palette change on track change
  pauseFadeAfterMs: 5000,   // fade out after being paused this long
  fadeOutMs: 1500,
  fadeInMs: 600,
  maxStepMs: 250,           // longer frame gaps (sleep, hidden) are clamped
  // Styles ("orbit" | "pulse") and settings
  style: "orbit",
  styleFadeMs: 700,         // switching style cross-fades over this long
  beatSensitivity: 0.7,     // default; gain = sensitivity / 0.7 (1 = the pulse flare as designed)
  // Orbit
  lapMs: 7000,              // one lap of the perimeter at base speed (constant speed along the edges)
  pushSpring: Object.freeze({ stiffness: 200, damping: 18, mass: 1 }), // beat push on the speed
  pushHoldMs: 90,
  pushAmount: 1.2,          // speed multiplier added at a full-strength beat (before the spring overshoot)
  minSpeed: 0.3,            // the push spring may undershoot; never slower than this, never backwards
});

export const STYLES = Object.freeze(["orbit", "pulse"]);

// "orbit" | "pulse", or null for anything else.
export function normStyle(s) {
  if (typeof s !== "string") return null;
  const v = s.trim().toLowerCase();
  return STYLES.includes(v) ? v : null;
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

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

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

const samePalette = (a, b) => !!a && !!b && a.length === b.length && a.every((c, i) => c.toLowerCase() === b[i].toLowerCase());

// Two palette slots cross-faded linearly (eased on output) over `durationMs`.
export class Crossfade {
  constructor(durationMs = DEFAULTS.crossfadeMs) {
    this.durationMs = durationMs;
    this.palettes = [null, null];
    this.target = 0;      // slot fading in (or fully shown)
    this.w = 1;           // linear weight of the target slot, 0..1
    this.lastMs = null;
  }

  // Show `palette`. `instant` skips the fade (first palette, glow invisible).
  set(palette, nowMs, instant = false) {
    this.advance(nowMs);
    if (samePalette(palette, this.palettes[this.target])) return false;
    if (instant || !this.palettes[this.target]) {
      this.palettes[this.target] = palette;
      this.palettes[1 - this.target] = null;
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
    return true;
  }

  advance(nowMs) {
    if (this.lastMs !== null && nowMs > this.lastMs) {
      this.w = Math.min(1, this.w + (nowMs - this.lastMs) / this.durationMs);
    }
    this.lastMs = nowMs;
    if (this.w >= 1) this.palettes[1 - this.target] = null;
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

export class GlowModel {
  constructor(options = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.reduced = false;
    this.connected = false;
    this.track = null;
    this.playing = false;
    this.pausedSinceMs = -Infinity;   // -Infinity: hidden (never seen playing)
    this.rawLevel = 0;
    this.level = 0;                   // smoothed
    this.lastAudioMs = -Infinity;
    this.lastBeatMs = -Infinity;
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
  }

  // -- settings ---------------------------------------------------------------
  setStyle(style) {
    const s = normStyle(style);
    if (s) this.style = s;
    this._snapIfHidden();
  }

  // Nothing on screen yet (startup, faded out): switch looks without a fade.
  _snapIfHidden() {
    if (this.vis > 0 || !this.orbit) return;
    this.orbit.v = this.orbit.target = this.orbitTarget();
  }

  setEnabled(enabled) {
    this.enabled = enabled !== false;
  }

  // 0..1 multiplier on the whole glow.
  setBrightness(x) {
    const n = Number(x);
    this.brightnessScale = Number.isFinite(n) ? clamp(n, 0, 1) : 1;
  }

  // 0..1: how strongly beats flare (pulse) or push (orbit). The default (0.7)
  // gives gain 1; 0 turns beats off.
  setBeatSensitivity(x) {
    const n = Number(x);
    const s = Number.isFinite(n) ? clamp(n, 0, 1) : DEFAULTS.beatSensitivity;
    this.beatGain = s / DEFAULTS.beatSensitivity;
  }

  orbitTarget() {
    return this.style === "orbit" && !this.reduced ? 1 : 0;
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
    const pal = paletteOf(this.track);
    this.fade.set(pal, nowMs, this.vis <= 0);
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
    if (msg.beat === true && this.playing && !this.reduced && this.beatGain > 0 &&
        nowMs - this.lastBeatMs >= this.o.minBeatGapMs) {
      this.lastBeatMs = nowMs;
    }
  }

  setReducedMotion(reduced) {
    this.reduced = !!reduced;
    if (this.reduced) {
      this.flare = { x: 0, v: 0 };
      this.wave = { x: 0, v: 0 };
      this.lastBeatMs = -Infinity;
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
    const dt = this.lastMs === null ? 0 : clamp(nowMs - this.lastMs, 0, this.o.maxStepMs);
    this.lastMs = nowMs;
    const o = this.o;

    if (this.audioLive(nowMs)) this.level = smoothLevel(this.level, this.rawLevel, dt, o.attackMs, o.releaseMs);

    const bt = this.brightnessTarget(nowMs);
    if (this.reduced) {
      const k = dt > 0 ? 1 - Math.exp(-dt / o.reducedEaseMs) : 0;
      this.bright = { x: this.bright.x + (bt - this.bright.x) * k, v: 0 };
      this.flare = { x: 0, v: 0 };
      this.wave = { x: 0, v: 0 };
    } else {
      this.bright = springStep(this.bright, bt, dt, o.spring);
      const since = nowMs - this.lastBeatMs;
      this.flare = springStep(this.flare, since < o.flareHoldMs ? this.beatGain : 0, dt, o.flareSpring);
      const waveOn = since >= o.waveDelayMs && since < o.waveDelayMs + o.waveHoldMs;
      this.wave = springStep(this.wave, waveOn ? this.beatGain : 0, dt, o.waveSpring);
    }
    const pushOn = !this.reduced && nowMs - this.lastBeatMs < o.pushHoldMs;
    this.push = this.reduced ? { x: 0, v: 0 } : springStep(this.push, pushOn ? o.pushAmount * this.beatGain : 0, dt, o.pushSpring);

    const show = this.shown(nowMs);
    if (show) this.vis = Math.min(1, this.vis + dt / o.fadeInMs);
    else this.vis = Math.max(0, this.vis - dt / o.fadeOutMs);

    this.fade.advance(nowMs);
    const orbitW = this.orbit.advance(nowMs, this.orbitTarget());
    const hidden = !show && this.vis <= 0;
    const speed = Math.max(o.minSpeed, 1 + this.push.x);
    if (orbitW > 0 && !hidden) this.phase = mod(this.phase + (dt / o.lapMs) * speed, 1);

    const settled = hidden || (
      Math.abs(this.bright.x - bt) < 1e-3 && Math.abs(this.bright.v) < 1e-3 &&
      Math.abs(this.flare.x) < 1e-3 && Math.abs(this.flare.v) < 1e-3 &&
      Math.abs(this.wave.x) < 1e-3 && Math.abs(this.wave.v) < 1e-3 &&
      nowMs - this.lastBeatMs >= Math.max(o.flareHoldMs, o.pushHoldMs, o.waveDelayMs + o.waveHoldMs) &&
      this.fade.done && this.vis >= 1 &&
      orbitW <= 0 && this.orbit.done &&   // comets always move
      (this.reduced || !this.audioLive(nowMs) || Math.abs(this.level - this.rawLevel) < 1e-3));

    return {
      visibility: easeInOut(this.vis),
      gain: this.brightnessScale,  // glow_brightness, multiply the whole glow by it
      brightness: this.bright.x,   // may overshoot a little
      flare: this.flare.x,         // 0 at rest, ~beatGain at peak, may overshoot/undershoot
      wave: this.wave.x,           // the slower beat wave (pulse's wide layers), peaks ~0.95 * beatGain
      weights: this.fade.weights(),
      palettes: this.fade.palettes.slice(),
      orbit: orbitW,               // 0 = pulse look, 1 = orbit look (cross-fades)
      phase: this.phase,           // comet head position, 0..1 around the perimeter
      speed,                       // current lap speed multiplier (1 = base)
      reduced: this.reduced,
      shown: show,
      // Nothing will change until the next input or `wakeAtMs` (the pause
      // timer, or audio going stale): the renderer may stop its frame loop.
      settled,
      wakeAtMs: hidden ? null : this._nextTimer(nowMs, show),
    };
  }

  _nextTimer(nowMs, show) {
    const t = [];
    if (show && !this.playing && this.pausedSinceMs > -Infinity) t.push(this.pausedSinceMs + this.o.pauseFadeAfterMs);
    if (this.audioLive(nowMs)) t.push(this.lastAudioMs + this.o.audioStaleMs + 1);
    return t.length ? Math.min(...t) : null;
  }

  // Faded out and staying out: audio messages need no frames.
  isHidden(nowMs) {
    return this.vis <= 0 && !this.shown(nowMs);
  }
}
