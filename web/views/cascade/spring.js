// Physics & pure animation curves for the Cascade view. No DOM dependencies.

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, t) => a + (b - a) * t;

export const DROP_MS = 65;          // fall from above until baseline impact
export const DROP_EM = 0.34;        // starting drop height in em
export const OP_MS = 75;            // opacity 0 -> 1
export const BLUR_MS = 140;         // blur clears to 0
export const SETTLE_COLOR_MS = 180; // accent -> white after word end
export const FADE_MS = 120;         // reduced-motion opacity fade
export const EARLY_MS = 150;        // back-to-back line exit lead
export const SINK_STIFFNESS = 360;
export const SINK_DAMPING = 25;
export const ECHO_FADE_MS = 110;    // old echo fades out cleanly before the next echo arrives
export const ECHO_LEAD_MS = 40;     // old echo starts clearing slightly ahead of the active line sink
export const GAP_FADE_MS = 240;     // line fade-out when entering a gap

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

// Damped impact squash impulse for t >= 0 ms after landing.
// Peaks at 1.0 around 55 ms after impact (120 ms after word start), crosses 0
// near 175 ms, and rebounds mildly (~-0.12) near 235 ms before settling.
const SQUASH_NORM = 2.313;
export function squashImpulse(tMs) {
  if (tMs <= 0 || tMs >= 600) return 0;
  const t = tMs / 1000;
  return SQUASH_NORM * Math.exp(-12 * t) * Math.sin(18 * t);
}

// Word arrival animation as a pure function of elapsed ms since word.start_ms.
// Returns { visible, yEm, sx, sy, op, blurNorm }.
export function wordEntryState(elapsedMs, reduced = false) {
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
  if (elapsedMs >= 600) {
    return { visible: true, yEm: 0, sx: 1, sy: 1, op: 1, blurNorm: 0 };
  }
  const op = clamp01(elapsedMs / OP_MS);
  const blurNorm = clamp01(1 - elapsedMs / BLUR_MS);
  if (elapsedMs < DROP_MS) {
    const u = elapsedMs / DROP_MS;
    return {
      visible: true,
      yEm: -DROP_EM * (1 - u * u),
      sx: 0.97 + 0.03 * u,
      sy: 1.04 - 0.04 * u,
      op,
      blurNorm,
    };
  }
  const q = squashImpulse(elapsedMs - DROP_MS);
  return {
    visible: true,
    yEm: 0,
    sx: 1 + 0.06 * q,
    sy: 1 - 0.10 * q,
    op,
    blurNorm,
  };
}

// 0 while being sung (or before end_ms), transitioning smoothly to 1 (white) after end_ms.
export function wordSettle(posMs, wordEndMs, reduced = false) {
  if (posMs < wordEndMs) return 0;
  const dur = reduced ? FADE_MS : SETTLE_COLOR_MS;
  return clamp01((posMs - wordEndMs) / dur);
}
