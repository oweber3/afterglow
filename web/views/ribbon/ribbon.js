import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { timingAt, wordTimings } from "../../shared/timing.js";
import { lyricsId, mountStatus, statusAt, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { spring } from "./spring.js";
import { frameGate, quietCap, followQuality } from "../../shared/framecap.js";
import { effectScale, renderQuality } from "../../shared/quality.js";
import { createRibbonGlow } from "./glows.js";
import { textScale, accentFor, lyricsFont, lyricsAlign, backgroundMode, backgroundsFor } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont, lyricsCanvasFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { OPTIONS, waveAmplitude, HEAD, springFor } from "./options.js";
import { createOptionStore } from "../../shared/optionstore.js";
import { mountSongCard, cardShown, songProgress, stepFade, cardWave } from "./songcard.js";
import { createCardClock } from "../../shared/cardclock.js";
import { driftDue } from "./clock.js";
import { createBackdrop } from "../../shared/backdrop.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
const params = new URLSearchParams(location.search);
// ---- this view's own options (options.js): song card, ribbon, words ----
let storage = null;
try { storage = window.localStorage; } catch { /* unavailable */ }
const opts = createOptionStore(ag, OPTIONS, { view: "ribbon", params, storage });
// ---- the Settings button on the player bar: a small panel with this view's look ----
// The view's options and the lyric options it follows: web/shared/data/viewoptions.json.
export const QUICK_SETTINGS = viewQuickOptions("ribbon");
const bar = mountControlBar(ag, { avoidTop: [".rc"] });
{
  const ag = opts.panelClient;   // the client as the panel sees it: with this view's own options too
  mountQuickPanel(ag, { title: "Ribbon", groups: QUICK_SETTINGS, bar });
}
const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
const reduced = () =>
  params.get("motion") === "reduced" || !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches);

const rootEl = document.getElementById("root");
const linesEl = document.getElementById("lines");
const canvas = document.getElementById("trail");
const ctx = canvas.getContext("2d");
const drawGlow = createRibbonGlow();
let glowScale = 1;
const syncGlowScale = () => { glowScale = effectScale(renderQuality(ag.settings)); };
ag.on("settings", syncGlowScale);
window.addEventListener("resize", syncGlowScale);
syncGlowScale();
const songCard = mountSongCard(rootEl);
// The status line: one short message whenever there is no lyric to read, so the view is never a
// blank screen (shared/lyricstatus.js). Its own paper-white words, on this view's type.
const status = mountStatus(document);

const FONT = '"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif';
const SLIDE_STIFFNESS = 450;  // line slide: a little quicker than the default spring
const SLIDE_DAMPING = 26;
const SLIDE_MS = 600;         // after this the slide spring counts as settled
const IN_FADE_MS = 140;
const OUT_FADE_MS = 110;      // fades faster than it slides
const EARLY_MS = 150;
const OUT_MS = 320;           // an old line is gone this long after it ends
const FADE_MS = 120;          // reduced motion
const SPACE = 30;             // word gap at 100 px type
const TRACK_FADE_MS = 500;
const LIFT = 0.17;            // current word lifts this many em off the curve
const TRAIL_DROP = 0.68;      // trail sits this many em under the curve
const CHUNK = 8;              // trail samples per stroke

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;

// ---------- options ----------
// Option values (opts.values) as they stand; see applyOptions.
let O = opts.values;
let slide = springFor("normal", SLIDE_STIFFNESS, SLIDE_DAMPING), slideMs = SLIDE_MS;
let reserve = 0;   // px kept free at the top for the song card
function applyOptions(v) {
  const waveChanged = !O || v.ribbon_wave !== O.ribbon_wave;
  O = v;
  slide = springFor(v.ribbon_speed, SLIDE_STIFFNESS, SLIDE_DAMPING);
  slideMs = SLIDE_MS * Math.sqrt(SLIDE_STIFFNESS / slide.stiffness);   // settles later when calmer
  document.documentElement.dataset.sung = v.ribbon_sung;
  if (waveChanged && W) resize();   // the curves are built again
}

// ---------- geometry ----------
let W = 0, H = 0, MN = 1, portrait = false, A = 0, baseL = 1;

