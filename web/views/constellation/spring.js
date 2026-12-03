// Damped spring (stiffness 300, damping 20, mass 1), closed form.
// spring(tMs): 0 at t=0, overshoots 1 by ~11%, settles at 1.
const K = 300, C = 20, M = 1;
const W0 = Math.sqrt(K / M);
const ZETA = C / (2 * Math.sqrt(K * M));
const WD = W0 * Math.sqrt(1 - ZETA * ZETA);

export function spring(tMs) {
  if (!(tMs > 0)) return 0;
  const t = tMs / 1000;
  if (t > 1.5) return 1;
  const e = Math.exp(-ZETA * W0 * t);
  return 1 - e * (Math.cos(WD * t) + (ZETA * W0 / WD) * Math.sin(WD * t));
}

// Bloom scale: 0 -> ~1.3 -> 1. The spring's own overshoot is amplified so the
// peak reaches about 1.3.
const PEAK = (() => { let m = 0; for (let t = 0; t < 400; t += 2) m = Math.max(m, spring(t)); return m; })();
const GAIN = 0.3 / (PEAK - 1);
export function bloom(tMs) {
  const s = spring(tMs);
  return s <= 1 ? s : 1 + (s - 1) * GAIN;
}
