// Color pools background ("pools"): 5-7 saturated, boosted album colors as large
// pre-blurred blobs drifting on compositor-only CSS transforms, with a fine grain overlay,
// soft dark cushion behind the lyrics, and light edge vignette.
//
// Pure color/layout helpers have no DOM dependency and are tested in tests/test_pools.mjs.

const HEX = /^#[0-9a-f]{6}$/i;

export const DEFAULT_POOL_COLORS = Object.freeze([
  "#3b495e",
  "#2b588f",
  "#4f46e5",
  "#1e293b",
  "#64748b",
]);

export const BLOB_SLOTS = Object.freeze([
  { x: 16, y: 20, size: 68, alpha: 0.96, blend: "normal", anim: "ag-pool-orbit-a", dur: 16, delay: -3 },
  { x: 82, y: 22, size: 70, alpha: 0.94, blend: "normal", anim: "ag-pool-orbit-b", dur: 19, delay: -7 },
  { x: 24, y: 76, size: 64, alpha: 0.92, blend: "normal", anim: "ag-pool-orbit-c", dur: 15, delay: -11 },
  { x: 46, y: 36, size: 50, alpha: 0.78, blend: "screen", anim: "ag-pool-orbit-d", dur: 13, delay: -5 },
  { x: 80, y: 78, size: 74, alpha: 0.94, blend: "normal", anim: "ag-pool-orbit-a", dur: 22, delay: -14 },
  { x: 64, y: 54, size: 54, alpha: 0.80, blend: "normal", anim: "ag-pool-orbit-b", dur: 17, delay: -9 },
  { x: 12, y: 52, size: 58, alpha: 0.88, blend: "normal", anim: "ag-pool-orbit-c", dur: 20, delay: -2 },
]);

export const BOOST_OPTS = Object.freeze({
  satBoost: 1.28,
  minL: 0.28,
  maxL: 0.56,
  lBoost: 1.15,
});

// ---- Color math (pure) -------------------------------------------------------------------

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

export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function darken(hex, maxV, satMult = 1.08) {
  const [h, s, v] = rgbToHsv(hexToRgb(hex));
  return rgbToHex(hsvToRgb(h, Math.min(1, s * satMult), Math.min(v, maxV)));
}

export function boostColor(hex, opts = BOOST_OPTS, mono = false) {
  const { satBoost = 1.28, minL = 0.28, maxL = 0.56, lBoost = 1.15 } = opts;
  let [h, s, l] = rgbToHsl(hexToRgb(hex));
  if (!mono && s > 0.05) {
    s = Math.min(0.98, s * satBoost);
  } else if (mono) {
    s = Math.min(0.45, s * 1.15);
  }
  l = Math.max(minL, Math.min(maxL, l * lBoost));
  return rgbToHex(hslToRgb(h, s, l));
}

// ---- Track color extraction & layout (pure) ----------------------------------------------

function pushHexes(out, seen, val) {
  if (typeof val === "string") {
    if (HEX.test(val)) {
      const low = val.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        out.push(low);
      }
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) pushHexes(out, seen, item);
  } else if (val && typeof val === "object") {
    for (const item of Object.values(val)) pushHexes(out, seen, item);
  }
}

export function extractPoolColors(track) {
  const out = [];
  const seen = new Set();
  if (track && typeof track === "object") {
    pushHexes(out, seen, track.palette);
    pushHexes(out, seen, track.palette_sides);
    pushHexes(out, seen, track.color);
  }
  return out.length ? out : [...DEFAULT_POOL_COLORS];
}

export function isMonochromePalette(colors) {
  return colors.every((hex) => rgbToHsl(hexToRgb(hex))[1] <= 0.14);
}

// Expand a short palette (e.g. 1-3 colors) with subtle hue/lightness variations so all blob slots
// read as distinct pools rather than identical copies.
function expandColors(colors, targetCount) {
  const out = [...colors];
  const shifts = [22, -26, 44, -42, 14, -16];
  let idx = 0;
  while (out.length < targetCount) {
    const base = colors[idx % colors.length];
    const [h, s, l] = rgbToHsl(hexToRgb(base));
    const dh = shifts[idx % shifts.length];
    const dl = idx % 2 === 0 ? 0.06 : -0.05;
    out.push(rgbToHex(hslToRgb(h + dh, s, Math.max(0.12, Math.min(0.75, l + dl)))));
    idx += 1;
  }
  return out.slice(0, targetCount);
}

