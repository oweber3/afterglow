// Small motion helpers for the album view (pure functions, no DOM).

// Damped spring, stiffness 300, damping 20, mass 1. 0 -> 1 with a slight
// overshoot, as a closed-form function of elapsed milliseconds.
const K = 300, C = 20, M = 1;
const W0 = Math.sqrt(K / M);
const ZETA = C / (2 * Math.sqrt(K * M));
const WD = W0 * Math.sqrt(1 - ZETA * ZETA);
export function spring(tMs) {
  if (!(tMs > 0)) return 0;
  const t = tMs / 1000;
  const e = Math.exp(-ZETA * W0 * t);
  return 1 - e * (Math.cos(WD * t) + (ZETA * W0 / WD) * Math.sin(WD * t));
}
export const SPRING_DONE_MS = 1200;

// Slow idle breath, 0..1, period 7 s.
export function breath(tMs) {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * tMs) / 7000);
}

// Frame-rate independent exponential smoothing step.
export function smoothStep(cur, target, dtMs, tauMs) {
  return cur + (target - cur) * (1 - Math.exp(-dtMs / tauMs));
}

// The breathing glow fills the screen, so every change to it costs a full-screen composite (on a
// Retina Mac most of the GPU). It moves slowly, so it is updated at 30 Hz: every other frame at
// 60 Hz. The music level is still smoothed every frame; only the writes are spaced out.
export const GLOW_STEP_MS = 1000 / 30;
// true when the glow should take its new value at `now` (ms) after last doing so at `lastAt`.
// The 4 ms slack keeps a 60 Hz loop with a little jitter at exactly every other frame.
export function glowDue(now, lastAt) {
  return now - lastAt >= GLOW_STEP_MS - 4;
}
