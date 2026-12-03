// Damped spring, closed form. Returns 0 -> 1 with overshoot for an underdamped
// spring starting at rest. spring(tMs) uses stiffness 300, damping 20, mass 1.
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
