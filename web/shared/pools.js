// Color pools background ("pools"): 5-7 boosted album colors as large pre-blurred blobs
// drifting on compositor-only CSS transforms, with a fine grain overlay, soft dark cushion
// behind the lyrics, and light edge vignette.
//
// Samples the track's cover art (art_url) on a 48x48 offscreen canvas once per song in OKLab
// so the pools match the cover's actual colors and positions (even small vivid regions), and
// boosts chroma/lightness in OKLCH so hue angles never shift (e.g. gold stays gold). Falls
// back to track.palette / track.color when art_url is absent or cannot be read.
//
// Pure color/extraction/layout helpers have no DOM dependency and are tested in tests/test_pools.mjs.

const HEX = /^#[0-9a-f]{6}$/i;
export const SAMPLE_SIZE = 48;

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
  chromaBoost: 1.24,
  minL: 0.44,
  maxL: 0.76,
  lBoost: 1.08,
});

// ---- Color math: sRGB <-> Linear <-> OKLab <-> OKLCH (pure) --------------------------------

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c) {
  const cl = Math.max(0, Math.min(1, c));
  const s = cl <= 0.0031308 ? 12.92 * cl : 1.055 * (cl ** (1 / 2.4)) - 0.055;
  return s * 255;
}

export function rgbToOklab([r, g, b]) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function oklabToLinearSrgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function inGamut(lr, lg, lb) {
  return lr >= -1e-4 && lr <= 1.0001 && lg >= -1e-4 && lg <= 1.0001 && lb >= -1e-4 && lb <= 1.0001;
}

// Convert OKLCH (L, C, H radians) to sRGB hex while preserving hue H by binary-searching C into gamut.
export function oklchToRgb(L, C, H) {
  const clL = Math.max(0, Math.min(1, L));
  const cosH = Math.cos(H);
  const sinH = Math.sin(H);
  let lo = 0;
  let hi = Math.max(0, C);
  let [lr, lg, lb] = oklabToLinearSrgb(clL, hi * cosH, hi * sinH);
  if (!inGamut(lr, lg, lb)) {
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) * 0.5;
      const [mr, mg, mb] = oklabToLinearSrgb(clL, mid * cosH, mid * sinH);
      if (inGamut(mr, mg, mb)) {
        lo = mid;
        lr = mr; lg = mg; lb = mb;
      } else {
        hi = mid;
      }
    }
  }
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}

export function oklabToHex(L, a, b) {
  const C = Math.hypot(a, b);
  const H = Math.atan2(b, a);
  return rgbToHex(oklchToRgb(L, C, H));
}

export function rgbToOklch(rgb) {
  const [L, a, b] = rgbToOklab(rgb);
  return [L, Math.hypot(a, b), Math.atan2(b, a)];
}

// Darken in OKLCH (preserving hue angle) for the base layer behind the pools.
export function darken(hex, maxL = 0.22, chromaMult = 0.9) {
  const [L, C, H] = rgbToOklch(hexToRgb(hex));
  return rgbToHex(oklchToRgb(Math.min(L, maxL), C * chromaMult, H));
}

// Boost chroma and lightness in OKLCH with hue angle H strictly fixed so gold stays gold, never olive.
export function boostColor(hex, opts = BOOST_OPTS, mono = false) {
  const { chromaBoost = 1.24, minL = 0.44, maxL = 0.76, lBoost = 1.08 } = opts;
  let [L, C, H] = rgbToOklch(hexToRgb(hex));
  if (mono || C < 0.015) {
    C = Math.min(0.045, C * 1.1);
    L = Math.max(0.32, Math.min(0.62, L * lBoost));
  } else {
    C = Math.min(0.28, C * chromaBoost);
    L = Math.max(minL, Math.min(maxL, L * lBoost));
  }
  return rgbToHex(oklchToRgb(L, C, H));
}

// ---- Cover image sampling in OKLab (pure) ------------------------------------------------

