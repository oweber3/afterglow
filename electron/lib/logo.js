'use strict';
// The Afterglow "Eclipse" logo, drawn from one spec (100x100 tile units):
//   - Tile: #0b0b0f rounded square, corner radius 22.5
//   - Corona: filled circle, centre (50,50), r 33, conic gradient from 200deg:
//     #9b57ff -> #ff6281 -> #ff9f1d -> #ffb23a -> #ff9f1d -> #ff6281 -> #9b57ff
//   - Glow: the same corona underneath, Gaussian-blurred (5.5% of width), opacity 0.9
//   - Eclipse disc: #0b0b0f, r 31, centre (47.5,47.5) (shifted further up-left
//     with no blur at small sizes <= 20px so the crescent stays readable)
//
// Feeds the shared SVG/PNG/ICO/ICNS generator (packaging/make-icon.js) and the
// macOS menu bar template image (electron/lib/trayicon.js).
//
// Angles are degrees clockwise from 12 o'clock.

const BG = [11, 11, 15]; // #0b0b0f
const CORONA_STOPS = [
  [155, 87, 255],  // #9b57ff (200deg)
  [255, 98, 129],  // #ff6281 (260deg)
  [255, 159, 29],  // #ff9f1d (320deg)
  [255, 178, 58],  // #ffb23a (20deg)
  [255, 159, 29],  // #ff9f1d (80deg)
  [255, 98, 129],  // #ff6281 (140deg)
  [155, 87, 255],  // #9b57ff (200deg)
];
const GRADIENT_START_DEG = 200;

// Angle of (dx, dy) from 12 o'clock, clockwise, in -90..270.
function angleOf(dx, dy) {
  let a = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (a < -90) a += 360;
  return a;
}

function colourAt(a) {
  const phase = (((a - GRADIENT_START_DEG) % 360) + 360) % 360;
  const pos = (phase / 360) * (CORONA_STOPS.length - 1);
  const i = Math.min(CORONA_STOPS.length - 2, Math.floor(pos));
  const t = pos - i;
  const c0 = CORONA_STOPS[i];
  const c1 = CORONA_STOPS[i + 1];
  return [
    c0[0] + (c1[0] - c0[0]) * t,
    c0[1] + (c1[1] - c0[1]) * t,
    c0[2] + (c1[2] - c0[2]) * t,
  ];
}

// Separable 2D Gaussian blur on a premultiplied RGBA Float32Array.
function gaussianBlurPremul(src, size, sigma) {
  if (!(sigma > 0)) return src;
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    kernel[k + radius] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const tmp = new Float32Array(size * size * 4);
  const dst = new Float32Array(size * size * 4);

  // Horizontal pass
  for (let y = 0; y < size; y++) {
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      const kMin = Math.max(-radius, -x);
      const kMax = Math.min(radius, size - 1 - x);
      for (let k = kMin; k <= kMax; k++) {
        const w = kernel[k + radius];
        const idx = (rowOff + x + k) * 4;
        r += src[idx] * w;
        g += src[idx + 1] * w;
        b += src[idx + 2] * w;
        a += src[idx + 3] * w;
      }
      const o = (rowOff + x) * 4;
      tmp[o] = r;
      tmp[o + 1] = g;
      tmp[o + 2] = b;
      tmp[o + 3] = a;
    }
  }

  // Vertical pass
  for (let y = 0; y < size; y++) {
    const kMin = Math.max(-radius, -y);
    const kMax = Math.min(radius, size - 1 - y);
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = kMin; k <= kMax; k++) {
        const w = kernel[k + radius];
        const idx = ((y + k) * size + x) * 4;
        r += tmp[idx] * w;
        g += tmp[idx + 1] * w;
        b += tmp[idx + 2] * w;
        a += tmp[idx + 3] * w;
      }
      const o = (y * size + x) * 4;
      dst[o] = r;
      dst[o + 1] = g;
      dst[o + 2] = b;
      dst[o + 3] = a;
    }
  }

  return dst;
}

