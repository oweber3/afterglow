'use strict';
// The Afterglow logo, drawn in code so no image file has to be kept in git:
// an arc of light that is brightest on the right and fades away at both ends,
// amber at the top, pink on the right, violet at the bottom.
//
// One geometry feeds every use:
//   logoRgba(size)                 app icon: the arc on a near-black rounded square
//   logoRgba(size, { tray: true }) Windows tray: a thicker arc on transparent
//   templateAlpha(size)            macOS menu bar: a black arc (template image)
//   logoSvg(...)                   the same drawing as SVG, for the website
//
// Angles are degrees clockwise from 12 o'clock.

const BG = [11, 11, 15];
const STOPS = [ // angle -> colour along the arc
  [-40, [255, 176, 56]],
  [20, [255, 159, 28]],
  [95, [255, 92, 138]],
  [170, [158, 88, 255]],
  [240, [138, 79, 255]],
];

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Angle of (dx, dy) from 12 o'clock, clockwise, in -90..270.
function angleOf(dx, dy) {
  let a = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (a < -90) a += 360;
  return a;
}

function colourAt(a) {
  if (a <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [a1, c1] = STOPS[i];
    if (a <= a1) {
      const [a0, c0] = STOPS[i - 1];
      const t = (a - a0) / (a1 - a0);
      return c0.map((v, k) => v + (c1[k] - v) * t);
    }
  }
  return STOPS[STOPS.length - 1][1];
}

// How bright the arc is at angle a: fades in from the top left, full over the
// right, fades out at the bottom left.
function intensity(a, start = -40, full = [15, 150], end = 240) {
  return smooth(start, full[0], a) * (1 - smooth(full[1], end, a));
}

const STYLES = {
  // radius, half line width and glow width as fractions of the size
  icon: { radius: 0.31, half: 0.0105, minHalf: 0.75, glow: 0.055, glowA: 0.6, faint: 0.05, bg: true },
  tray: { radius: 0.36, half: 0.075, minHalf: 0.9, glow: 0.06, glowA: 0.35, faint: 0.12, bg: false },
};

// Straight (not premultiplied) RGBA, top row first. 4x4 samples per pixel.
function logoRgba(size, { tray = false } = {}) {
  const st = tray ? STYLES.tray : STYLES.icon;
  const out = Buffer.alloc(size * size * 4);
  const R = size * st.radius;
  const half = Math.max(size * st.half, st.minHalf);
  const glowW = size * st.glow;
  const rr = size * 0.225; // corner radius of the square
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const px = x + (sx + 0.5) / N, py = y + (sy + 0.5) / N;
          // background square
          let a = 0, r = 0, g = 0, b = 0;
          if (st.bg) {
            const cx = Math.min(Math.max(px, rr), size - rr);
            const cy = Math.min(Math.max(py, rr), size - rr);
            if (Math.hypot(px - cx, py - cy) <= rr) { a = 1; r = BG[0]; g = BG[1]; b = BG[2]; }
            if (!a) continue;
          }
          const dx = px - size / 2, dy = py - size / 2;
          const ang = angleOf(dx, dy);
          const I = Math.max(intensity(ang), st.faint * (st.bg ? 1 : 0));
          const d = Math.abs(Math.hypot(dx, dy) - R);
          const hw = half * (0.3 + 0.7 * I);
          const core = d <= hw ? I : 0;
          const glow = Math.exp(-((d / glowW) ** 2)) * st.glowA * intensity(ang);
          const light = Math.min(1, core + glow * (1 - core));
          if (light > 0) {
            const c = colourAt(ang);
            const lift = core * 0.12; // a slightly lighter core where it's brightest
            const lc = c.map((v) => v + (255 - v) * lift);
            // light over what is below (straight colour, then premultiply)
            const na = light + a * (1 - light);
            r = na ? (lc[0] * light + r * a * (1 - light)) / na : 0;
            g = na ? (lc[1] * light + g * a * (1 - light)) / na : 0;
            b = na ? (lc[2] * light + b * a * (1 - light)) / na : 0;
            a = na;
          }
          pr += r * a; pg += g * a; pb += b * a; pa += a;
        }
      }
      const i = (y * size + x) * 4;
      const A = pa / (N * N);
      out[i] = pa ? Math.round(pr / pa) : 0;
      out[i + 1] = pa ? Math.round(pg / pa) : 0;
      out[i + 2] = pa ? Math.round(pb / pa) : 0;
      out[i + 3] = Math.round(A * 255);
    }
  }
  return out;
}

// Premultiplied BGRA, what Electron's nativeImage.createFromBitmap takes.
function toBgraPremultiplied(rgba) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    out[i] = Math.round(rgba[i + 2] * a);
    out[i + 1] = Math.round(rgba[i + 1] * a);
    out[i + 2] = Math.round(rgba[i] * a);
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

// macOS menu bar: alpha only (black), the arc thick on the right and tapering
// to a hairline at both ends, nearly a full circle.
function templateAlpha(size) {
  const out = Buffer.alloc(size * size);
  const R = size * 0.32;
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cov = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const dx = x + (sx + 0.5) / N - size / 2, dy = y + (sy + 0.5) / N - size / 2;
          const ang = angleOf(dx, dy);
          const I = intensity(ang, -75, [10, 160], 255);
          const hw = size * (0.014 + 0.038 * I);
          if (I > 0.02 && Math.abs(Math.hypot(dx, dy) - R) <= hw) cov++;
        }
      }
      out[y * size + x] = Math.round((cov / (N * N)) * 255);
    }
  }
  return out;
}

// The same drawing as SVG: the arc as short segments, each with its colour and
// opacity, over a wider blurred copy for the glow. viewBox 0 0 100 100.
function logoSvg({ background = true, segments = 160 } = {}) {
  const R = 31, cx = 50, cy = 50;
  const pt = (a) => {
    const t = (a * Math.PI) / 180;
    return [(cx + R * Math.sin(t)).toFixed(2), (cy - R * Math.cos(t)).toFixed(2)];
  };
  const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const arc = (width) => {
    const out = [];
    const a0 = -40, a1 = 240, step = (a1 - a0) / segments;
    for (let i = 0; i < segments; i++) {
      const s = a0 + i * step, m = s + step / 2;
      const I = intensity(m);
      if (I < 0.01) continue;
      const [x1, y1] = pt(s), [x2, y2] = pt(s + step + 0.25); // a hair of overlap, no seams
      out.push(`<path d="M${x1} ${y1}A${R} ${R} 0 0 1 ${x2} ${y2}" stroke="${hex(colourAt(m))}" stroke-opacity="${I.toFixed(3)}" stroke-width="${width(I).toFixed(2)}"/>`);
    }
    return out.join('');
  };
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    '<defs><filter id="g" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.6"/></filter></defs>',
    background ? `<rect width="100" height="100" rx="22.5" fill="${hex(BG)}"/>` : '',
    background ? `<circle cx="50" cy="50" r="${R}" fill="none" stroke="#ffffff" stroke-opacity=".045" stroke-width="1"/>` : '',
    `<g fill="none" filter="url(#g)" opacity=".8">${arc((I) => 3 + 3 * I)}</g>`,
    `<g fill="none">${arc((I) => 0.7 + 1.5 * I)}</g>`,
    '</svg>',
  ].join('');
}

module.exports = { logoRgba, toBgraPremultiplied, templateAlpha, logoSvg, colourAt, intensity, angleOf, BG };