export function poolsKey(track) {
  if (!track) return "";
  return extractPoolColors(track).join(",");
}

export function layoutPools(track, { quality = "full" } = {}) {
  const balanced = quality === "balanced";
  const count = balanced ? 4 : BLOB_SLOTS.length;
  const raw = extractPoolColors(track);
  const mono = isMonochromePalette(raw);
  const colors = expandColors(raw, count);
  const baseColor = darken(colors[0], 0.14, 1.15);

  const blobs = [];
  for (let i = 0; i < count; i++) {
    const slot = BLOB_SLOTS[i];
    const color = boostColor(colors[i], BOOST_OPTS, mono);
    blobs.push({
      color,
      x: slot.x,
      y: slot.y,
      size: balanced ? slot.size + 6 : slot.size,
      alpha: slot.alpha,
      blend: balanced ? "normal" : slot.blend,
      anim: slot.anim,
      dur: slot.dur,
      delay: slot.delay,
    });
  }

  return { baseColor, blobs, balanced, mono };
}

// ---- Offscreen canvas painting & DOM (browser) -------------------------------------------

let cachedGrainUrl = null;

export function ensurePoolsStyle() {
  if (typeof document === "undefined") return;
  if (document.getElementById("ag-pools-css")) return;
  const link = document.createElement("link");
  link.id = "ag-pools-css";
  link.rel = "stylesheet";
  link.href = new URL("./pools.css", import.meta.url).href;
  document.head.appendChild(link);
}

export function makeBlurredBlobCanvas(hex, size = 160, blurPx = 15) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const [r, g, b] = hexToRgb(hex);

  ctx.filter = `blur(${blurPx}px)`;
  const cx = size * 0.5, cy = size * 0.5, rad = size * 0.28;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
  grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
  grad.addColorStop(0.55, `rgba(${r},${g},${b},0.85)`);
  grad.addColorStop(0.84, `rgba(${r},${g},${b},0.34)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rad, rad * 0.84, 0.45, 0, Math.PI * 2);
  ctx.fill();
  ctx.filter = "none";
  return c;
}

export function makeGrainDataUrl() {
  if (cachedGrainUrl) return cachedGrainUrl;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(size, size);
  const d = img.data;
  let seed = 1337;
  for (let i = 0; i < d.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  cachedGrainUrl = `url("${c.toDataURL("image/png")}")`;
  return cachedGrainUrl;
}

export function renderPoolsScene(container, { track, quality = "full", still = false, paused = false } = {}) {
  ensurePoolsStyle();
  const layout = layoutPools(track, { quality });
  const canvasSize = layout.balanced ? 80 : 160;
  const blurPx = layout.balanced ? 8 : 15;

  const root = document.createElement("div");
  root.className = "ag-pools";
  if (still || paused) root.classList.add("is-still");
  if (layout.balanced) root.classList.add("is-balanced");
  root.style.backgroundColor = layout.baseColor;

  const field = document.createElement("div");
  field.className = "ag-pools-field";

  for (const b of layout.blobs) {
    const canvas = makeBlurredBlobCanvas(b.color, canvasSize, blurPx);
    canvas.className = "ag-pools-blob";
    canvas.style.setProperty("--x", `${b.x}%`);
    canvas.style.setProperty("--y", `${b.y}%`);
    canvas.style.setProperty("--size", `${b.size}vmax`);
    canvas.style.setProperty("--alpha", String(b.alpha));
    canvas.style.setProperty("--blend", b.blend);
    canvas.style.setProperty("--anim", b.anim);
    canvas.style.setProperty("--dur", `${b.dur}s`);
    canvas.style.setProperty("--delay", `${b.delay}s`);
    field.appendChild(canvas);
  }

  const cushion = document.createElement("div");
  cushion.className = "ag-pools-cushion";

  const vignette = document.createElement("div");
  vignette.className = "ag-pools-vignette";

  const grain = document.createElement("div");
  grain.className = "ag-pools-grain";
  grain.style.backgroundImage = makeGrainDataUrl();

  root.append(field, cushion, vignette, grain);
  container.appendChild(root);
  return root;
}
