import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
// Constellation view: each word of the current line becomes a 4-point star.
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { currentLine, currentWord } from "../../shared/timing.js";
import { GAP, mountStatus, statusWords, timedLines } from "../../shared/lyricstatus.js";
import { spring, bloom } from "./spring.js";
import { createStarGlows } from "./glows.js";
import { frameGate, quietCap, followQuality } from "../../shared/framecap.js";
import { effectScale, renderQuality } from "../../shared/quality.js";
import { textScale, accentFor, lyricsFont, backgroundMode, backgroundsFor } from "../../shared/prefs.js";
import { ambientDue } from "./ambient.js";
import { loadLyricsFont, lyricsCanvasFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { createBackdrop } from "../../shared/backdrop.js";
import { readOptions, themeColors, STAR_SIZE, SKY_COUNT, SKY_MAX, LINGER_MS, STAR_POINTS } from "./options.js";
import { mountCard, cardReserve } from "./card.js";

autoHideCursor();

const FADE_MS = 400;        // an old line fading out (lyric time)
const LINE_DRAW_MS = 200;   // a link drawing itself from the previous node
const GHOST_A = 0.16;       // constellation_ghost: the previous line's stars and links, faint
const params = new URLSearchParams(location.search);
// Look options (options.js): read at start and on every settings message, applied live.
let opt = readOptions(null, params);
const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
const reducedMotion = () =>
  !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches) || params.get("motion") === "reduced";
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const drawGlow = createStarGlows();
const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("constellation"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Constellation", groups: QUICK_SETTINGS, bar: mountControlBar(ag, { avoidTop: [".cs-plate"] }) });
// What this look has to say is painted on the canvas, where a screen reader cannot read it: the same
// words go to a status line of its own, mounted with no pixels of its own (the canvas shows them
// already, so the page shows them once) and announced as they change (visible = announced).
const status = mountStatus(document, { visuallyHidden: true });

let W = 1, H = 1, VMIN = 1, dpr = 1, glowScale = 1;
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth; H = window.innerHeight; VMIN = Math.min(W, H);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
}
window.addEventListener("resize", resize);
resize();

window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// ---------- helpers ----------
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
function rgba(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const n = m ? parseInt(m[1], 16) : 0xffd9a0;
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
// a + (b - a) * t for two "#rrggbb" colours
function mixHex(a, b, t) {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  const ch = (s) => Math.round(((x >> s) & 255) + (((y >> s) & 255) - ((x >> s) & 255)) * t);
  return "#" + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, "0");
}
const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';
let fontStyle = "view";   // lyrics_font in use
const font = (weight, px) => lyricsCanvasFont(fontStyle, weight, px, FONT);

