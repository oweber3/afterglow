// Damped spring, closed form. spring(tMs) goes 0 -> 1 with a slight overshoot,
// then settles. Pure function of elapsed time (no state), so it can be driven
// by the lyric position.
export function spring(tMs, stiffness = 300, damping = 20, mass = 1) {
  if (!(tMs > 0)) return 0;
  if (tMs >= 2500) return 1;
  const t = tMs / 1000;
  const w0 = Math.sqrt(stiffness / mass);
  const z = damping / (2 * Math.sqrt(stiffness * mass));
  if (z >= 1) { // critically/over damped: no overshoot
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  }
  const wd = w0 * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
}

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