function resize() {
  W = window.innerWidth; H = window.innerHeight; MN = Math.min(W, H);
  portrait = H > W;
  A = waveAmplitude(O.ribbon_wave, H, portrait);
  canvas.width = W; canvas.height = H;
  baseL = buildCurve(H / 2, 1).L;
  for (const l of layouts.values()) l.el.remove();
  layouts.clear();
}

// One S-shaped curve (a full sine period across the screen), resampled at even arc length.
function buildCurve(cy, sign) {
  const x0 = 0.06 * W, x1 = 0.94 * W, N = 600;
  const us = new Float32Array(N + 1), cum = new Float32Array(N + 1);
  let px = x0, py = cy, L = 0;
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const x = x0 + u * (x1 - x0), y = cy - sign * A * Math.sin(2 * Math.PI * u);
    if (i) L += Math.hypot(x - px, y - py);
    cum[i] = L; us[i] = u; px = x; py = y;
  }
  const M = 320, ds = L / M;
  const xs = new Float32Array(M + 1), ys = new Float32Array(M + 1), as = new Float32Array(M + 1);
  let j = 0;
  for (let k = 0; k <= M; k++) {
    const s = k * ds;
    while (j < N - 1 && cum[j + 1] < s) j++;
    const span = cum[j + 1] - cum[j] || 1;
    const u = lerp(us[j], us[j + 1], clamp01((s - cum[j]) / span));
    xs[k] = x0 + u * (x1 - x0);
    ys[k] = cy - sign * A * Math.sin(2 * Math.PI * u);
    const dydx = (-sign * A * 2 * Math.PI * Math.cos(2 * Math.PI * u)) / (x1 - x0);
    as[k] = Math.atan(dydx);
  }
  return { L, ds, M, xs, ys, as };
}

const P = { x: 0, y: 0, a: 0 };
// Point on the curve at arc position s; extends along the end tangents outside [0, L].
function pointAt(c, s, o = P) {
  if (s <= 0) { const a = c.as[0]; o.x = c.xs[0] + Math.cos(a) * s; o.y = c.ys[0] + Math.sin(a) * s; o.a = a; return o; }
  if (s >= c.L) {
    const a = c.as[c.M], d = s - c.L;
    o.x = c.xs[c.M] + Math.cos(a) * d; o.y = c.ys[c.M] + Math.sin(a) * d; o.a = a; return o;
  }
  const f = s / c.ds, k = Math.min(c.M - 1, Math.floor(f)), t = f - k;
  o.x = lerp(c.xs[k], c.xs[k + 1], t); o.y = lerp(c.ys[k], c.ys[k + 1], t); o.a = lerp(c.as[k], c.as[k + 1], t);
  return o;
}

// ---------- text measuring ----------
const mctx = document.createElement("canvas").getContext("2d");
let fontStyle = "view";   // lyrics_font in use (the measuring font follows it)
mctx.font = lyricsCanvasFont(fontStyle, 800, 100, FONT);
// Advance of each glyph of a word at 100 px, including the kerning with the next glyph.
const wAdvCache = new Map();
function advances(text) {
  let v = wAdvCache.get(text);
  if (v) return v;
  const chars = Array.from(text);
  const w1 = (s) => mctx.measureText(s).width;
  v = chars.map((ch, i) => {
    const next = chars[i + 1];
    return (next ? w1(ch + next) - w1(next) : w1(ch)) + 2;
  });
  wAdvCache.set(text, v);
  return v;
}
const wordWidth = (text) => advances(text).reduce((a, b) => a + b, 0);

// Split words over 1..maxN curves and pick the arrangement with the biggest type.
function planLine(texts) {
  const m = texts.length;
  const ww = texts.map(wordWidth);
  const tot = ww.reduce((a, b) => a + b, 0) + SPACE * (m - 1);
  const fsMax = (portrait ? 0.19 : 0.16) * MN;
  // lyrics_text_scale: above 1 the cap rises (the fit limits below still hold); below 1 the
  // fitted size shrinks by the factor.
  const maxN = Math.min(m, portrait ? 4 : 3);
  let best = null;
  for (let n = 1; n <= maxN; n++) {
    let rows = Array.from({ length: n }, () => []);
    let acc = 0;
    for (let i = 0; i < m; i++) {
      const r = Math.min(n - 1, Math.floor((acc + ww[i] / 2) / (tot / n)));
      rows[r].push(i);
      acc += ww[i] + SPACE;
    }
    rows = rows.filter((r) => r.length);
    const cnt = rows.length;
    let maxW = 0;
    for (const r of rows) maxW = Math.max(maxW, r.reduce((a, i) => a + ww[i], 0) + SPACE * (r.length - 1));
    const fsW = (100 * baseL * 0.94) / maxW;
    const fsH = (0.86 * (H - reserve) - 2 * A) / ((cnt - 1) * 1.5 + 1.25);
    const fs = ts < 1 ? Math.min(fsW, fsH, fsMax) * ts : Math.min(fsW, fsH, fsMax * ts);
    const score = fs * (1 - 0.12 * (cnt - 1));
    if (!best || score > best.score + 1e-6) best = { rows, fs, score };
  }
  return best;
}