// Subsampled coverage of a rounded square of size x size with corner radius rr.
function tileCoverage(size, rr, sub) {
  const cov = new Float32Array(size * size);
  const half = size / 2;
  const inner = half - rr;
  const inv = 1 / (sub * sub);
  const rr2 = rr * rr;
  for (let y = 0; y < size; y++) {
    const cy = Math.max(0, Math.abs(y + 0.5 - half) - inner);
    for (let x = 0; x < size; x++) {
      const cx = Math.max(0, Math.abs(x + 0.5 - half) - inner);
      const d = Math.hypot(cx, cy);
      if (d <= rr - 1) { cov[y * size + x] = 1; continue; }
      if (d >= rr + 1) continue;
      let hit = 0;
      for (let sy = 0; sy < sub; sy++) {
        const py = y + (sy + 0.5) / sub;
        const qy = Math.max(0, Math.abs(py - half) - inner);
        for (let sx = 0; sx < sub; sx++) {
          const px = x + (sx + 0.5) / sub;
          const qx = Math.max(0, Math.abs(px - half) - inner);
          if (qx * qx + qy * qy <= rr2) hit++;
        }
      }
      cov[y * size + x] = hit * inv;
    }
  }
  return cov;
}

// Subsampled coverage of a circle centred at (cx, cy) with radius r.
function circleCoverage(size, cx, cy, r, sub) {
  const cov = new Float32Array(size * size);
  const r2 = r * r;
  const inv = 1 / (sub * sub);
  for (let y = 0; y < size; y++) {
    const dy0 = y + 0.5 - cy;
    for (let x = 0; x < size; x++) {
      const dx0 = x + 0.5 - cx;
      const d = Math.hypot(dx0, dy0);
      if (d <= r - 1) { cov[y * size + x] = 1; continue; }
      if (d >= r + 1) continue;
      let hit = 0;
      for (let sy = 0; sy < sub; sy++) {
        const dy = y + (sy + 0.5) / sub - cy;
        for (let sx = 0; sx < sub; sx++) {
          const dx = x + (sx + 0.5) / sub - cx;
          if (dx * dx + dy * dy <= r2) hit++;
        }
      }
      cov[y * size + x] = hit * inv;
    }
  }
  return cov;
}

// Straight (not premultiplied) RGBA, top row first.
function logoRgba(size, { small = size <= 20, background = true } = {}) {
  const sub = 8;
  const inv = 1 / (sub * sub);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rCorona = size * 0.33;
  const rCorona2 = rCorona * rCorona;

  // Render the sharp corona circle (premultiplied Float32Array).
  const corona = new Float32Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const dy0 = y + 0.5 - cy;
    for (let x = 0; x < size; x++) {
      const dx0 = x + 0.5 - cx;
      const d = Math.hypot(dx0, dy0);
      if (d >= rCorona + 1) continue;
      const i = (y * size + x) * 4;
      if (d <= rCorona - 1 && d > 2) {
        const c = colourAt(angleOf(dx0, dy0));
        corona[i] = c[0];
        corona[i + 1] = c[1];
        corona[i + 2] = c[2];
        corona[i + 3] = 1;
        continue;
      }
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let sy = 0; sy < sub; sy++) {
        const dy = y + (sy + 0.5) / sub - cy;
        for (let sx = 0; sx < sub; sx++) {
          const dx = x + (sx + 0.5) / sub - cx;
          if (dx * dx + dy * dy <= rCorona2) {
            const c = colourAt(angleOf(dx, dy));
            pr += c[0];
            pg += c[1];
            pb += c[2];
            pa += 1;
          }
        }
      }
      corona[i] = pr * inv;
      corona[i + 1] = pg * inv;
      corona[i + 2] = pb * inv;
      corona[i + 3] = pa * inv;
    }
  }

  // Blurred glow underneath (omitted at small sizes <= 20px).
  const glowSigma = small ? 0 : size * 0.055;
  const glow = glowSigma > 0 ? gaussianBlurPremul(corona, size, glowSigma) : null;
  const glowOpacity = 0.9;

  // Eclipse disc: shifted further up-left at small sizes so the crescent stays readable.
  const discOffset = small ? 0.44 : 0.475;
  const discCov = circleCoverage(size, size * discOffset, size * discOffset, size * 0.31, sub);
  const tileCov = background ? tileCoverage(size, size * 0.225, sub) : null;

  const out = Buffer.alloc(size * size * 4);
  for (let p = 0; p < size * size; p++) {
    const i = p * 4;

    // 1. Tile background (#0b0b0f) or transparent canvas
    let r = background ? BG[0] : 0;
    let g = background ? BG[1] : 0;
    let b = background ? BG[2] : 0;
    let a = background ? 1 : 0;

    // 2. Blurred glow at opacity 0.9
    if (glow) {
      const ga = glow[i + 3] * glowOpacity;
      const keep = 1 - ga;
      r = glow[i] * glowOpacity + r * keep;
      g = glow[i + 1] * glowOpacity + g * keep;
      b = glow[i + 2] * glowOpacity + b * keep;
      a = ga + a * keep;
    }

    // 3. Sharp corona
    const ca = corona[i + 3];
    if (ca > 0) {
      const keep = 1 - ca;
      r = corona[i] + r * keep;
      g = corona[i + 1] + g * keep;
      b = corona[i + 2] + b * keep;
      a = ca + a * keep;
    }

    // 4. Eclipse disc (#0b0b0f)
    const da = discCov[p];
    if (da > 0) {
      const keep = 1 - da;
      r = BG[0] * da + r * keep;
      g = BG[1] * da + g * keep;
      b = BG[2] * da + b * keep;
      a = da + a * keep;
    }

    // 5. Clip to rounded tile
    const mask = tileCov ? tileCov[p] : 1;
    const finalA = a * mask;
    if (finalA > 0) {
      const invA = mask / finalA;
      out[i] = Math.min(255, Math.round(r * invA));
      out[i + 1] = Math.min(255, Math.round(g * invA));
      out[i + 2] = Math.min(255, Math.round(b * invA));
      out[i + 3] = Math.min(255, Math.round(finalA * 255));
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

// macOS menu bar: alpha only (black), the Eclipse crescent on transparent.
function templateAlpha(size) {
  const out = Buffer.alloc(size * size);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rOuter = size * 0.38;
  const dxDisc = size * 0.43;
  const dyDisc = size * 0.43;
  const rInner = size * 0.34;
  const rOuter2 = rOuter * rOuter;
  const rInner2 = rInner * rInner;
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cov = 0;
      for (let sy = 0; sy < N; sy++) {
        const py = y + (sy + 0.5) / N;
        for (let sx = 0; sx < N; sx++) {
          const px = x + (sx + 0.5) / N;
          const ox = px - cx, oy = py - cy;
          const ix = px - dxDisc, iy = py - dyDisc;
          if (ox * ox + oy * oy <= rOuter2 && ix * ix + iy * iy >= rInner2) cov++;
        }
      }
      out[y * size + x] = Math.round((cov / (N * N)) * 255);
    }
  }
  return out;
}

