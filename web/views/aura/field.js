// The Aura view's colour fields: big soft blobs of the album's colours that drift and breathe.
// They are painted on a tiny canvas (about 160 px across) that CSS stretches over the screen, so
// the GPU only scales one small picture: no full-screen blur. The pure parts (colours from the
// art, tones, where each field is) come first and are tested in tests/test_aura.mjs.

import { effectPixels } from "../../shared/quality.js";

const HEX = /^#[0-9a-f]{6}$/i;

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}
export function rgbToHsv([r, g, b]) {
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
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

// ---- colours from the album art ------------------------------------------------------------

const HUE_BINS = 18;          // 20 degrees each, plus one bin for greys
const MIN_V = 0.1;            // near-black pixels say nothing about the cover's colours

// Up to `n` distinct colours from RGBA pixels (a small downscaled copy of the art), most
// prominent first. Colourful pixels count more than grey ones; greys only make it in when the
// cover has little else. Returns lower-case "#rrggbb".
export function extractColors(data, n = 5) {
  const bins = Array.from({ length: HUE_BINS + 1 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const rgb = [data[i], data[i + 1], data[i + 2]];
    const [h, s, v] = rgbToHsv(rgb);
    if (v < MIN_V) continue;
    const grey = s < 0.16;
    const k = grey ? HUE_BINS : Math.floor(h / (360 / HUE_BINS)) % HUE_BINS;
    const w = grey ? 0.25 * v : (0.35 + s) * v;
    const bin = bins[k];
    bin.w += w; bin.r += rgb[0] * w; bin.g += rgb[1] * w; bin.b += rgb[2] * w;
  }
  const total = bins.reduce((a, b) => a + b.w, 0);
  if (!(total > 0)) return [];
  return bins
    .filter((b) => b.w / total > 0.02)
    .sort((a, b) => b.w - a.w)
    .slice(0, n)
    .map((b) => rgbToHex([b.r / b.w, b.g / b.w, b.b / b.w]));
}

// Squared distance in RGB: two colours closer than ~40 per channel are "the same" field colour.
function close(a, b) {
  const [r1, g1, b1] = hexToRgb(a), [r2, g2, b2] = hexToRgb(b);
  return (r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2 < 42 * 42;
}

// The colours the fields use: the art's own colours first, then the palette (a fixed accent's
// palette replaces both), without near-duplicates, at least 3 (rotated in hue when the sources
// run short, so a one-colour cover still gets a gentle spread) and at most `max`.
// Falls back to a warm amber glow when there is nothing at all.
export const FALLBACK = ["#f08a5d", "#b83b5e", "#6a2c70"];
export function fieldColors(artColors, palette, max = 5) {
  const out = [];
  for (const c of [...(artColors || []), ...(palette || [])]) {
    if (typeof c !== "string" || !HEX.test(c)) continue;
    const lc = c.toLowerCase();
    if (out.some((o) => close(o, lc))) continue;
    out.push(lc);
    if (out.length >= max) break;
  }
  if (!out.length) return FALLBACK.slice();
  const shifts = [32, -32, 64];
  for (let i = 0; out.length < 3; i++) {
    const [h, s, v] = rgbToHsv(hexToRgb(out[0]));
    out.push(rgbToHex(hsvToRgb(h + shifts[i], Math.max(s, 0.35), v)));
  }
  return out;
}

// Dark yellows read as olive and khaki, not as a glow: hues between orange and green are pulled
// toward orange (35 degrees) before they are darkened.
export function warmHue(h) {
  h = ((h % 360) + 360) % 360;
  return h > 35 && h < 85 ? 35 + (h - 35) * 0.3 : h;
}

// A field colour toned for the view: saturation scaled, brightness lifted to a glow and capped
// at the intensity's ceiling, so the white words on top stay readable.
export function tone(hex, { value, sat }) {
  const [h, s, v] = rgbToHsv(hexToRgb(hex));
  const s2 = Math.min(1, Math.max(0.5, s) * sat);   // pale colours turn warm, not grey-khaki
  const v2 = Math.min(value, Math.max(value * 0.72, v));
  return hsvToRgb(warmHue(h), s2, v2).map(Math.round);
}

// The dark base under the fields: the first colour's hue, nearly black.
export function baseColor(hex) {
  const [h, s] = rgbToHsv(hexToRgb(hex));
  return hsvToRgb(warmHue(h), Math.min(0.85, s), 0.055).map(Math.round);
}

// WCAG relative luminance and contrast, for the readability checks in the tests.
export function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// ---- where each field is -------------------------------------------------------------------

// Each field also shifts its colour a little in hue and brightness (`hue`, `lift`), so even a
// one-colour cover gets depth instead of a flat wash.
// Six fields on slow, never-repeating paths (sums of sines with unrelated periods), like wax in
// a lava lamp. x, y: centre in 0..1 of the screen; r: radius in parts of the screen's larger
// side. Periods are in seconds at drift speed 1 (about a minute per loop).
const PATHS = [
  { x: 0.24, y: 0.3, ax: 0.2, ay: 0.16, px: 53, py: 67, r: 0.34, pr: 41, o: 0.0, c: 0, hue: 0, lift: 1 },
  { x: 0.78, y: 0.7, ax: 0.18, ay: 0.2, px: 61, py: 47, r: 0.38, pr: 59, o: 1.7, c: 1, hue: 6, lift: 0.85 },
  { x: 0.7, y: 0.2, ax: 0.22, ay: 0.12, px: 71, py: 59, r: 0.28, pr: 37, o: 3.1, c: 2, hue: -8, lift: 1 },
  { x: 0.2, y: 0.82, ax: 0.16, ay: 0.14, px: 43, py: 73, r: 0.3, pr: 53, o: 4.4, c: 3, hue: 12, lift: 0.7 },
  { x: 0.52, y: 0.52, ax: 0.26, ay: 0.22, px: 79, py: 89, r: 0.22, pr: 47, o: 5.3, c: 4, hue: -12, lift: 0.95 },
  { x: 0.92, y: 0.36, ax: 0.12, ay: 0.24, px: 67, py: 83, r: 0.26, pr: 61, o: 2.4, c: 0, hue: 8, lift: 0.9 },
];
export const FIELD_COUNT = PATHS.length;

// Field i at time t (seconds of drift, already scaled by the drift speed).
export function fieldPose(i, t) {
  const P = PATHS[i % PATHS.length], T = 2 * Math.PI;
  return {
    x: P.x + P.ax * Math.sin((T * t) / P.px + P.o) + 0.04 * Math.sin((T * t) / (P.px * 0.37) + P.o * 2),
    y: P.y + P.ay * Math.sin((T * t) / P.py + P.o * 1.3) + 0.04 * Math.cos((T * t) / (P.py * 0.41) + P.o),
    r: P.r * (1 + 0.14 * Math.sin((T * t) / P.pr + P.o * 0.7)),
    color: P.c, hue: P.hue, lift: P.lift,
  };
}

// The breath with no music level to follow: a slow swell, about six breaths a minute.
export function idleBreath(ms) {
  return 0.5 + 0.5 * Math.sin((2 * Math.PI * ms) / 10000);
}

// A field's own shade of a colour: hue turned by `hue` degrees, brightness times `lift` (at most 1, so a field never passes its intensity ceiling).
export function varyRgb(rgb, hue, lift) {
  const [h, s, v] = rgbToHsv(rgb);
  return hsvToRgb(warmHue(h + hue), s, Math.min(0.92, v * lift)).map(Math.round);
}

// ---- painting (browser only) ---------------------------------------------------------------

const LONG_SIDE = 160;           // pixels of the small canvas along the screen's longer side

export function fieldSpriteGeometry(radius, blur) {
  // With no blur, every radius shares the same profile. With blur, bucket the source
  // radius within half a pixel so scaling a sprite barely changes the blur width.
  const r = blur > 0 ? Math.max(1, Math.round(radius)) : 64;
  return { radius: r, side: 2 * (r + Math.ceil(blur * 3) + 2) };
}

function paintBlob(ctx, x, y, radius, rgb, alpha, core) {
  const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
  grad.addColorStop(0, `rgba(${rgb},${alpha})`);
  grad.addColorStop(core, `rgba(${rgb},${alpha * 0.94})`);
  grad.addColorStop(core + (1 - core) * 0.35, `rgba(${rgb},${alpha * 0.6})`);
  grad.addColorStop(core + (1 - core) * 0.65, `rgba(${rgb},${alpha * 0.22})`);
  grad.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

// A painter for one <canvas>. update(...) every frame it should change; colours glide to new
// ones over about two seconds after a song change.
export function createField(canvas) {
  const ctx = canvas.getContext("2d", { alpha: false });
  let cur = null;                // [{rgb}] current colours, gliding toward `want`
  let want = null;
  let targetShades = [];
  let base = [10, 8, 12], baseWant = base;
  let w = 0, h = 0;
  const blobs = PATHS.map(() => ({ key: null, sprites: new Map() }));

  function size(vw, vh, scale) {
    const W = effectPixels(vw >= vh ? LONG_SIDE : LONG_SIDE * vw / vh, scale);
    const H = effectPixels(vw >= vh ? LONG_SIDE * vh / vw : LONG_SIDE, scale);
    if (W !== w || H !== h) { w = canvas.width = W; h = canvas.height = H; }
  }

  return {
    // colors: toned [r,g,b] list; base: [r,g,b]. instant: no glide (first paint, still frame).
    setColors(colors, baseRgb, instant = false) {
      want = colors.map((c) => c.slice());
      targetShades = PATHS.map(({ c, hue, lift }) => varyRgb(want[c % want.length], hue, lift).join(","));
      baseWant = baseRgb.slice();
      if (instant || !cur) { cur = want.map((c) => c.slice()); base = baseWant.slice(); }
    },
    // t: drift seconds; breath: 0..1 (music level or idle breath); dt: ms since the last paint.
    paint({ t, breath, dt, alpha, core, blur, vw, vh, pulse, scale = 1 }) {
      size(vw, vh, scale);
      if (!cur) return;
      const k = 1 - Math.exp(-Math.max(0, dt) / 700);
      const glide = (a, b) => { for (let j = 0; j < 3; j++) a[j] += (b[j] - a[j]) * k; };
      while (cur.length < want.length) cur.push(cur[cur.length - 1].slice());
      cur.length = want.length;
      cur.forEach((c, i) => glide(c, want[i]));
      glide(base, baseWant);

      ctx.globalCompositeOperation = "source-over";
      ctx.filter = "none";
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgb(${base.map(Math.round).join(",")})`;
      ctx.fillRect(0, 0, w, h);
      const L = Math.max(w, h);
      const swell = pulse ? 1 + 0.16 * breath : 1;
      const glow = pulse ? 0.82 + 0.3 * breath : 1;
      const a = Math.min(1, alpha * glow);
      const sigma = blur * (L / LONG_SIDE);
      const filter = sigma > 0 ? `blur(${sigma}px)` : "none";
      for (let i = 0; i < FIELD_COUNT; i++) {
        const p = fieldPose(i, t);
        const rgb = varyRgb(cur[p.color % cur.length], p.hue, p.lift).join(",");
        const x = p.x * w, y = p.y * h, rad = p.r * L * swell;
        if (rgb !== targetShades[i]) {
          // Preserve the exact HSV colour glide, including when a new song interrupts it.
          ctx.globalAlpha = 1;
          ctx.filter = filter;
          paintBlob(ctx, x, y, rad, rgb, a, core);
          ctx.filter = "none";
          continue;
        }

        const bank = blobs[i], key = `${rgb}|${core}|${sigma}`;
        if (key !== bank.key) { bank.sprites.clear(); bank.key = key; }
        const { radius, side } = fieldSpriteGeometry(rad, sigma);
        let sprite = bank.sprites.get(radius);
        if (!sprite) {
          sprite = canvas.ownerDocument.createElement("canvas");
          sprite.width = sprite.height = side;
          const s = sprite.getContext("2d");
          s.filter = filter;
          paintBlob(s, side / 2, side / 2, radius, rgb, 1, core);
          bank.sprites.set(radius, sprite);
        }
        const half = (side / 2) * rad / radius;
        ctx.globalAlpha = a;
        ctx.drawImage(sprite, x - half, y - half, half * 2, half * 2);
      }
      ctx.globalAlpha = 1;
    },
  };
}

// Colours of a picture (an <img> that has loaded), from a 24 px copy of it. [] when it can't be read.
export function colorsFromImage(img, n = 5) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0, 24, 24);
    return extractColors(x.getImageData(0, 0, 24, 24).data, n);
  } catch {
    return [];
  }
}