// Extract up to `count` representative colors with their normalized (x, y) cover positions from
// RGBA pixel data. Drops near-whites and near-blacks unless the cover is mostly neutral extreme,
// and uses vividness-aware farthest-point seeding + OKLab k-means so small vivid regions earn a pool.
export function extractCoverPools(rgba, width, height, { count = 7 } = {}) {
  if (!rgba || !rgba.length || width <= 0 || height <= 0) return [];

  const allPixels = [];
  const filteredPixels = [];

  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 128) continue;
      const [L, a, b] = rgbToOklab([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
      const C = Math.hypot(a, b);
      const px = { L, a, b, C, nx: (x + 0.5) / width, ny };
      allPixels.push(px);
      const nearWhite = L > 0.90 && C < 0.05;
      const nearBlack = L < 0.16 && C < 0.05;
      if (!nearWhite && !nearBlack) filteredPixels.push(px);
    }
  }

  if (!allPixels.length) return [];
  const pixels = filteredPixels.length >= Math.max(4, allPixels.length * 0.03) ? filteredPixels : allPixels;

  // Quantize into a fine grid if huge, or run directly (48x48 <= 2304 pixels).
  const k = Math.min(pixels.length, Math.max(count + 3, 10));

  // Seed 0: pick a strong representative pixel (balances vividness and area).
  const seeds = [];
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < pixels.length; i++) {
    const s = 0.25 + pixels[i].C * 3.0;
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  }
  seeds.push(pixels[bestIdx]);

  const minDistSq = new Float64Array(pixels.length).fill(Infinity);
  for (let s = 1; s < k; s++) {
    const prev = seeds[s - 1];
    let pickIdx = 0;
    let pickVal = -1;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      const dL = p.L - prev.L;
      const da = p.a - prev.a;
      const db = p.b - prev.b;
      const d2 = dL * dL + da * da + db * db;
      if (d2 < minDistSq[i]) minDistSq[i] = d2;
      const score = minDistSq[i] * (0.25 + p.C * 2.5);
      if (score > pickVal) {
        pickVal = score;
        pickIdx = i;
      }
    }
    if (pickVal <= 1e-6) break;
    seeds.push(pixels[pickIdx]);
  }

  const m = seeds.length;
  const centroids = seeds.map((p) => ({ L: p.L, a: p.a, b: p.b }));
  const assign = new Int32Array(pixels.length);

  // Weighted k-means in OKLab (8 iterations).
  for (let iter = 0; iter < 8; iter++) {
    const sumL = new Float64Array(m);
    const sumA = new Float64Array(m);
    const sumB = new Float64Array(m);
    const sumW = new Float64Array(m);

    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < m; c++) {
        const cen = centroids[c];
        const dL = p.L - cen.L;
        const da = p.a - cen.a;
        const db = p.b - cen.b;
        const d2 = dL * dL + da * da + db * db;
        if (d2 < bestD) {
          bestD = d2;
          bestC = c;
        }
      }
      assign[i] = bestC;
      const w = 1 + 2 * p.C;
      sumL[bestC] += p.L * w;
      sumA[bestC] += p.a * w;
      sumB[bestC] += p.b * w;
      sumW[bestC] += w;
    }

    for (let c = 0; c < m; c++) {
      if (sumW[c] > 0) {
        centroids[c].L = sumL[c] / sumW[c];
        centroids[c].a = sumA[c] / sumW[c];
        centroids[c].b = sumB[c] / sumW[c];
      }
    }
  }

  // Gather final cluster stats including area-weighted cover position (x, y).
  const stats = Array.from({ length: m }, () => ({
    L: 0, a: 0, b: 0, wSum: 0, nxSum: 0, nySum: 0, count: 0,
  }));
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const st = stats[assign[i]];
    const w = 1 + 2 * p.C;
    st.L += p.L * w;
    st.a += p.a * w;
    st.b += p.b * w;
    st.wSum += w;
    st.nxSum += p.nx;
    st.nySum += p.ny;
    st.count += 1;
  }

  const rawClusters = [];
  for (const st of stats) {
    if (st.count === 0 || st.wSum === 0) continue;
    const L = st.L / st.wSum;
    const a = st.a / st.wSum;
    const b = st.b / st.wSum;
    const C = Math.hypot(a, b);
    const area = st.count / pixels.length;
    rawClusters.push({
      L,
      a,
      b,
      C,
      area,
      x: st.nxSum / st.count,
      y: st.nySum / st.count,
      score: area * (0.4 + 2.5 * C),
    });
  }

  // Merge clusters that are perceptually very close in OKLab (ΔE < 0.08).
  rawClusters.sort((p, q) => q.score - p.score);
  const merged = [];
  for (const cl of rawClusters) {
    const match = merged.find((ex) => {
      const dL = ex.L - cl.L;
      const da = ex.a - cl.a;
      const db = ex.b - cl.b;
      return Math.hypot(dL, da, db) < 0.08;
    });
    if (match) {
      const tot = match.area + cl.area;
      match.L = (match.L * match.area + cl.L * cl.area) / tot;
      match.a = (match.a * match.area + cl.a * cl.area) / tot;
      match.b = (match.b * match.area + cl.b * cl.area) / tot;
      match.C = Math.hypot(match.a, match.b);
      match.x = (match.x * match.area + cl.x * cl.area) / tot;
      match.y = (match.y * match.area + cl.y * cl.area) / tot;
      match.area = tot;
      match.score = match.area * (0.4 + 2.5 * match.C);
    } else {
      merged.push({ ...cl });
    }
  }

  merged.sort((p, q) => q.score - p.score);
  return merged.slice(0, count).map((cl) => ({
    color: oklabToHex(cl.L, cl.a, cl.b),
    x: cl.x,
    y: cl.y,
    area: cl.area,
    C: cl.C,
  }));
}