// ---------- layouts (DOM + geometry for one line) ----------
const layouts = new Map(); // key -> layout
let ts = 1;   // lyrics_text_scale, read when the settings change
ag.on("settings", () => {
  const v = textScale(ag.settings, "ribbon");
  if (v === ts) return;
  ts = v;
  for (const l of layouts.values()) l.el.remove();   // every line is laid out again at the new size
  layouts.clear();
});
// lyrics_font: loaded first, then switched, measured and laid out again at once (no jump).
// lyrics_align: "left" starts each row at the start of its curve; "view" and "center" centre it.
let fontWanted = "view", alignLeft = false;
function relayout() {
  wAdvCache.clear();
  for (const l of layouts.values()) l.el.remove();
  layouts.clear();
}
ag.on("settings", () => {
  const left = lyricsAlign(ag.settings) === "left";
  if (left !== alignLeft) { alignLeft = left; relayout(); }
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    fontStyle = f;
    applyLyricsFontVars(f, document.documentElement.style);
    mctx.font = lyricsCanvasFont(f, 800, 100, FONT);
    relayout();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", relayout);

// rowsSpec: [{ words: [string], fs, cy, cls }]
function buildLayout(key, rowsSpec, sign, isStatic) {
  const el = document.createElement("div");
  el.className = isStatic ? "line static" : "line";
  const L = { key, el, rows: [], words: [], off: NaN, op: "", sign, isStatic };
  for (const spec of rowsSpec) {
    const curve = buildCurve(spec.cy, sign);
    const k = spec.fs / 100;
    const widths = spec.words.map((w) => wordWidth(w) * k);
    const sp = SPACE * k;
    const total = widths.reduce((a, b) => a + b, 0) + sp * (widths.length - 1);
    let cursor = alignLeft ? 0 : (curve.L - total) / 2;
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    rowEl.style.fontSize = spec.fs.toFixed(2) + "px";
    const row = { curve, fs: spec.fs, sA: cursor, sB: cursor + total, sp, words: [], idx: L.rows.length, trailPaths: [[], []] };
    spec.words.forEach((text, wi) => {
      const wEl = document.createElement("div");
      wEl.className = "word";
      const word = { text, row, el: wEl, letters: [], sA: cursor, sB: cursor + widths[wi], key: -1, tf: "", ux: 0, uy: 0, t: null };
      const advs = advances(text);
      Array.from(text).forEach((ch, ci) => {
        const a = advs[ci] * k;
        const own = mctx.measureText(ch).width * k; // the span's own width: centre on it
        const lEl = document.createElement("span");
        lEl.className = isStatic ? "l " + spec.cls : "l";
        lEl.textContent = ch;
        wEl.appendChild(lEl);
        word.letters.push({ el: lEl, s: cursor + own / 2, base: "", st: 0 });
        cursor += a;
      });
      cursor += sp;
      const c = pointAt(curve, (word.sA + word.sB) / 2);
      word.ux = Math.sin(c.a); word.uy = -Math.cos(c.a); // "up", off the curve
      for (const lt of word.letters) lt.base = letterTf(curve, lt.s, 0);
      rowEl.appendChild(wEl);
      row.words.push(word);
      L.words.push(word);
    });
    el.appendChild(rowEl);
    L.rows.push(row);
  }
  linesEl.appendChild(el);
  layouts.set(key, L);
  placeLetters(L, 0);
  return L;
}

function letterTf(curve, s, off) {
  const p = pointAt(curve, s + off);
  return `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px) rotate(${p.a.toFixed(4)}rad) translate(-50%,-50%)`;
}

function placeLetters(L, off) {
  if (L.off === off) return;
  L.off = off;
  for (const row of L.rows) {
    for (const w of row.words) {
      for (const lt of w.letters) lt.el.style.transform = off === 0 ? lt.base : letterTf(row.curve, lt.s, off);
    }
  }
}

// Distance between curves. Portrait spreads rows so a 3-row line fills the middle ~60% of the height.
function rowGap(n, fs) {
  if (n < 2) return fs * 1.5;
  if (!portrait) return fs * 1.5;
  const target = Math.min(0.78, 0.2 + 0.13 * n) * (H - reserve);
  const g = (target - 2 * A - 1.25 * fs) / (n - 1);
  return Math.max(1.5 * fs, Math.min(3.2 * fs, g));
}

// The layout of one line, kept by the words it was laid out for: a plain lyric upgraded to a
// synced one for the same song has new word timing, so it must not reuse the old layout.
function lineLayout(song, idx, line) {
  const key = `${song}|${idx}|${W}x${H}|${reserve}`;
  let L = layouts.get(key);
  if (L) return L;
  const timings = wordTimings(line);
  const plan = planLine(timings.map((w) => w.text));
  const n = plan.rows.length;
  const gap = rowGap(n, plan.fs);
  const mid = reserve + (portrait ? 0.48 : 0.5) * (H - reserve);   // below the song card
  const rowsSpec = plan.rows.map((ids, r) => ({
    words: ids.map((i) => timings[i].text),
    fs: plan.fs,
    cy: mid + (r - (n - 1) / 2) * gap,
  }));
  L = buildLayout(key, rowsSpec, idx % 2 ? -1 : 1, false);
  L.timings = timings;
  // timings in layout word order (rows are consecutive runs of words)
  let order = 0;
  for (const ids of plan.rows) for (const i of ids) L.words[order++].t = timings[i];
  return L;
}

function staticLayout(track) {
  const key = `static|${track.id}|${W}x${H}`;
  let L = layouts.get(key);
  if (L) return L;
  const fit = (text, fs) => Math.min(fs, (100 * baseL * 0.9 * 1) / Math.max(1, textWidth(text)) );
  const textWidth = (text) => {
    const ws = String(text).split(/\s+/).filter(Boolean);
    return ws.reduce((a, w) => a + wordWidth(w), 0) + SPACE * Math.max(0, ws.length - 1);
  };
  const title = String(track.title || "").trim();
  const artist = String(track.artist || "").trim();
  const specs = [];
  const tfs = fit(title, 0.06 * MN);
  const afs = fit(artist, tfs * 0.62);
  const gap = tfs * 1.5;
  const split = (t) => t.split(/\s+/).filter(Boolean);
  if (title) specs.push({ words: split(title), fs: tfs, cy: H / 2 - (artist ? gap / 2 : 0), cls: "d" });
  if (artist) specs.push({ words: split(artist), fs: afs, cy: H / 2 + (title ? gap / 2 : 0), cls: "c" });
  if (!specs.length) return null;
  L = buildLayout(key, specs, 1, true);
  L.el.style.opacity = "0.85";
  return L;
}

// ---------- words: sung / current / upcoming ----------
function updateWords(L, pos, red) {
  for (const w of L.words) {
    const T = w.t;
    let st, litN = 0;
    const n = w.letters.length;
    if (pos >= T.end_ms) { st = 2; litN = n; }
    else if (pos >= T.start_ms) {
      st = 1;
      const prog = clamp01((pos - T.start_ms) / Math.max(1, T.end_ms - T.start_ms));
      litN = Math.min(n, Math.floor(prog * n) + 1);
    } else st = 0;
    const key = st * 1000 + litN;
    if (key !== w.key) {
      w.key = key;
      for (let j = 0; j < n; j++) {
        const cls = st === 2 ? "l d" : st === 1 && j < litN ? "l c" : "l";
        const lt = w.letters[j];
        if (lt.cls !== cls) { lt.el.className = cls; lt.cls = cls; }
      }
    }
    let lf = 0;
    if (!red && O.ribbon_lift) {
      lf = spring(pos - T.start_ms) * (1 - spring(pos - T.end_ms));
      lf = lf < 0 ? 0 : lf > 1.4 ? 1.4 : lf;
    }
    const px = lf * LIFT * w.row.fs;
    const tf = lf > 0.001 ? `translate3d(${(w.ux * px).toFixed(2)}px,${(w.uy * px).toFixed(2)}px,0)` : "";
    if (tf !== w.tf) { w.el.style.transform = tf; w.tf = tf; }
  }
}

// ---------- trail (canvas) ----------
let pal = [[255, 255, 255], [255, 255, 255], [255, 255, 255]];
let accent = "255,255,255";
function hexRgb(h) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(h || "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
}
let colorKey = null, colorTrack, colorSettings;
function setColors(track) {
  if (track === colorTrack && ag.settings === colorSettings) return;
  colorTrack = track;
  colorSettings = ag.settings;
  const acc = accentFor(track, ag.settings);
  const key = JSON.stringify([acc.palette, acc.color]);
  if (key === colorKey) return;
  colorKey = key;
  const p = (acc.palette && acc.palette.length ? acc.palette : [acc.color]).map(hexRgb);
  const c0 = hexRgb(acc.color);
  pal = [p[1] || c0, p[0] || c0, p[2] || p[1] || c0]; // main color in the middle
  accent = c0.join(",");
  document.documentElement.style.setProperty("--accent", acc.color || "#ffffff");
}
function palAt(u) {
  const t = clamp01(u) * 2, i = Math.min(1, Math.floor(t)), f = t - i;
  const a = pal[i], b = pal[i + 1];
  return [lerp(a[0], b[0], f) | 0, lerp(a[1], b[1], f) | 0, lerp(a[2], b[2], f) | 0];
}

const Q = { x: 0, y: 0, a: 0 };
// Stroke curve c (shifted `drop` px along its normal) from arc s0 to s1 in chunks,
// alpha ramping a0 -> a1, colour from the palette by position on the whole curve.
function strokeRange(c, drop, s0, s1, width, a0, a1, mul, paths) {
  if (!(s1 > s0) || mul <= 0) return;
  ctx.lineWidth = width;
  const step = CHUNK * c.ds;
  const span = s1 - s0;
  let i = 0;
  for (let sa = s0; sa < s1; sa += step, i++) {
    const sb = Math.min(s1, sa + step);
    let path = paths?.[i];
    if (!path) {
      if (paths) { path = new Path2D(); paths[i] = path; }
      else ctx.beginPath();
      const dest = path || ctx;
      for (let j = 0; j <= 3; j++) {
        pointAt(c, sa + ((sb - sa) * j) / 3, Q);
        const x = Q.x - Math.sin(Q.a) * drop, y = Q.y + Math.cos(Q.a) * drop;
        if (j) dest.lineTo(x, y); else dest.moveTo(x, y);
      }
    }
    const f = (sa + sb) / 2;
    const al = lerp(a0, a1, (f - s0) / span) * mul;
    const col = palAt(f / c.L);
    ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${al.toFixed(3)})`;
    if (path) ctx.stroke(path); else ctx.stroke();
  }
}

function glow(x, y, r, a) {
  drawGlow(ctx, accent, x, y, r, a, glowScale);
}

// litTo(row index) -> arc position the bright part reaches (<= row.sA means none)
// u: line width unit.
function drawLineTrail(L, litTo, mul, u, headRow, headS) {
  if (u > 0) {
    for (const row of L.rows) {
      const c = row.curve, drop = TRAIL_DROP * row.fs, pad = 0.35 * row.fs;
      // The unlit paths are fixed for this layout, even as colour and opacity change.
      strokeRange(c, drop, 0, c.L, 2.4 * u, 0.1, 0.1, mul, row.trailPaths[0]);
      strokeRange(c, drop, row.sA - pad, row.sB + pad, 2.6 * u, 0.2, 0.2, mul, row.trailPaths[1]);
      const end = litTo(row);
      if (end > row.sA - pad) {
        strokeRange(c, drop, row.sA - pad, end, 11 * u, 0.05, 0.22, mul);
        strokeRange(c, drop, row.sA - pad, end, 3.4 * u, 0.3, 1, mul);
      }
    }
  }
  const head = HEAD[O.ribbon_head];   // Light at the tip option
  if (headRow && head) {
    const c = headRow.curve;
    pointAt(c, headS, Q);
    const drop = TRAIL_DROP * headRow.fs;
    const x = Q.x - Math.sin(Q.a) * drop, y = Q.y + Math.cos(Q.a) * drop;
    glow(x, y, head[0] * headRow.fs, head[1] * mul);
    glow(x, y - 0.4 * headRow.fs, head[2] * headRow.fs, head[3] * mul);
  }
}

// The song card's own ribbon under its text: faint end to end, lit up to the song's progress
// (Song progress option) with a small glow there.
function strokePts(pts, from, to, width, al, n) {
  ctx.lineWidth = width;
  for (let i = from; i < to; i += 4) {
    const e = Math.min(to, i + 4);
    ctx.beginPath();
    ctx.moveTo(pts[2 * i], pts[2 * i + 1]);
    for (let j = i + 1; j <= e; j++) ctx.lineTo(pts[2 * j], pts[2 * j + 1]);
    const col = palAt((i + e) / 2 / n);
    ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${al.toFixed(3)})`;
    ctx.stroke();
  }
}
function drawCardRibbon(rect, alpha, prog, phase, u) {
  const vm = MN / 100;
  const len = Math.max(rect.right - rect.left, 24 * vm);
  const x0 = O.ribbon_card_place === "center" ? (rect.left + rect.right - len) / 2 : rect.left;
  const n = 40;
  const pts = cardWave(x0, x0 + len, rect.bottom + 1.5 * vm, 0.5 * vm, phase, n);
  strokePts(pts, 0, n, 2 * u, 0.2 * alpha, n);
  if (prog === null) return;
  const lit = Math.round(prog * n);
  if (lit > 0) {
    strokePts(pts, 0, lit, 7 * u, 0.12 * alpha, n);
    strokePts(pts, 0, lit, 2.8 * u, 0.95 * alpha, n);
  }
  const f = prog * n, k = Math.min(n - 1, Math.floor(f)), t = f - k;
  const x = pts[2 * k] + (pts[2 * k + 2] - pts[2 * k]) * t, y = pts[2 * k + 1] + (pts[2 * k + 3] - pts[2 * k + 1]) * t;
  glow(x, y, 1.3 * vm, 0.75 * alpha);
}

// A single faint ribbon that slowly undulates (gaps, intro, between lines).
function drawIdle(mul, phase, u) {
  if (mul <= 0.003) return;
  const x0 = 0.06 * W, x1 = 0.94 * W, N = 96, cy = H / 2;
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(x0 + t * (x1 - x0), cy - A * (0.85 + 0.15 * Math.sin(phase * 0.7)) * Math.sin(2 * Math.PI * t + phase));
  }
  for (const [w, al] of [[10 * u, 0.06], [2.6 * u, 0.3]]) {
    ctx.lineWidth = w;
    for (let i = 0; i < N; i += 8) {
      const e = Math.min(N, i + 8);
      ctx.beginPath();
      ctx.moveTo(pts[2 * i], pts[2 * i + 1]);
      for (let j = i + 1; j <= e; j++) ctx.lineTo(pts[2 * j], pts[2 * j + 1]);
      const col = palAt((i + e) / 2 / N);
      ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${(al * mul).toFixed(3)})`;
      ctx.stroke();
    }
  }
}

// ---------- frame ----------
let curTrackId = null;
let trackT0 = 0;
let rootOp = "";
let stage = "";

// What there is to read, and what to say when there is nothing: worked out when the song, its
// lyrics or the connection change, not once a frame.
let seenTrack = null, seenLyrics = null, seenConnected = null;
let linesNow = null;
let linesId = "";   // which words these are, for the layout cache (shared/lyricstatus.js lyricsId)
let statusNow = { kind: "", text: "" };
function readSource() {
  if (seenTrack === ag.track && seenLyrics === ag.lyrics && seenConnected === ag.connected) return;
  seenTrack = ag.track;
  seenLyrics = ag.lyrics;
  seenConnected = ag.connected;
  // Timed lines, or plain lyrics on an even share of the song: untimed lyrics are read as text.
  linesNow = timedLines(ag.track, ag.lyrics, ag.syncedLines);
  linesId = lyricsId(ag.track, ag.lyrics);
  statusNow = statusOf({ connected: ag.connected, track: ag.track, lyrics: ag.lyrics, syncedLines: ag.syncedLines });
}

function slideOffset(e, x, D) {
  // e: ms since the line started (enter), x: ms since it ended (exit)
  let off = 0;
  if (e < slideMs) off += (1 - spring(e, slide.stiffness, slide.damping)) * D;
  if (x > 0) off -= (x < slideMs ? spring(x, slide.stiffness, slide.damping) : 1) * D;
  return off;
}

const gate = frameGate();
let driftAt = -1e9;   // when the backdrop's colour fields last took a pose (clock.js)
function frame(now) {
  // Paused, only slow ambient motion is left (the lyric position stands still): 30 fps is enough.
  gate.setFps(quietCap(!!(ag.playback && ag.playback.playing)));
  if (!gate(now)) return;
  // The backdrop's colour fields drift on this view's own clock, at 30 Hz, in a frame the view
  // draws anyway. A loop of their own wrote on a grid of its own: two 30 Hz grids fill every
  // frame of a 60 Hz screen (see clock.js).
  if (driftDue(now, driftAt)) { driftAt = now; backLayer.step(now); }
  if (window.innerWidth !== W || window.innerHeight !== H) resize();
  // Room for the song card whenever it is not off, so the lyrics never jump when it hides.
  const want0 = O.ribbon_card === "off" ? 0 : Math.round(MN * 0.16);
  if (want0 !== reserve) { reserve = want0; relayout(); }
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, W, H);

  const track = ag.track;
  readSource();
  // Nothing playing: no lyrics to draw, and the status line says why (AG33).
  status.set(statusAt(statusNow, { reading: !!linesNow }));
  if (!track) {
    if (rootOp !== "0") { rootEl.style.opacity = "0"; rootOp = "0"; }
    curTrackId = null;
    for (const [k, l] of layouts) { l.el.remove(); layouts.delete(k); }
    cardAlpha = 0; cardLast = 0;   // the next song's card fades in from nothing
    return;
  }
  if (track.id !== curTrackId) { curTrackId = track.id; trackT0 = now; wAdvCache.clear(); }
  setColors(track);
  const fade = STILL ? 1 : clamp01((now - trackT0) / TRACK_FADE_MS);
  const ro = fade.toFixed(3);
  if (ro !== rootOp) { rootEl.style.opacity = ro; rootOp = ro; }

  const red = reduced();
  const u = MN / 1440;
  const tu = u;   // the trail's line width unit (the retired Trail option: always normal)
  const needed = new Set();
  const reading = !!linesNow;
  ctx.globalCompositeOperation = "lighter";
  const idlePhase = STILL || red ? 0.9 : now / 2400;

  if (reading) {
    stage = "synced";
    const lines = linesNow;
    const pos = ag.livePositionMs();
    const t = timingAt(lines, pos);
    let maxVis = 0;
    const drawn = [];
    for (const k of [t.lineIndex - 1, t.lineIndex]) {
      if (k < 0) continue;
      const line = lines[k];
      if (!line.text.trim()) continue;
      // back-to-back lines: the old line starts leaving EARLY_MS before the next one starts
      const nxt = lines[k + 1];
      const early = !red && nxt && nxt.text.trim() && nxt.start_ms - line.end_ms < 100 ? EARLY_MS : 0;
      const e = pos - line.start_ms, x = pos - (line.end_ms - early);
      if (e < 0 || x >= (red ? FADE_MS : OUT_MS)) continue;
      const L = lineLayout(linesId, k, line);
      needed.add(L.key);
      let op = clamp01(e / (red ? FADE_MS : IN_FADE_MS));
      if (x > 0) op *= 1 - clamp01(x / (red ? FADE_MS : OUT_FADE_MS));
      maxVis = Math.max(maxVis, op);
      const off = red ? 0 : slideOffset(e, x, 0.6 * L.rows[0].curve.L);
      placeLetters(L, Math.round(off * 10) / 10);
      updateWords(L, pos, red);
      const o = op.toFixed(3);
      if (o !== L.op) { L.el.style.opacity = o; L.op = o; }
      // bright part of the trail and its head
      let headRow = null, headS = 0;
      let litTo = () => -1;
      if (pos >= line.end_ms) litTo = (row) => row.sB + 0.35 * row.fs;
      else {
        const w = L.words.find((q) => pos < q.t.end_ms);
        if (w) {
          const row = w.row, first = row.words[0] === w, last = row.words[row.words.length - 1] === w;
          const a = first ? row.sA : w.sA - row.sp / 2, b = last ? row.sB : w.sB + row.sp / 2;
          const prog = clamp01((pos - w.t.start_ms) / Math.max(1, w.t.end_ms - w.t.start_ms));
          headRow = row; headS = lerp(a, b, prog);
          litTo = (r) => (r.idx < row.idx ? r.sB + 0.35 * r.fs : r === row ? headS : -1);
        }
      }
      drawn.push([L, litTo, op, headRow, headS]);
    }
    // prebuild the next text line so it does not hitch on entry
    const nx = lines[t.lineIndex + 1];
    if (nx && nx.text.trim()) {
      const NL = lineLayout(linesId, t.lineIndex + 1, nx);
      needed.add(NL.key);
    }
    for (const [L, litTo, op, hr, hs] of drawn) drawLineTrail(L, litTo, op, tu, hr, hs);
    for (const L of layouts.values()) {
      if (needed.has(L.key) && !drawn.some((d) => d[0] === L) && L.op !== "0.000") { L.el.style.opacity = "0"; L.op = "0.000"; }
    }
    drawIdle(1 - maxVis, idlePhase, tu);   // the retired "Ribbon between lines": always on
  } else {
    stage = "static";
    const L = staticLayout(track);
    if (L) {
      needed.add(L.key);
      placeLetters(L, 0);
      const row0 = L.rows[0];
      const pulse = STILL ? 0.35 : (now / 7000) % 1;
      drawLineTrail(L, () => -1, 0.8, tu, null, 0);
      if (HEAD[O.ribbon_head]) {
        const c = row0.curve;
        pointAt(c, pulse * c.L, Q);
        const drop = TRAIL_DROP * row0.fs;
        glow(Q.x - Math.sin(Q.a) * drop, Q.y + Math.cos(Q.a) * drop, 0.9 * row0.fs, 0.35);
      }
    }
  }
  for (const [k, l] of layouts) {
    if (!needed.has(k)) { l.el.remove(); layouts.delete(k); }
  }

  // The song card at the top (Song card options), timed from when this song appeared.
  // "At start" counts from when timed lyrics first show for this song (they may come late).
  if (reading) cardSince = cardClock.at(track.id, ag.positionMs(), now);  // a new song, or this one again
  const want = cardShown(O.ribbon_card, STILL ? 0 : now - cardSince, reading, true) ? 1 : 0;
  cardAlpha = STILL || red ? want : stepFade(cardAlpha, want, cardLast ? now - cardLast : 0);
  cardLast = now;
  const rect = songCard.update(track, { alpha: cardAlpha, place: O.ribbon_card_place, font: fontStyle });
  if (rect && cardAlpha > 0.003) {
    ctx.globalCompositeOperation = "lighter";
    const prog = O.ribbon_card_progress ? songProgress(ag.positionMs(), track.duration_ms) : null;
    drawCardRibbon(rect, cardAlpha, prog, STILL || red ? 0.6 : now / 2600, u);
  }
}
const cardClock = createCardClock();
let cardSince = 0, cardAlpha = 0, cardLast = 0;
startVisibleLoop(frame);

window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});
opts.on(applyOptions);
applyOptions(opts.values);
resize();

// ---- background behind the view (settings.ribbon_background: black, art, color or cover) ----
// Like mountBackdrop (shared/backdrop.js), but its colour fields drift from this view's own frame
// loop (frame(), above) rather than a second one: one clock, one frame per update.
const bdStill = params.has("still") && params.get("still") !== "0";
const bdUrlMode = backgroundsFor("ribbon").includes(params.get("bg")) ? params.get("bg") : null;
const backLayer = createBackdrop({ still: bdStill, stepped: true });
const syncBackdrop = () => backLayer.update({
  mode: bdUrlMode || backgroundMode(ag.settings, "ribbon"), track: ag.track,
  reduced: reduced(), settings: ag.settings, playing: !(ag.playback && ag.playback.playing === false),
});
ag.on("settings", syncBackdrop);
ag.on("track", syncBackdrop);
ag.on("playback", syncBackdrop);
if (mq && mq.addEventListener) mq.addEventListener("change", syncBackdrop);
syncBackdrop();
