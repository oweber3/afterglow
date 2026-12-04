import { autoHideCursor } from "../../shared/cursor.js";
// Constellation view: each word of the current line becomes a 4-point star.
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { currentLine, currentWord, hasLyricText } from "../../shared/timing.js";
import { spring, bloom } from "./spring.js";
import { frameGate, quietCap } from "../../shared/framecap.js";
import { textScale, accentFor, lyricsFont } from "../../shared/prefs.js";
import { loadLyricsFont, lyricsCanvasFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";

autoHideCursor();

const FADE_MS = 400;        // an old line fading out (lyric time)
const LINE_DRAW_MS = 200;   // a link drawing itself from the previous node
const TAIL_MS = 2100;       // how long a line lingers after its last word, before fading
const params = new URLSearchParams(location.search);
const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
const reducedMotion = () =>
  !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches) || params.get("motion") === "reduced";
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const ag = createClient();
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("constellation"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Constellation", groups: QUICK_SETTINGS, bar: mountControlBar(ag) });

let W = 1, H = 1, VMIN = 1, dpr = 1;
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
const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';
let fontStyle = "view";   // lyrics_font in use
const font = (weight, px) => lyricsCanvasFont(fontStyle, weight, px, FONT);

// ---------- background stars (normalized, seeded: stable) ----------
const bgStars = (() => {
  const r = rng(90210), out = [];
  for (let i = 0; i < 170; i++) {
    out.push({ x: r(), y: r(), s: 0.4 + r() * r() * 1.8, ph: r() * 6.283, sp: 0.3 + r() * 0.9, a: 0.15 + r() * 0.4 });
  }
  return out;
})();
// idleT: wall-clock ms (a fixed phase under ?still=1). No twinkle in reduced motion.
function drawBackground(idleT, reduced) {
  ctx.fillStyle = "#cfd8ff";
  for (const s of bgStars) {
    const tw = reduced ? 0.8 : 0.6 + 0.4 * Math.sin(idleT * 0.001 * s.sp + s.ph);
    ctx.globalAlpha = s.a * tw;
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, s.s * VMIN / 1000 * 1.4 + 0.3, 0, 6.2832);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------- layout: seeded random walk, crossing-averse ----------
const baseR = () => VMIN * 0.04;
let ts = 1;   // lyrics_text_scale, read when the settings change
const baseFont = () => VMIN * 0.052 * ts;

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
  const padX = W * 0.1, padY = H * 0.1;
  const placed = [];
  let ang = r() * Math.PI * 2, px = 0, py = 0;
  const bounds = (it) => ({
    x0: padX + it.hw, x1: Math.max(padX + it.hw, W - padX - it.hw),
    y0: padY + R * 1.4, y1: Math.max(padY + R * 1.4, H - padY - R * 1.4 - labelH),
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
  fit("y", H * 0.1 + R * 1.4, H * 0.9 - R * 1.4 - labelH);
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
function starPath(x, y, R, rot) {
  const pinch = R * 0.16;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a0 = rot + i * Math.PI / 2, a1 = a0 + Math.PI / 4, a2 = a0 + Math.PI / 2;
    if (i === 0) ctx.moveTo(x + Math.cos(a0) * R, y + Math.sin(a0) * R);
    ctx.quadraticCurveTo(x + Math.cos(a1) * pinch, y + Math.sin(a1) * pinch,
      x + Math.cos(a2) * R, y + Math.sin(a2) * R);
  }
  ctx.closePath();
}

// cur 0..1: how "current" the star is; scale: bloom multiplier; flash 0..1: glow flash in the track colour
function drawStar(x, y, size, alpha, accent, cur, scale, flash, idleT, idx) {
  const R = baseR() * (0.5 + size * 0.9) * (1 + 0.25 * cur) * scale;
  const r = R * (1 + 0.06 * Math.sin(idleT * 0.003 + idx));
  if (r <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
  g.addColorStop(0, rgba(accent, 0.28 + 0.27 * cur));
  g.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
  if (flash > 0.004) {
    const fr = baseR() * 4.2;
    const fg = ctx.createRadialGradient(x, y, 0, x, y, fr);
    fg.addColorStop(0, rgba(accent, 0.85 * flash));
    fg.addColorStop(0.4, rgba(accent, 0.3 * flash));
    fg.addColorStop(1, rgba(accent, 0));
    ctx.fillStyle = fg;
    ctx.fillRect(x - fr, y - fr, fr * 2, fr * 2);
  }
  starPath(x, y, r, -Math.PI / 2);
  ctx.fillStyle = cur > 0.5 ? "#ffffff" : "#e7ecff";
  ctx.fill();
  if (cur > 0.5) {
    ctx.beginPath(); ctx.arc(x, y, r * 0.2, 0, 6.2832);
    ctx.fillStyle = accent; ctx.fill();
  }
  ctx.restore();
}

// A pure function of lyric time: age = pos - start_ms of word `wordIndex`.
// Earlier words step down on a spring; the newest node blooms, its link draws
// itself; its label fades in with the star (about 60 ms).
function drawConstellation(items, wordIndex, age, accent, alphaMul, idleT, reduced) {
  const n = Math.min(wordIndex, items.length - 1);
  if (n < 0) return;
  const fadeT = clamp01(age / 120);
  const trans = reduced ? 1 : spring(age);
  const dist = (i) => (i === n ? 0 : (n - i) - 1 + trans);
  const sizeOf = (d) => Math.max(0.3, 1 - 0.28 * d);
  const alphaOf = (d) => Math.max(0.4, 1 - 0.25 * d);
  const drawP = reduced ? 1 : easeOut(clamp01(age / LINE_DRAW_MS));
  const labelT = reduced ? fadeT : clamp01(age / 60); // the label arrives with the star, not after the link has drawn

  ctx.lineWidth = Math.max(1, VMIN * 0.0014);
  for (let i = 1; i <= n; i++) {
    const a = items[i - 1], b = items[i];
    let al = Math.min(alphaOf(dist(i - 1)), alphaOf(dist(i))) * 0.55 * alphaMul;
    let bx = b.x, by = b.y;
    if (i === n) {
      bx = a.x + (b.x - a.x) * drawP; by = a.y + (b.y - a.y) * drawP;
      if (reduced) al *= fadeT;
    }
    ctx.strokeStyle = rgba("#aab8ff", al);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(bx, by); ctx.stroke();
  }
  for (let i = 0; i <= n; i++) {
    const it = items[i], d = dist(i), isNew = i === n;
    const cur = isNew ? 1 : i === n - 1 && !reduced ? clamp01(1 - trans) : 0;
    const size = sizeOf(d);
    let al = alphaOf(d), scale = 1, flash = 0, labelA = 1;
    if (isNew) {
      labelA = labelT;
      if (reduced) al *= fadeT;
      else { scale = bloom(age); al *= clamp01(age / 60); flash = Math.pow(1 - clamp01(age / 450), 2); }
    }
    al *= alphaMul;
    if (al <= 0.003) continue;
    drawStar(it.x, it.y, size, al, accent, cur, scale, flash, idleT, i);
    if (labelA <= 0.003) continue;
    const mid = 0.5 + 0.5 * size;
    const fs = baseFont() * (cur * 1.25 + (1 - cur) * mid);
    const starR = baseR() * (0.5 + size * 0.9) * (1 + 0.25 * cur);
    ctx.save();
    ctx.globalAlpha = al * (cur > 0.5 ? 1 : 0.9) * labelA;
    ctx.font = font(cur > 0.5 ? 700 : 500, fs);
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    ctx.fillStyle = cur > 0.5 ? "#ffffff" : "#d5dcff";
    if (cur > 0.5) { ctx.shadowColor = rgba(accent, 0.8); ctx.shadowBlur = fs * 0.5; }
    ctx.fillText(it.text, it.x, it.y + starR * 1.25 + VMIN * 0.006);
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
  const v = textScale(ag.settings);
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

// Camera drift: a few percent of the screen over tens of seconds (wall clock, idle).
function camera(idleT, reduced) {
  if (reduced || STILL) return { dx: 0, dy: 0, z: 1 };
  const T = Math.PI * 2;
  return {
    dx: Math.sin(idleT * T / 47000) * W * 0.018,
    dy: Math.sin(idleT * T / 61000 + 1) * H * 0.014,
    z: 1 + 0.015 * Math.sin(idleT * T / 83000 + 2),
  };
}

const gate = frameGate();
function frame(now) {
  requestAnimationFrame(frame);
  // Paused, only slow ambient motion is left (the lyric position stands still): 30 fps is enough.
  gate.setFps(quietCap(!!(ag.playback && ag.playback.playing)));
  if (!gate(now)) return;
  const reduced = reducedMotion();
  const idleT = STILL ? 20000 : now;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const cam = camera(idleT, reduced);
  ctx.save();
  ctx.translate(W / 2 + cam.dx * 0.4, H / 2 + cam.dy * 0.4); // background drifts less: parallax
  ctx.scale(1 + (cam.z - 1) * 0.4, 1 + (cam.z - 1) * 0.4);
  ctx.translate(-W / 2, -H / 2);
  drawBackground(idleT, reduced);
  ctx.restore();

  const track = ag.track, lyr = ag.lyrics;
  const accent = accentFor(track, ag.settings).color || "#ffd9a0";
  let message = null;

  if (!track) message = ["Nothing playing", null];
  else if (!lyr || lyr.track_id !== track.id || lyr.status === "loading") message = [track.title, "Loading lyrics"];
  else if (lyr.status === "instrumental") message = [track.title, "Instrumental"];
  else if (lyr.status === "not_found") message = [track.title, "No lyrics found"];
  else if (lyr.status === "plain") message = [track.title, "Lyrics aren't synced for this song"];
  else if (lyr.status === "synced" && !hasLyricText(ag.syncedLines)) message = [track.title, "No lyrics found"];
  else if (lyr.status === "synced") {
    // Everything below is a pure function of the lyric position (seek-safe).
    const pos = ag.livePositionMs();
    const lines = ag.syncedLines;
    const ci = currentLine(lines, pos).index;
    ctx.save();
    ctx.translate(W / 2 + cam.dx, H / 2 + cam.dy);
    ctx.scale(cam.z, cam.z);
    ctx.translate(-W / 2, -H / 2);
    for (let li = Math.max(0, ci - 1); li <= ci && li >= 0; li++) { // previous line (fading out) first, then current
      const line = lines[li], next = lines[li + 1];
      const fadeStart = Math.min(line.end_ms + TAIL_MS, next ? next.start_ms : Infinity);
      const lineAlpha = 1 - clamp01((pos - fadeStart) / FADE_MS);
      if (lineAlpha <= 0.003) continue;
      const cw = currentWord(line, pos);
      if (cw.index < 0) continue;
      const lineKey = `${track.id}|${line.start_ms}|${line.text}`;
      const items = layoutFor(lineKey, cw.words);
      drawConstellation(items, cw.index, pos - cw.word.start_ms, accent, lineAlpha, idleT, reduced);
    }
    ctx.restore();
  }

  if (message) drawMessage(message[0], message[1]);
}
requestAnimationFrame(frame);

// ---- background behind the view (settings.constellation_background: black, art or color) ----
import { mountBackdrop } from "../../shared/backdrop.js";
mountBackdrop(ag, "constellation", { reduced: reducedMotion });
