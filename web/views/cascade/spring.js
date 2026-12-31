// Physics & pure animation curves for the Cascade view. No DOM dependencies.

import { AHEAD_OPACITY } from "../../shared/prefs.js";

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (x) => {
  const c = clamp01(x);
  return c * c * (3 - 2 * c);
};

export const DROP_MS = 63;              // weighty fall from above until baseline impact
export const DROP_EM = 0.42;            // starting drop height in em
export const OP_MS = 70;                // word entry opacity 0 -> 1
export const BLUR_MS = 135;             // blur clears to 0
export const SETTLE_COLOR_MS = 200;     // current accent -> sung tint + scale ease-back
export const FADE_MS = 120;             // reduced-motion opacity fade
export const EARLY_MS = 140;            // back-to-back line exit lead (top row leaves first)
export const ROW_EXIT_STAGGER_MS = 10;  // staggered row-by-row departure without row overlap
export const SINK_STIFFNESS = 340;
export const SINK_DAMPING = 26;
export const ECHO_FADE_MS = 130;        // old echo fade-out before the next echo arrives
export const GAP_FADE_MS = 240;         // line fade-out when entering a gap
export const SHIMMER_MS = 340;          // row-completion underline shimmer
export const RIPPLE_MS = 280;           // landing ripple light pulse duration

// The backdrop's colour fields fill the screen, so every change to them costs a full-screen
// composite, and they drift slowly: the view steps them at 30 Hz, every other frame at 60. Their
// own loop used to do the same 30 times a second on a grid of its own, which put the writes on
// other frames than the view's and made the screen draw about twice as often for the same picture.
export const DRIFT_STEP_MS = 1000 / 30;
// true when the drift should take its new pose at `now` (ms) after last doing so at `lastAt`. The
// 4 ms slack keeps a 60 Hz loop with a little jitter at exactly every other frame.
export function driftDue(now, lastAt) {
  return now - lastAt >= DRIFT_STEP_MS - 4;
}

// Closed-form underdamped spring: 0 -> 1 with slight overshoot.
// Defaults: stiffness 300, damping 20, mass 1.
export function spring(tMs, stiffness = 300, damping = 20, mass = 1) {
  if (tMs <= 0) return 0;
  const t = tMs / 1000;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta >= 1) {
    const e = Math.exp(-w0 * t);
    return 1 - e * (1 + w0 * t);
  }
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const a = zeta * w0;
  return 1 - Math.exp(-a * t) * (Math.cos(wd * t) + (a / wd) * Math.sin(wd * t));
}

// Damped impact squash & one clear elastic rebound for t >= 0 ms after landing.
// Peaks at 1.0 around 57 ms after impact (~120 ms after word start) and rebounds
// to ~-0.22 around 218 ms (~281 ms after word start) before settling.
const SQUASH_NORM = 1.918;
export function squashImpulse(tMs) {
  if (tMs <= 0 || tMs >= 580) return 0;
  const t = tMs / 1000;
  return SQUASH_NORM * Math.exp(-9.5 * t) * Math.sin(19.5 * t);
}

// Word arrival animation as a pure function of elapsed ms since word.start_ms.
// Returns { visible, yEm, sx, sy, op, blurNorm }.
// waited: the word stood in its place in gray (lyrics_full_line), so it brightens and squashes there
// instead of dropping in out of a blur.
export function wordEntryState(elapsedMs, reduced = false, waited = false) {
  if (waited && elapsedMs > 0) {
    const st = wordEntryState(elapsedMs, reduced);
    const landing = elapsedMs < DROP_MS;
    return { ...st, op: Math.max(AHEAD_OPACITY, st.op), blurNorm: 0,
      ...(landing ? { yEm: 0, sx: 1, sy: 1 } : {}) };
  }
  if (elapsedMs <= 0) {
    return { visible: false, yEm: 0, sx: 1, sy: 1, op: 0, blurNorm: 0 };
  }
  if (reduced) {
    return {
      visible: true,
      yEm: 0,
      sx: 1,
      sy: 1,
      op: clamp01(elapsedMs / FADE_MS),
      blurNorm: 0,
    };
  }
  if (elapsedMs >= 640) {
    return { visible: true, yEm: 0, sx: 1, sy: 1, op: 1, blurNorm: 0 };
  }
  const op = clamp01(elapsedMs / OP_MS);
  const blurNorm = clamp01(1 - elapsedMs / BLUR_MS);
  if (elapsedMs < DROP_MS) {
    const u = elapsedMs / DROP_MS;
    return {
      visible: true,
      yEm: -DROP_EM * (1 - u * u),
      sx: 0.96 + 0.04 * u,
      sy: 1.06 - 0.06 * u,
      op,
      blurNorm,
    };
  }
  const q = squashImpulse(elapsedMs - DROP_MS);
  // Subtle upward lift during the elastic rebound (q < 0) so the rebound reads clearly.
  const reboundLift = q < 0 ? 0.075 * q : 0;
  return {
    visible: true,
    yEm: reboundLift,
    sx: 1 + 0.065 * q,
    sy: 1 - 0.11 * q,
    op,
    blurNorm,
  };
}

// 0 while being sung (or before end_ms), transitioning smoothly to 1 (sung tint) after end_ms.
export function wordSettle(posMs, wordEndMs, reduced = false) {
  if (posMs < wordEndMs) return 0;
  const dur = reduced ? FADE_MS : SETTLE_COLOR_MS;
  return clamp01((posMs - wordEndMs) / dur);
}

// Landing ripple light pulse: starts when the word hits the baseline at start_ms + DROP_MS.
// Returns { active, scaleX, scaleY, opacity }.
export function wordRippleState(posMs, wordStartMs, isLastWord, reduced = false) {
  if (reduced) return { active: false, scaleX: 1, scaleY: 1, opacity: 0 };
  const t = posMs - (wordStartMs + DROP_MS);
  if (t <= 0 || t >= RIPPLE_MS) return { active: false, scaleX: 1, scaleY: 1, opacity: 0 };
  const u = t / RIPPLE_MS;
  const ease = 1 - (1 - u) * (1 - u);
  const fade = clamp01(u / 0.12) * Math.pow(1 - u, 1.5);
  const mult = isLastWord ? 1.45 : 1.0;
  return {
    active: true,
    scaleX: 0.65 + 1.35 * mult * ease,
    scaleY: 0.7 + 0.65 * (isLastWord ? 1.25 : 1.0) * ease,
    opacity: clamp01((isLastWord ? 0.82 : 0.46) * fade),
  };
}