// ---- Fallback track color extraction & layout (pure) -------------------------------------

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
  return colors.every((hex) => rgbToOklch(hexToRgb(hex))[1] <= 0.04);
}

export function poolsKey(track) {
  if (!track) return "";
  return (track.art_url || "") + "|" + extractPoolColors(track).join(",");
}

function buildBlobsFromClusters(clusters, { quality = "full" } = {}) {
  const balanced = quality === "balanced";
  const count = balanced ? 4 : BLOB_SLOTS.length;
  const mono = isMonochromePalette(clusters.map((c) => c.color));
  const baseColor = darken(clusters[0].color, 0.22, 0.9);

  const blobs = [];
  for (let i = 0; i < count; i++) {
    const slot = BLOB_SLOTS[i];
    const src = clusters[i % clusters.length];
    const color = boostColor(src.color, BOOST_OPTS, mono);
    // Use the cover position when available, nudged toward the slot on repeated clusters so pools don't stack.
    const repeat = Math.floor(i / clusters.length);
    const hasPos = typeof src.x === "number" && typeof src.y === "number";
    const x = hasPos && repeat === 0 ? Math.round(12 + src.x * 76) : slot.x;
    const y = hasPos && repeat === 0 ? Math.round(12 + src.y * 76) : slot.y;
    blobs.push({
      color,
      x,
      y,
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

export function layoutPoolsFromPixels(rgba, width, height, { quality = "full" } = {}) {
  const balanced = quality === "balanced";
  const count = balanced ? 4 : BLOB_SLOTS.length;
  const clusters = extractCoverPools(rgba, width, height, { count });
  if (!clusters.length) return null;
  return buildBlobsFromClusters(clusters, { quality });
}

export function layoutPools(track, { quality = "full" } = {}) {
  const colors = extractPoolColors(track);
  const clusters = colors.map((color) => ({ color }));
  return buildBlobsFromClusters(clusters, { quality });
}

// ---- Offscreen canvas painting & DOM (browser) -------------------------------------------

let cachedGrainUrl = null;
const sampledCoverCache = new Map(); // art_url -> { rgba, width, height }

function rememberSample(url, sample) {
  if (sampledCoverCache.size >= 8) {
    const firstKey = sampledCoverCache.keys().next().value;
    sampledCoverCache.delete(firstKey);
  }
  sampledCoverCache.set(url, sample);
}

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

function appendPoolsDom(container, layout, { still = false, paused = false } = {}) {
  ensurePoolsStyle();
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

// Render Color pools into `container`: samples track.art_url at 48x48 when available and returns a
// Promise resolving once painted (or null when painted synchronously from cache / palette fallback).
export function renderPoolsScene(container, { track, quality = "full", still = false, paused = false } = {}) {
  const artUrl = track && typeof track.art_url === "string" ? track.art_url : "";
  if (!artUrl) {
    appendPoolsDom(container, layoutPools(track, { quality }), { still, paused });
    return null;
  }

  const cached = sampledCoverCache.get(artUrl);
  if (cached) {
    const layout = layoutPoolsFromPixels(cached.rgba, cached.width, cached.height, { quality })
      || layoutPools(track, { quality });
    appendPoolsDom(container, layout, { still, paused });
    return null;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let layout = null;
      try {
        const c = document.createElement("canvas");
        c.width = SAMPLE_SIZE;
        c.height = SAMPLE_SIZE;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
        rememberSample(artUrl, { rgba: data, width: SAMPLE_SIZE, height: SAMPLE_SIZE });
        layout = layoutPoolsFromPixels(data, SAMPLE_SIZE, SAMPLE_SIZE, { quality });
      } catch {
        layout = null;
      }
      appendPoolsDom(container, layout || layoutPools(track, { quality }), { still, paused });
      resolve();
    };
    img.onerror = () => {
      appendPoolsDom(container, layoutPools(track, { quality }), { still, paused });
      resolve();
    };
    img.src = artUrl;
  });
}
