// Constellation's layout, with no canvas of its own: a seeded walk places one star per word of the
// line, spreading them so no star or label lands on another and as few links cross as possible.
//
// The walk is a pure function of the line, the viewport and the fonts, so the same moment of a song
// always draws the same sky. It is built on a text measurer the view supplies (canvas, in the app).

import { timedIndex, timedStart } from "../../shared/lineprogress.js";

export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
export function linkCost(items, j, R, labelH) {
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

export function layoutCost(items, R, labelH) {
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

// An even sweep of the sky, for the word the seeded tries could not seat: the clearest free spot on
// a grid, or nothing when every one of them is taken. Its candidates are the same every run.
const SWEEP_X = 32, SWEEP_Y = 24;

function sweepSpot(b, free, cost, px, py) {
  let best = null, bestC = Infinity, bestD = Infinity;
  for (let gy = 0; gy < SWEEP_Y; gy++) {
    const y = b.y0 + ((b.y1 - b.y0) * gy) / (SWEEP_Y - 1);
    for (let gx = 0; gx < SWEEP_X; gx++) {
      const x = b.x0 + ((b.x1 - b.x0) * gx) / (SWEEP_X - 1);
      if (!free(x, y)) continue;
      const c = cost(x, y), d = Math.hypot(x - px, y - py);
      if (c < bestC || (c === bestC && d < bestD)) { best = { x, y }; bestC = c; bestD = d; }
    }
  }
  return best;
}

// One seeded walk. `measure` is the width of a word at the label size; R is a star's radius, fs the
// label size, padT the top edge the song card keeps free.
export function walkOnce(seedStr, words, { measure, R, fs, W, H, padT }) {
  const r = rng(hash(seedStr));
  const VMIN = Math.min(W, H);
  const items = words.map((w) => ({ text: w.text, hw: Math.max(measure(w.text) / 2, R * 1.3) }));
  const labelH = fs * 1.5;
  // room under a star for the current word's label (its star is 1.75 R, the label 1.25 fs)
  const below = R * 2.3 + VMIN * 0.01 + fs * 1.45;
  const padX = W * 0.1, padY = H * 0.1;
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
      // Still nothing: the sky is full. Sweep it for a free spot rather than draw over another word.
      if (!pos) {
        const spot = sweepSpot(b, (x, y) => !overlaps(x, y, it), costAt, px, py);
        if (spot) {
          pos = spot;
          posAng = Math.atan2(spot.y - py, spot.x - px);
        }
      }
      // Not one free spot left: this word, and every word after it, goes unplaced, so the line's
      // constellation is the stars the sky had room for and none of them overlaps another.
      if (!pos) break;
    }
    it.x = pos.x; it.y = pos.y; px = pos.x; py = pos.y;
    placed.push(it);
  }
  // Fit: stretch (never shrink) the walk so its box, labels included, is centred
  // and fills the middle ~80% of the viewport. Stretching only grows distances,
  // so no overlaps appear; per-axis scaling keeps link crossings as they were.
  const maxHw = Math.max(...placed.map((i) => i.hw));
  const fit = (key, lo, hi) => {
    const vals = placed.map((i) => i[key]);
    const mn = Math.min(...vals), mx = Math.max(...vals);
    const span = mx - mn, tgt = hi - lo;
    if (span < 1 || tgt <= span) {
      const off = (lo + hi) / 2 - (mn + mx) / 2;
      for (const i of placed) i[key] += off;
    } else {
      for (const i of placed) i[key] = lo + ((i[key] - mn) / span) * tgt;
    }
  };
  if (placed.length) {
    fit("x", W * 0.1 + maxHw, W * 0.9 - maxHw);
    fit("y", padT + R * 1.4, H * 0.9 - below);
  }
  return { items: placed, cost: layoutCost(placed, R, labelH) };
}

// Up to 16 seeded walks; the one that places the most words wins, then the one with no crossings,
// else the fewest. Deterministic per line and viewport.
export function layoutLine(seedStr, words, frame) {
  let best = null;
  for (let a = 0; a < 16; a++) {
    const res = walkOnce(a === 0 ? seedStr : `${seedStr}#${a}`, words, frame);
    const better = !best || res.items.length > best.items.length
      || (res.items.length === best.items.length && res.cost < best.cost);
    if (better) best = res;
    if (res.items.length === words.length && res.cost === 0) break;
  }
  return best.items;
}

// A line the sky holds in one go is one page, laid out exactly as it always was. A longer line is
// drawn in pages: a skyful of its words at a time, each page taking the sky over as the song reaches
// its words. `start` is the index of the page's first word in the line, so a star always knows the
// word it stands for — and every word of a crowded line has a star while it is being sung.
export function layoutPages(seedStr, words, frame) {
  const first = layoutLine(seedStr, words, frame);
  const pages = [{ start: 0, items: first }];
  // What one skyful holds: the words the whole line's walk had room for.
  const capacity = Math.max(1, first.length);
  for (;;) {
    const page = pages[pages.length - 1];
    const start = page.start + page.items.length;
    if (start >= words.length) return pages;
    // A page draws its own constellation, so it gets a seed of its own: the same page every run.
    const items = layoutLine(`${seedStr}#page${pages.length}`, words.slice(start, start + capacity), frame);
    if (!items.length) return pages;   // a page always seats its first word; never spin
    pages.push({ start, items });
  }
}

// The page of stars a word of the line is in, and where in that page it sits. A line the sky holds
// in one go has a single page, which is every line that fits.
export function pageAt(pages, words, pos, end) {
  const index = timedIndex(words, pos, end);
  let at = 0;
  for (let p = pages.length - 1; p >= 0; p--) {
    if (index >= pages[p].start) { at = p; break; }
  }
  const page = pages[at];
  // A word past the last star the sky had room for rests on that star (walk.js pages them, so this
  // only happens for a line the view could not lay out at all).
  return { page, at,
    elapsed: pos - timedStart(words, page.start, end),
    age: pos - timedStart(words, index, end),
    index: Math.max(0, Math.min(index - page.start, page.items.length - 1)) };
}
