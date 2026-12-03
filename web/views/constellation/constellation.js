// Constellation view: each word of the current line becomes a 4-point star.
import { AfterglowClient } from "../../shared/client.js";
import { currentLine, currentWord } from "../../shared/timing.js";

const FADE_MS = 400;
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const ag = new AfterglowClient();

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

// ---------- background stars (normalized, seeded: stable) ----------
const bgStars = (() => {
  const r = rng(90210), out = [];
  for (let i = 0; i < 170; i++) {
    out.push({ x: r(), y: r(), s: 0.4 + r() * r() * 1.8, ph: r() * 6.283, sp: 0.3 + r() * 0.9, a: 0.15 + r() * 0.4 });
  }
  return out;
})();
function drawBackground(t) {
  ctx.fillStyle = "#cfd8ff";
  for (const s of bgStars) {
    const tw = 0.6 + 0.4 * Math.sin(t * 0.001 * s.sp + s.ph);
    ctx.globalAlpha = s.a * tw;
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, s.s * VMIN / 1000 * 1.4 + 0.3, 0, 6.2832);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------- layout: seeded random walk ----------
const baseR = () => VMIN * 0.04;
const baseFont = () => VMIN * 0.052;

function layoutLine(seedStr, words) {
  const r = rng(hash(seedStr));
  const R = baseR(), fs = baseFont();
  ctx.font = `700 ${fs * 1.1}px ${FONT}`;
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
    let pos = null;
    if (i === 0) {
      pos = {
        x: b.x0 + (b.x1 - b.x0) * (0.2 + r() * 0.6),
        y: b.y0 + (b.y1 - b.y0) * (0.2 + r() * 0.6),
      };
    } else {
      const dist0 = VMIN * (0.3 + r() * 0.3);
      const wide = W > H;
      for (let k = 0; k < 60 && !pos; k++) {
        const a = ang + (r() - 0.5) * (1.8 + k * 0.15);
        const d = dist0 * (1 + k * 0.02);
        const x = px + Math.cos(a) * d * (wide ? 1.7 : 0.7);
        const y = py + Math.sin(a) * d * (wide ? 0.7 : 1.7);
        if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
        if (overlaps(x, y, it)) continue;
        pos = { x, y }; ang = a;
      }
      let best = null, bestD = Infinity;
      for (let k = 0; k < 120 && !pos; k++) { // fallback: free spot nearest the previous word
        const x = b.x0 + (b.x1 - b.x0) * r(), y = b.y0 + (b.y1 - b.y0) * r();
        if (overlaps(x, y, it)) continue;
        const d = Math.hypot(x - px, y - py);
        if (d < bestD) { best = { x, y }; bestD = d; }
      }
      if (!pos && best) { pos = best; ang = Math.atan2(pos.y - py, pos.x - px); }
      if (!pos) pos = { x: b.x0 + (b.x1 - b.x0) * r(), y: b.y0 + (b.y1 - b.y0) * r() };
    }
    it.x = pos.x; it.y = pos.y; px = pos.x; py = pos.y;
    placed.push(it);
  }
  // Fit: stretch (never shrink) the walk so its box, labels included, is centred
  // and fills the middle ~80% of the viewport. Stretching only grows distances,
  // so no overlaps appear.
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
  return items;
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

function drawStar(x, y, size, alpha, accent, isCurrent, t, idx) {
  const R = baseR() * (0.5 + size * 0.9) * (isCurrent ? 1.25 : 1);
  const r = R * (1 + 0.06 * Math.sin(t * 0.003 + idx));
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
  g.addColorStop(0, rgba(accent, isCurrent ? 0.55 : 0.28));
  g.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
  starPath(x, y, r, -Math.PI / 2);
  ctx.fillStyle = isCurrent ? "#ffffff" : "#e7ecff";
  ctx.fill();
  if (isCurrent) {
    ctx.beginPath(); ctx.arc(x, y, r * 0.2, 0, 6.2832);
    ctx.fillStyle = accent; ctx.fill();
  }
  ctx.restore();
  return r;
}

// wordIndex: current word; trans 0..1: earlier words shrinking one step; enter 0..1: newest star arriving
function drawConstellation(items, wordIndex, trans, enter, accent, alphaMul, now) {
  const n = Math.min(wordIndex, items.length - 1);
  if (n < 0) return;
  const dist = (i) => (i === n ? 0 : (n - i) - 1 + trans);
  const sizeOf = (d) => Math.max(0.3, 1 - 0.28 * d);
  const alphaOf = (d) => Math.max(0.4, 1 - 0.25 * d);

  ctx.lineWidth = Math.max(1, VMIN * 0.0014);
  for (let i = 1; i <= n; i++) {
    const a = items[i - 1], b = items[i];
    const al = Math.min(alphaOf(dist(i - 1)), alphaOf(dist(i))) * 0.55 * alphaMul;
    let bx = b.x, by = b.y;
    if (i === n) {
      const e = easeOut(enter);
      bx = a.x + (b.x - a.x) * e; by = a.y + (b.y - a.y) * e;
    }
    ctx.strokeStyle = rgba("#aab8ff", al);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(bx, by); ctx.stroke();
  }
  for (let i = 0; i <= n; i++) {
    const it = items[i], d = dist(i), isCur = i === n;
    let size = sizeOf(d), al = alphaOf(d);
    if (isCur) { const e = easeOut(enter); size *= 0.4 + 0.6 * e; al *= e; }
    al *= alphaMul;
    if (al <= 0.003) continue;
    const r = drawStar(it.x, it.y, size, al, accent, isCur, now, i);
    const fs = baseFont() * (isCur ? 1.25 : 0.5 + 0.5 * size);
    ctx.save();
    ctx.globalAlpha = al * (isCur ? 1 : 0.9);
    ctx.font = `${isCur ? 700 : 500} ${fs}px ${FONT}`;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    ctx.fillStyle = isCur ? "#ffffff" : "#d5dcff";
    if (isCur) { ctx.shadowColor = rgba(accent, 0.8); ctx.shadowBlur = fs * 0.5; }
    ctx.fillText(it.text, it.x, it.y + r * 1.25 + VMIN * 0.006);
    ctx.restore();
  }
}

function drawMessage(main, sub) {
  ctx.save();
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = "#e7ecff";
  ctx.globalAlpha = 0.85;
  ctx.font = `600 ${VMIN * 0.05}px ${FONT}`;
  ctx.fillText(main, W / 2, H / 2, W * 0.9);
  if (sub) {
    ctx.globalAlpha = 0.5;
    ctx.font = `400 ${VMIN * 0.028}px ${FONT}`;
    ctx.fillText(sub, W / 2, H / 2 + VMIN * 0.06, W * 0.9);
  }
  ctx.restore();
}

// ---------- state ----------
let cur = null;      // {lineKey, size, items, accent, lastN}
let fading = [];     // {items, wordIndex, accent, t0}

function retire(now) {
  if (cur && cur.lastN >= 0) fading.push({ items: cur.items, wordIndex: cur.lastN, accent: cur.accent, t0: now });
  cur = null;
}

function frame(now) {
  requestAnimationFrame(frame);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  drawBackground(now);

  const track = ag.track, lyr = ag.lyrics;
  const accent = (track && track.color) || "#ffd9a0";
  let message = null, want = null, wordIdx = -1, tr = 1, enter = 1;

  if (!track) message = ["Nothing playing", null];
  else if (!lyr || lyr.track_id !== track.id || lyr.status === "loading") message = [track.title, "Loading lyrics"];
  else if (lyr.status === "instrumental") message = [track.title, "Instrumental"];
  else if (lyr.status === "not_found") message = [track.title, "No lyrics found"];
  else if (lyr.status === "plain") message = [track.title, "Lyrics aren't synced for this song"];
  else if (lyr.status === "synced") {
    const pos = ag.livePositionMs();
    const cl = currentLine(ag.syncedLines, pos);
    if (cl.line && !cl.gap && pos < cl.line.end_ms + 2500) {
      const cw = currentWord(cl.line, pos);
      if (cw.index >= 0) {
        want = { lineKey: `${track.id}|${cl.line.start_ms}|${cl.line.text}`, words: cw.words };
        wordIdx = cw.index;
        const age = pos - cw.word.start_ms;
        enter = clamp01(age / 260);
        tr = clamp01(age / 220);
      }
    }
  }

  if (cur && (!want || cur.lineKey !== want.lineKey)) retire(now); // new line, gap, track change: fade out
  if (cur && cur.size !== `${W}x${H}`) cur = null;                 // resize: re-layout without fade
  if (want && !cur) {
    cur = { lineKey: want.lineKey, size: `${W}x${H}`, items: layoutLine(want.lineKey, want.words), accent, lastN: -1 };
  }
  if (cur) {
    cur.accent = accent; cur.lastN = wordIdx;
    drawConstellation(cur.items, wordIdx, tr, enter, accent, 1, now);
  }

  fading = fading.filter((f) => now - f.t0 < FADE_MS);
  for (const f of fading) {
    const a = 1 - (now - f.t0) / FADE_MS;
    drawConstellation(f.items, f.wordIndex, 1, 1, f.accent, a, now);
  }

  if (message && !cur) drawMessage(message[0], message[1]);
}
requestAnimationFrame(frame);