// ---------- background stars (normalized, seeded: stable) ----------
// SKY_MAX are made; the sky option draws the first few (the same stars stay put).
const bgStars = (() => {
  const r = rng(90210), out = [];
  for (let i = 0; i < SKY_MAX; i++) {
    out.push({ x: r(), y: r(), s: 0.4 + r() * r() * 1.8, ph: r() * 6.283, sp: 0.3 + r() * 0.9, a: 0.15 + r() * 0.4 });
  }
  return out;
})();
// idleT: wall-clock ms (a fixed phase under ?still=1). No twinkle in reduced motion or
// with the sky motion off.
function drawBackground(idleT, still) {
  ctx.fillStyle = "#cfd8ff";
  const n = SKY_COUNT[opt.sky] ?? 0;
  for (let i = 0; i < n; i++) {
    const s = bgStars[i];
    const tw = still ? 0.8 : 0.6 + 0.4 * Math.sin(idleT * 0.001 * s.sp + s.ph);
    ctx.globalAlpha = s.a * tw;
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, s.s * VMIN / 1000 * 1.4 + 0.3, 0, 6.2832);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------- layout: seeded random walk, crossing-averse ----------
const baseR = () => VMIN * 0.04 * (STAR_SIZE[opt.starsize] || 1);
let ts = 1;   // lyrics_text_scale, read when the settings change
const baseFont = () => VMIN * 0.052 * ts;   // the view's lyric size sets the words' size
// Top edge of the sky the stars may use: below the song card (when it shows), at least 10%.
let cardTop = 0;   // px the card keeps free, set by applyLook()
const padTop = () => Math.min(H * 0.4, Math.max(H * 0.1, cardTop));

// proper intersection of segments ab and cd (shared endpoints do not count)
function segCross(a, b, c, d) {
  const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
// does segment ab touch the rectangle (Liang-Barsky)
function segHitsRect(a, b, x0, y0, x1, y1) {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const P = [-dx, dx, -dy, dy], Q = [a.x - x0, x1 - a.x, a.y - y0, y1 - a.y];
  for (let i = 0; i < 4; i++) {
    if (P[i] === 0) { if (Q[i] < 0) return false; continue; }
    const t = Q[i] / P[i];
    if (P[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}
// Cost of link items[j-1] -> items[j] (nodes up to j must be placed): 10 per crossing
// of an earlier link, 1 per other node's star/label box it passes through.
function linkCost(items, j, R, labelH) {
  const a = items[j - 1], b = items[j];
  let cost = 0;
  for (let k = 1; k < j - 1; k++) if (segCross(a, b, items[k - 1], items[k])) cost += 10;
  for (let m = 0; m <= j; m++) {
    if (m === j - 1 || m === j) continue;
    const it = items[m];
    if (segHitsRect(a, b, it.x - it.hw, it.y - R * 1.1, it.x + it.hw, it.y + R * 1.25 + labelH * 1.1)) cost += 1;
  }
  return cost;
}
function layoutCost(items, R, labelH) {
  let c = 0;
  for (let j = 1; j < items.length; j++) {
    // later nodes' boxes matter too: check against all nodes
    const a = items[j - 1], b = items[j];
    for (let k = 1; k < j - 1; k++) if (segCross(a, b, items[k - 1], items[k])) c += 10;
    for (let m = 0; m < items.length; m++) {
      if (m === j - 1 || m === j) continue;
      const it = items[m];
      if (segHitsRect(a, b, it.x - it.hw, it.y - R * 1.1, it.x + it.hw, it.y + R * 1.25 + labelH * 1.1)) c += 1;
    }
  }
  return c;
}

function walkOnce(seedStr, words) {
  const r = rng(hash(seedStr));
  const R = baseR(), fs = baseFont();
  ctx.font = font(700, fs * 1.1);
  const items = words.map((w) => {
    const tw = ctx.measureText(w.text).width;
    return { text: w.text, hw: Math.max(tw / 2, R * 1.3) };
  });
  const labelH = fs * 1.5;
  // room under a star for the current word's label (its star is 1.75 R, the label 1.25 fs)
  const below = R * 2.3 + VMIN * 0.01 + fs * 1.45;
  const padX = W * 0.1, padY = H * 0.1, padT = padTop();
  const placed = [];
  let ang = r() * Math.PI * 2, px = 0, py = 0;
  const bounds = (it) => ({
    x0: padX + it.hw, x1: Math.max(padX + it.hw, W - padX - it.hw),
    y0: padT + R * 1.4, y1: Math.max(padT + R * 1.4, H - padY - below),
  });
  const overlaps = (x, y, it) => {
    const g = VMIN * 0.015;
    for (const p of placed) {
      if (Math.abs(x - p.x) < it.hw + p.hw + g && Math.abs(y - p.y) < R * 2.8 + labelH + g) return true;
    }
    return false;
  };
  for (let i = 0; i < items.length; i++) {
    const it = items[i], b = bounds(it);
    let pos = null, posAng = ang;
    if (i === 0) {
      pos = {
        x: b.x0 + (b.x1 - b.x0) * (0.2 + r() * 0.6),
        y: b.y0 + (b.y1 - b.y0) * (0.2 + r() * 0.6),
      };
    } else {
      const dist0 = VMIN * (0.3 + r() * 0.3);
      const wide = W > H;
      const costAt = (x, y) => { it.x = x; it.y = y; return linkCost(items, i, R, labelH); };
      let bestC = Infinity;
      // seeded candidates around the walk direction: first clean one wins, else fewest crossings
      for (let k = 0; k < 60; k++) {
        const a = ang + (r() - 0.5) * (1.8 + k * 0.15);
        const d = dist0 * (1 + k * 0.02);
        const x = px + Math.cos(a) * d * (wide ? 1.7 : 0.7);
        const y = py + Math.sin(a) * d * (wide ? 0.7 : 1.7);
        if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
        if (overlaps(x, y, it)) continue;
        const c = costAt(x, y);
        if (c < bestC) { pos = { x, y }; bestC = c; posAng = a; }
        if (c === 0) break;
      }
      if (!pos || bestC > 0) { // fallback: any free spot; fewest crossings, then nearest the previous word
        let nearD = Infinity;
        for (let k = 0; k < 120; k++) {
          const x = b.x0 + (b.x1 - b.x0) * r(), y = b.y0 + (b.y1 - b.y0) * r();
          if (overlaps(x, y, it)) continue;
          const c = costAt(x, y), d = Math.hypot(x - px, y - py);
          if (c < bestC || (c === bestC && d < nearD)) { pos = { x, y }; bestC = c; nearD = d; posAng = Math.atan2(y - py, x - px); }
        }
      }
      if (!pos) pos = { x: b.x0 + (b.x1 - b.x0) * r(), y: b.y0 + (b.y1 - b.y0) * r() };
      ang = posAng;
    }
    it.x = pos.x; it.y = pos.y; px = pos.x; py = pos.y;
    placed.push(it);
  }
  // Fit: stretch (never shrink) the walk so its box, labels included, is centred
  // and fills the middle ~80% of the viewport. Stretching only grows distances,
  // so no overlaps appear; per-axis scaling keeps link crossings as they were.
  const maxHw = Math.max(...items.map((i) => i.hw));
  const fit = (key, lo, hi) => {
    const vals = items.map((i) => i[key]);
    const mn = Math.min(...vals), mx = Math.max(...vals);
    const span = mx - mn, tgt = hi - lo;
    if (span < 1 || tgt <= span) {
      const off = (lo + hi) / 2 - (mn + mx) / 2;
      for (const i of items) i[key] += off;
    } else {
      for (const i of items) i[key] = lo + ((i[key] - mn) / span) * tgt;
    }
  };
  fit("x", W * 0.1 + maxHw, W * 0.9 - maxHw);
  fit("y", padT + R * 1.4, H * 0.9 - below);
  return { items, cost: layoutCost(items, R, labelH) };
}

// Up to 16 seeded walks; the first with no crossings wins, else the fewest.
// Deterministic per line and viewport.
function layoutLine(seedStr, words) {
  let best = null;
  for (let a = 0; a < 16; a++) {
    const res = walkOnce(a === 0 ? seedStr : `${seedStr}#${a}`, words);
    if (!best || res.cost < best.cost) best = res;
    if (res.cost === 0) break;
  }
  return best.items;
}

// ---------- drawing ----------
// A star with `points` spikes (4 or 6), or a round dot (0).
function starPath(x, y, R, rot, points) {
  ctx.beginPath();
  if (!points) { ctx.arc(x, y, R * 0.42, 0, 6.2832); return; }
  const pinch = R * (points === 6 ? 0.24 : 0.16);
  const step = (Math.PI * 2) / points;
  for (let i = 0; i < points; i++) {
    const a0 = rot + i * step, a1 = a0 + step / 2, a2 = a0 + step;
    if (i === 0) ctx.moveTo(x + Math.cos(a0) * R, y + Math.sin(a0) * R);
    ctx.quadraticCurveTo(x + Math.cos(a1) * pinch, y + Math.sin(a1) * pinch,
      x + Math.cos(a2) * R, y + Math.sin(a2) * R);
  }
  ctx.closePath();
}

// The star's radius (before the bloom), for its relative size 0..1 and how current it is.
const starRadius = (size, cur) => baseR() * (0.5 + size * 0.9) * (1 + 0.25 * cur);

// cur 0..1: how "current" the star is; scale: bloom multiplier; flash 0..1: glow flash in
// the accent colour; pulse: the slow shimmer (off in reduced motion / sky motion off).
function drawStar(x, y, size, alpha, col, cur, scale, flash, idleT, idx, pulse) {
  const R = starRadius(size, cur) * scale;
  const r = pulse ? R * (1 + 0.06 * Math.sin(idleT * 0.003 + idx)) : R;
  if (r <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  // halo: cool and small for earlier stars, the accent for the current one
  const hr = r * (2.4 + 0.8 * cur);
  if (cur <= 0) drawGlow(ctx, "halo", col.halo, x, y, hr, dpr, glowScale);
  else if (cur >= 1) drawGlow(ctx, "current", col.accent, x, y, hr, dpr, glowScale);
  else {
    // Only the previous word changes hue, briefly. Keep its exact interpolation.
    const hc = mixHex(col.halo, col.accent, cur);
    const g = ctx.createRadialGradient(x, y, 0, x, y, hr);
    g.addColorStop(0, rgba(hc, 0.2 + 0.32 * cur));
    g.addColorStop(1, rgba(hc, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - hr, y - hr, hr * 2, hr * 2);
  }
  if (flash > 0.004) {
    ctx.globalAlpha = alpha * flash;
    drawGlow(ctx, "flash", col.accent, x, y, baseR() * 4.2, dpr, glowScale);
    ctx.globalAlpha = alpha;
  }
  const points = STAR_POINTS[opt.stars] ?? 4;
  starPath(x, y, r, -Math.PI / 2, points);
  ctx.fillStyle = cur > 0.5 ? "#ffffff" : "#f0f3ff";
  ctx.fill();
  if (cur > 0.5) {
    ctx.beginPath(); ctx.arc(x, y, r * (points ? 0.2 : 0.22), 0, 6.2832);
    ctx.fillStyle = col.core; ctx.fill();
  }
  ctx.restore();
}

// A pure function of lyric time: age = pos - start_ms of word `wordIndex`.
// Earlier words step down on a spring; the newest node blooms, its link draws
// itself; its label fades in with the star (about 60 ms). alphaMul: the stars and links;
// labelMul (0..1, on top of alphaMul): the words (a ghost line keeps its stars, not its words).
function drawConstellation(items, wordIndex, age, col, alphaMul, labelMul, idleT, reduced, pulse) {
  const n = Math.min(wordIndex, items.length - 1);
  if (n < 0) return;
  const fadeT = clamp01(age / 120);
  const trans = reduced ? 1 : spring(age);
  const dist = (i) => (i === n ? 0 : (n - i) - 1 + trans);
  const sizeOf = (d) => Math.max(0.42, 1 - 0.22 * d);
  const alphaOf = (d) => Math.max(0.55, 1 - 0.2 * d);
  const drawP = reduced ? 1 : easeOut(clamp01(age / LINE_DRAW_MS));
  const labelT = reduced ? fadeT : clamp01(age / 60); // the label arrives with the star, not after the link has drawn

  if (opt.links !== "none") {
    const lw = Math.max(1, VMIN * 0.0016);
    const gap = baseR() * 0.75;   // links stop short of the stars, as on a star chart
    ctx.save();
    ctx.lineCap = "round";
    if (opt.links === "dashed") ctx.setLineDash([VMIN * 0.009, VMIN * 0.011]);
    for (let i = 1; i <= n; i++) {
      const a = items[i - 1], b = items[i];
      let al = Math.min(alphaOf(dist(i - 1)), alphaOf(dist(i))) * 0.62 * alphaMul;
      if (i === n && reduced) al *= fadeT;
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      if (len < gap * 2.5 || al <= 0.003) continue;
      const ux = dx / len, uy = dy / len;
      const ax = a.x + ux * gap, ay = a.y + uy * gap;
      let bx = b.x - ux * gap, by = b.y - uy * gap;
      if (i === n) { bx = ax + (bx - ax) * drawP; by = ay + (by - ay) * drawP; }
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.strokeStyle = rgba(col.link, Math.min(1, al * 0.22));   // soft halo (a wide faint stroke, no blur)
      ctx.lineWidth = lw * 4;
      ctx.stroke();
      ctx.strokeStyle = rgba(col.link, Math.min(1, al));
      ctx.lineWidth = lw;
      ctx.stroke();
    }
    ctx.restore();
  }
  for (let i = 0; i <= n; i++) {
    const it = items[i], d = dist(i), isNew = i === n;
    const cur = isNew ? 1 : i === n - 1 && !reduced ? clamp01(1 - trans) : 0;
    const size = sizeOf(d);
    let al = alphaOf(d), scale = 1, flash = 0, labelA = labelMul;
    if (isNew) {
      labelA *= labelT;
      if (reduced) al *= fadeT;
      else { scale = bloom(age); al *= clamp01(age / 60); flash = Math.pow(1 - clamp01(age / 450), 2); }
    }
    al *= alphaMul;
    if (al <= 0.003) continue;
    drawStar(it.x, it.y, size, al, col, cur, scale, flash * labelMul, idleT, i, pulse);
    if (labelA <= 0.003) continue;
    const mid = 0.55 + 0.45 * size;
    const fs = baseFont() * (cur * 1.25 + (1 - cur) * mid);
    const starR = starRadius(size, cur);
    ctx.save();
    ctx.globalAlpha = al * (cur > 0.5 ? 1 : 0.92) * labelA;
    ctx.font = font(cur > 0.5 ? 700 : 600, fs);
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    ctx.fillStyle = cur > 0.5 ? "#ffffff" : col.label;
    if (cur > 0.5) { ctx.shadowColor = rgba(col.accent, 0.8); ctx.shadowBlur = fs * 0.5; }
    ctx.fillText(it.text, it.x, it.y + starR * 1.3 + VMIN * 0.01);
    ctx.restore();
  }
}

function drawMessage(main, sub) {
  ctx.save();
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = "#e7ecff";
  ctx.globalAlpha = 0.85;
  ctx.font = font(600, VMIN * 0.05);
  ctx.fillText(main, W / 2, H / 2, W * 0.9);
  if (sub) {
    ctx.globalAlpha = 0.5;
    ctx.font = font(400, VMIN * 0.028);
    ctx.fillText(sub, W / 2, H / 2 + VMIN * 0.06, W * 0.9);
  }
  ctx.restore();
}

// ---------- state ----------
const layouts = new Map(); // `${W}x${H}|${lineKey}` -> laid-out items (deterministic, so safe to cache)
ag.on("settings", () => {
  const v = textScale(ag.settings, "constellation");
  if (v === ts) return;
  ts = v;
  layouts.clear();   // label sizes changed: every line is laid out again
});
// lyrics_font: loaded first, then switched and every line laid out again at once (the labels'
// widths shape the star walk). lyrics_align does not apply: the stars are placed by a walk.
let fontWanted = "view";
ag.on("settings", () => {
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    fontStyle = f;
    layouts.clear();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", () => layouts.clear());
function layoutFor(lineKey, words) {
  const key = `${W}x${H}|${lineKey}`;
  let items = layouts.get(key);
  if (!items) {
    if (layouts.size > 24) layouts.delete(layouts.keys().next().value);
    items = layoutLine(lineKey, words);
    layouts.set(key, items);
  }
  return items;
}

// ---------- look options and the song card ----------
const card = mountCard(document);
let colors = themeColors(opt.colors, null);
let layoutSig = "";
// Re-read the options (settings, then URL overrides) and apply them: the card, the colours,
// and a fresh layout when anything that shapes the star walk changed.
function applyLook() {
  opt = readOptions(ag.settings, params);
  glowScale = effectScale(renderQuality(ag.settings));
  colors = themeColors(opt.colors, accentFor(ag.track, ag.settings).color);
  cardTop = ag.track ? cardReserve(opt.card, VMIN / 100) : 0;
  const sig = [opt.starsize, cardTop].join("|");
  if (sig !== layoutSig) { layoutSig = sig; layouts.clear(); }
  card.update(ag.track, { mode: opt.card, position: opt.cardpos, accent: colors.accent, reduced: reducedMotion() });
}
ag.on("settings", applyLook);
ag.on("track", applyLook);
window.addEventListener("resize", applyLook);
if (mq && mq.addEventListener) mq.addEventListener("change", applyLook);
applyLook();

// Camera drift: a few percent of the screen over tens of seconds (wall clock, idle).
function camera(idleT, still) {
  if (still) return { dx: 0, dy: 0, z: 1 };
  const T = Math.PI * 2;
  return {
    dx: Math.sin(idleT * T / 47000) * W * 0.018,
    dy: Math.sin(idleT * T / 61000 + 1) * H * 0.014,
    z: 1 + 0.015 * Math.sin(idleT * T / 83000 + 2),
  };
}

const gate = frameGate();
let ambientAt = -1e9;   // performance.now() when the background's fields last took a new pose
function frame(now) {
  // Paused, only slow ambient motion is left (the lyric position stands still): 30 fps is enough.
  gate.setFps(quietCap(!!(ag.playback && ag.playback.playing)));
  if (!gate(now)) return;
  // One slow clock (ambient.js) for the background's drifting fields: they take their new pose in
  // this frame, at 30 Hz. The background has no loop of its own (createBackdrop({ stepped: true }),
  // at the end of this file), so the view writes the screen once a frame instead of twice: two
  // 30 Hz grids of their own land on different frames of a 60 Hz screen, and the compositor then
  // paints the screen twice as often for the same picture. The poses are the same as before, and
  // so is their rate.
  const ambient = ambientDue(now, ambientAt);
  if (ambient) ambientAt = now;
  const reduced = reducedMotion();
  const still = reduced;   // no drift, twinkle or shimmer (the sky always moves otherwise)
  const idleT = STILL ? 20000 : now;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const cam = camera(idleT, still || STILL);
  ctx.save();
  ctx.translate(W / 2 + cam.dx * 0.4, H / 2 + cam.dy * 0.4); // background drifts less: parallax
  ctx.scale(1 + (cam.z - 1) * 0.4, 1 + (cam.z - 1) * 0.4);
  ctx.translate(-W / 2, -H / 2);
  drawBackground(idleT, still);
  ctx.restore();

  const track = ag.track, lyr = ag.lyrics;
  // Timed lines, or plain lyrics laid out on an even share of the song: untimed lyrics are read as
  // text, as in every look.
  const lines = timedLines(track, lyr, ag.syncedLines);
  // the song card shows the title: then the message is only the status
  const titled = (sub) => (opt.card !== "off" ? [sub, null] : [track.title, sub]);
  let message = null;
  let spokenLine = "";

  if (!lines) {
    const kind = !track ? "idle" : (!lyr || lyr.track_id !== track.id || lyr.status === "loading" ? "loading" : lyr.status);
    // One wording for every look (shared/lyricstatus.js).
    const text = statusWords(kind, ag.connected);
    message = track ? titled(text) : [text, null];
  } else {
    // Everything below is a pure function of the lyric position (seek-safe).
    const pos = ag.livePositionMs();
    const ci = currentLine(lines, pos).index;
    const tail = LINGER_MS[opt.linger] ?? LINGER_MS.normal;
    let hasLine = false;
    ctx.save();
    ctx.translate(W / 2 + cam.dx, H / 2 + cam.dy);
    ctx.scale(cam.z, cam.z);
    ctx.translate(-W / 2, -H / 2);
    // older lines first (fading out, or faint ghosts), then the current one
    for (let li = Math.max(0, ci - (opt.ghost ? 2 : 1)); li <= ci && li >= 0; li++) {
      const line = lines[li], next = lines[li + 1], after = lines[li + 2];
      const fadeStart = Math.min(line.end_ms + tail, next ? next.start_ms : Infinity);
      const lineAlpha = 1 - clamp01((pos - fadeStart) / FADE_MS);
      // constellation_ghost: a finished line stays faint until the line after the next begins
      const ghostA = opt.ghost ? GHOST_A * (after ? 1 - clamp01((pos - after.start_ms) / FADE_MS) : 1) : 0;
      const starA = Math.max(lineAlpha, ghostA);
      if (starA <= 0.003) continue;
      const cw = currentWord(line, pos);
      if (cw.index < 0) continue;
      const lineKey = `${track.id}|${line.start_ms}|${line.text}`;
      const items = layoutFor(lineKey, cw.words);
      drawConstellation(items, cw.index, pos - cw.word.start_ms, colors, starA, lineAlpha / starA, idleT, reduced, !still && !STILL);
      if (lineAlpha > 0.003) {
        hasLine = true;
        spokenLine = line.text.trim();
      }
    }
    ctx.restore();
    if (!hasLine) message = [GAP, null];
  }

  if (message) drawMessage(message[0], message[1]);
  // The words on the canvas, in words: the whole message or the active line, never a summary of it.
  status.set(message ? [message[0], message[1]].filter(Boolean).join(". ") : spokenLine);
  if (ambient) backLayer.step(now);
}
startVisibleLoop(frame);

// ---- background behind the view (settings.constellation_background: black, art, color or cover) ----
// Like mountBackdrop (shared/backdrop.js), but stepped: the colour fields drift from this view's
// own frame loop (frame(), above) rather than from a second loop of their own, so the view writes
// every frame it draws and no more.
const bdStill = params.has("still") && params.get("still") !== "0";
const bdBg = params.get("bg");
const bdUrlMode = backgroundsFor("constellation").includes(bdBg) ? bdBg : null;
const backLayer = createBackdrop({ still: bdStill, stepped: true });
function syncBackLayer() {
  backLayer.update({
    mode: bdUrlMode || backgroundMode(ag.settings, "constellation"),
    track: ag.track, reduced: reducedMotion(), settings: ag.settings,
    playing: !(ag.playback && ag.playback.playing === false),
  });
}
ag.on("settings", syncBackLayer);
ag.on("track", syncBackLayer);
ag.on("playback", syncBackLayer);
if (mq && mq.addEventListener) mq.addEventListener("change", syncBackLayer);
syncBackLayer();