// The same Eclipse mark as SVG: conic gradient approximated with arc-wedge
// segments, blurred underneath for glow, topped by the #0b0b0f disc. viewBox 0 0 100 100.
function logoSvg({ background = true, segments = 120 } = {}) {
  const R = 33, cx = 50, cy = 50;
  const pt = (a) => {
    const t = (a * Math.PI) / 180;
    return [(cx + R * Math.sin(t)).toFixed(2), (cy - R * Math.cos(t)).toFixed(2)];
  };
  const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const step = 360 / segments;
  const wedges = [];
  for (let i = 0; i < segments; i++) {
    const a0 = GRADIENT_START_DEG + i * step;
    const mid = a0 + step / 2;
    const [x1, y1] = pt(a0);
    const [x2, y2] = pt(a0 + step + 0.35); // slight overlap prevents anti-alias seams
    wedges.push(`<path d="M50 50L${x1} ${y1}A${R} ${R} 0 0 1 ${x2} ${y2}Z" fill="${hex(colourAt(mid))}"/>`);
  }

  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    '<defs>',
    '<filter id="g" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="5.5"/></filter>',
    background ? '<clipPath id="t"><rect width="100" height="100" rx="22.5"/></clipPath>' : '',
    `<g id="c">${wedges.join('')}</g>`,
    '</defs>',
  ];
  if (background) {
    parts.push(
      '<g clip-path="url(#t)">',
      `<rect width="100" height="100" rx="22.5" fill="${hex(BG)}"/>`,
      '<use href="#c" filter="url(#g)" opacity="0.9"/>',
      '<use href="#c"/>',
      `<circle cx="47.5" cy="47.5" r="31" fill="${hex(BG)}"/>`,
      '</g>',
    );
  } else {
    parts.push(
      '<use href="#c" filter="url(#g)" opacity="0.9"/>',
      '<use href="#c"/>',
      `<circle cx="47.5" cy="47.5" r="31" fill="${hex(BG)}"/>`,
    );
  }
  parts.push('</svg>');
  return parts.join('');
}

module.exports = { logoRgba, toBgraPremultiplied, templateAlpha, logoSvg, colourAt, angleOf, BG };
