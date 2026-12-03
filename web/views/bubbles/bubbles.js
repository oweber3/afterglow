import { autoHideCursor } from "../../shared/cursor.js";
import { AfterglowClient } from "../../shared/client.js";
import { currentLine, wordTimings } from "../../shared/timing.js";
import { findPlace, ready as placesReady } from "../../shared/places.js";
import { spring, clamp01 } from "./spring.js";

autoHideCursor();

const portrait = () => innerHeight > innerWidth;
const maxVisible = () => (portrait() ? 7 : 4);   // bubbles on screen, newest included
const DOTS_LEAD_MS = 3000;      // dots before the first line only if it is further away than this
const RANK_OPACITY = [1, 0.72, 0.46, 0.22];

const $ = (id) => document.getElementById(id);
const stack = $("stack");
const caption = $("caption");
const head = $("head");
const toast = $("toast");

const ag = new AfterglowClient();

// ---- motion settings -----------------------------------------------------------
const qs = new URLSearchParams(location.search);
const STILL = qs.has("still") && qs.get("still") !== "0";
if (STILL) document.documentElement.classList.add("still");
const mq = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => ag.settings.reduced_motion === true || mq.matches || qs.get("motion") === "reduced";
const ANIM_MS = 1000;   // after this many ms into a line, everything is settled
const FADE_MS = 120;    // reduced-motion fade
const POP_RATE = 1.15;  // spring time scale: the pop settles in about 350 ms
const REDUCED_CSS = () => document.documentElement.classList.toggle("reduced", reduced());

// ---- header -----------------------------------------------------------------
let shownTrackId = null;
function updateHeader() {
  const t = ag.track;
  const id = t ? t.id + "|" + (t.art_url || "") : null;
  if (id === shownTrackId) return;
  shownTrackId = id;
  if (!t) { head.classList.add("hidden"); return; }
  $("title").textContent = t.title || "";
  $("artist").textContent = t.artist || "";
  $("avatar").style.backgroundImage = t.art_url ? `url("${t.art_url}")` : "none";
  head.classList.remove("hidden");
}

// ---- lyric metadata (cached per lines array) --------------------------------
let metaFor = null;
let meta = { real: [], side: new Map() };
function metaOf(lines) {
  if (metaFor === lines) return meta;
  metaFor = lines;
  const real = [];
  const side = new Map();
  lines.forEach((l, i) => {
    if (l.text && l.text.trim()) { side.set(i, real.length % 2); real.push(i); }
  });
  meta = { real, side };
  return meta;
}

// ---- state -> wanted items --------------------------------------------------
// Pure function of the position. Returns {wanted: [{key, kind, idx, side}] newest first,
// caption, current, t} where t is the lyric time of the last change to the stack.
function computeWanted(pos) {
  const t = ag.track;
  if (!t) return { wanted: [], caption: "Nothing playing", t: null };
  const ly = ag.lyrics;
  if (!ly || ly.track_id !== t.id || ly.status === "loading") {
    return { wanted: [{ key: "dots", kind: "dots", side: 0 }], caption: "", t: null };
  }
  if (ly.status === "instrumental") return { wanted: [], caption: "Instrumental", t: null };
  if (ly.status === "not_found") return { wanted: [], caption: "No lyrics found", t: null };
  if (ly.status === "plain") return { wanted: [], caption: "These lyrics aren’t timed", t: null };
  const lines = ag.syncedLines;
  if (!lines.length) return { wanted: [], caption: "No lyrics found", t: null };

  const m = metaOf(lines);
  const cl = currentLine(lines, pos);
  const wanted = [];
  let dotsSide = null;
  if (cl.index < 0) {
    const first = m.real[0];
    if (first !== undefined && lines[first].start_ms - pos > DOTS_LEAD_MS) dotsSide = m.side.get(first);
  } else if (cl.gap && pos < cl.line.end_ms) {
    const next = m.real.find((i) => i > cl.index);
    if (next !== undefined) dotsSide = m.side.get(next);
  }
  if (dotsSide !== null) wanted.push({ key: "dots", kind: "dots", side: dotsSide });

  // real lines started so far, newest first
  for (let k = m.real.length - 1; k >= 0 && wanted.length < maxVisible(); k--) {
    const i = m.real[k];
    if (i > cl.index) continue;
    wanted.push({ key: "l" + i, kind: "line", idx: i, side: m.side.get(i) });
  }
  let tc = null; // lyric time of the last change to what is shown
  if (cl.index >= 0) tc = cl.gap && pos >= cl.line.end_ms ? cl.line.end_ms : cl.line.start_ms;
  return { wanted, caption: "", current: cl.gap ? -1 : cl.index, t: tc };
}

// ---- items ------------------------------------------------------------------
const PIN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff453a" d="M12 2C7.6 2 4.5 5.2 4.5 9.3c0 5.2 6 11.6 7.1 12.7a.6.6 0 0 0 .8 0c1.1-1.1 7.1-7.5 7.1-12.7C19.5 5.2 16.4 2 12 2Z"/><circle cx="12" cy="9.3" r="2.8" fill="#1c1c1e"/></svg>`;

const items = new Map(); // key -> item
let ghosts = [];         // items of the previous track, fading out by wall clock
let unit = 10;           // px per vmin
let lastTrackKey = "";

// <wordGroups>
// Group a line's word timings (one entry per rendered word span) into real words: entries
// with no whitespace between them in the line text (syllables, punctuation) share a group.
// Returns [[{text, ti}]], ti = index into timings. Pure, no DOM.
export function wordGroups(text, timings) {
  const groups = [];
  let cur = 0;
  timings.forEach((t, ti) => {
    const at = text.indexOf(t.text, cur);
    const joined = ti > 0 && at === cur;
    if (at >= 0) cur = at + t.text.length;
    if (joined) groups[groups.length - 1].push({ text: t.text, ti });
    else groups.push([{ text: t.text, ti }]);
  });
  return groups;
}
// </wordGroups>

function makeItem(w, lines) {
  const el = document.createElement("div");
  el.className = `item s${w.side}`;
  const item = {
    key: w.key, kind: w.kind, idx: w.idx, el, h: 0, born: performance.now(),
    bubEl: null, wordEls: [], wt: null, cardEl: null,
    lastT: "", lastO: "", lastS: "", lastW: "", lastC: "",
  };
  if (w.kind === "dots") {
    const b = document.createElement("div");
    b.className = "bubble dots";
    b.innerHTML = "<i></i><i></i><i></i>";
    el.appendChild(b);
    item.bubEl = b;
  } else {
    const line = lines[w.idx];
    const text = line.text;
    const place = findPlace(text);
    if (place) {
      const card = document.createElement("div");
      card.className = "card";
      const q = document.createElement("div");
      q.className = "quote";
      q.textContent = text;
      const p = document.createElement("div");
      p.className = "place";
      p.innerHTML = PIN_SVG;
      const s = document.createElement("span");
      s.textContent = place.display || place.name;
      p.appendChild(s);
      card.append(q, p);
      el.appendChild(card);
      item.cardEl = card;
    }
    const b = document.createElement("div");
    b.className = "bubble";
    const wt = wordTimings(line);
    const groups = wordGroups(text, wt);
    groups.forEach((g, gi) => {
      let host = b;
      if (g.length > 1) {   // syllables of one word: unbreakable, no gap between them
        host = document.createElement("span");
        host.style.cssText = "display:inline-block;white-space:nowrap";
        b.appendChild(host);
      }
      for (const e of g) {
        const sp = document.createElement("span");
        sp.className = "w";
        sp.textContent = e.text;
        host.appendChild(sp);
        item.wordEls[e.ti] = sp;
      }
      if (gi < groups.length - 1) b.appendChild(document.createTextNode(" "));
    });
    el.appendChild(b);
    item.bubEl = b;
    item.wt = wt;
    item.start = line.start_ms;
    item.end = line.end_ms;
  }
  stack.appendChild(el);
  item.h = el.offsetHeight;
  measureWords(item);
  return item;
}

function measureAll() {
  unit = Math.min(innerWidth, innerHeight) / 100;
  for (const it of items.values()) { it.h = it.el.offsetHeight; measureWords(it); it.lastW = ""; }
}
new ResizeObserver(measureAll).observe(stack);
addEventListener("resize", measureAll);

function ensure(list, lines) {
  for (const w of list) if (!items.has(w.key)) items.set(w.key, makeItem(w, lines));
}

function rankOpacity(rank, n) {
  if (rank >= n) return 0;
  if (n <= RANK_OPACITY.length) return RANK_OPACITY[rank];
  return 1 - (0.78 * rank) / (n - 1); // newest 1 -> oldest 0.22
}

// Resting position (px up from the bottom, as a negative y) and opacity of each item
function layoutOf(wanted) {
  const gap = unit * 1.2;
  const nMax = maxVisible();
  const H = stack.clientHeight;
  const out = new Map();
  let off = 0;
  wanted.forEach((w, rank) => {
    const it = items.get(w.key);
    const top = off + it.h;
    let op = rankOpacity(rank, nMax);
    if (top > H) op = 0;
    out.set(w.key, { y: -off, op });
    off = top + gap;
  });
  return out;
}

// ---- per-frame drawing (everything lyric-driven is a function of pos) -----------
function drawStack(S, P, pos, lines, now, rd) {
  const el = S.t == null ? Infinity : pos - S.t;
  const LS = layoutOf(S.wanted);
  const LP = P === S ? LS : layoutOf(P.wanted);
  const sm = rd ? 1 : spring(el, 300, 17);          // slide spring
  const sf = rd ? clamp01(el / FADE_MS) : clamp01(sm);

  const draw = new Map(); // key -> {y, op, sc}
  // present before and now: slide with the spring; leaving ones follow their newer neighbour
  let lastD = 0;
  for (const w of P.wanted) {
    const b = LP.get(w.key), a = LS.get(w.key);
    if (a) {
      draw.set(w.key, { y: b.y + (a.y - b.y) * sm, op: b.op + (a.op - b.op) * sf, sc: 1 });
      lastD = a.y - b.y;
    } else {
      const fade = clamp01(el / (w.kind === "dots" ? 140 : rd ? FADE_MS : 260));
      draw.set(w.key, {
        y: b.y + (rd ? 0 : lastD * sm),
        op: b.op * (1 - fade),
        sc: w.kind === "dots" && !rd ? 1 - 0.15 * fade : 1,
        bl: w.kind === "dots" || rd ? 0 : unit * 0.4 * fade,
      });
    }
  }
  // new this change: pop in from the tail corner
  for (const w of S.wanted) {
    if (draw.has(w.key)) continue;
    const a = LS.get(w.key);
    const it = items.get(w.key);
    const e = S.t == null ? (STILL ? 1e9 : now - it.born) : el;
    draw.set(w.key, {
      y: a.y,
      op: a.op * clamp01(e / (rd ? FADE_MS : 130)),
      sc: rd ? 1 : 0.3 + 0.7 * spring(e * POP_RATE, 320, 15),
    });
  }

  const activeKey = S.current >= 0 ? "l" + S.current : null;
  for (const [key, it] of items) {
    const d = draw.get(key);
    if (!d) { it.el.remove(); items.delete(key); continue; }
    const t = `translate3d(0,${d.y.toFixed(1)}px,0)`;
    if (t !== it.lastT) { it.el.style.transform = t; it.lastT = t; }
    const o = d.op.toFixed(3);
    if (o !== it.lastO) { it.el.style.opacity = o; it.lastO = o; }
    let B = 0, T = 0;
    if (key === activeKey && !rd) [B, T] = bubbleBump(it, pos); // only the active bubble bounces
    const sc = d.sc * (1 + BUMP_SCALE * B);
    const sx = sc * (1 + BUMP_SQUASH * B), sy = sc * (1 - BUMP_SQUASH * B);
    const lift = -unit * BUMP_LIFT * B;
    const tilt = BUMP_TILT * T;
    const s = !B && d.sc === 1 ? "" : `translate3d(0,${lift.toFixed(2)}px,0) rotate(${tilt.toFixed(3)}deg) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
    if (s !== it.lastS) { it.bubEl.style.transform = s; it.lastS = s; }
    const br = B > 0.01 ? `brightness(${(1 + BUMP_BRIGHT * B).toFixed(3)})` : "";
    if (br !== it.lastB) { it.bubEl.style.filter = br; it.lastB = br; }
    const f = d.bl > 0.05 ? `blur(${d.bl.toFixed(1)}px)` : "";
    if (f !== it.lastF) { it.el.style.filter = f; it.lastF = f; }
    if (it.kind === "line") { drawWords(it, pos, rd); drawCard(it, pos, rd); }
  }
}

// Per-word pop: a bouncy spring (stiffness 260, damping 11) on scale 0.55 -> ~1.14 -> 1,
// a small hop, and the blur clearing. The word being sung stays 4% bigger and fully white.
const WORD_K = 260, WORD_C = 11, SUNG_OP = 0.92, DIM_OP = 0.28;
function wordState(it, i, pos) {
  const w = it.wt[i];
  const e = pos - w.start_ms;
  if (e <= 0) return { op: DIM_OP, sc: 1, hop: 0, bl: 0 };
  const s = spring(e, WORD_K, WORD_C);
  const settle = clamp01((pos - w.end_ms) / 160);        // 0 while being sung, 1 once passed
  const emph = e < 1 ? 0 : 1 - settle;
  const o = DIM_OP + (1 - DIM_OP) * clamp01(e / 90);
  return {
    op: o - (1 - SUNG_OP) * settle * (o > 0.99 ? 1 : 0),
    sc: 1 - 0.45 * (1 - s) + 0.04 * emph * clamp01(e / 120),
    hop: unit * 0.9 * (1 - s),                           // starts below, hops above, settles
    bl: unit * 0.32 * (1 - clamp01(e / 200)),
  };
}

// Bubble reaction to the words landing: a jelly bump per word (swell, squash/stretch,
// lift, alternating tilt, brightness) on a damped wobble with one overshoot and one
// rebound, settled by ~320 ms. Bumps shrink (floor 0.5) when words are closer than the
// settle time. Pure function of pos.
const BUMP_MS = 340, BUMP_SETTLE = 320;
const BUMP_SCALE = 0.08, BUMP_SQUASH = 0.0075, BUMP_LIFT = 0.6, BUMP_TILT = 0.5, BUMP_BRIGHT = 0.10;
function bumpKernel(e) { // 0 -> 1 peak (~40 ms) -> -0.3 rebound -> 0
  return 1.7 * Math.exp(-e / 80) * Math.sin((2 * Math.PI * e) / 190);
}
function bubbleBump(it, pos) {
  let B = 0, T = 0;
  const wt = it.wt;
  const last = wt.length - 1;
  for (let i = 0; i <= last; i++) {
    const e = pos - wt[i].start_ms;
    if (e <= 0) break;
    if (e >= BUMP_MS) continue;
    const gap = i === 0 ? 1e9 : wt[i].start_ms - wt[i - 1].start_ms;
    let w = Math.max(0.5, Math.min(1, gap / BUMP_SETTLE));
    if (i === 0 || i === last) w *= 1.2;
    const k = w * bumpKernel(e);
    B += k;
    T += (i % 2 ? -1 : 1) * k;
  }
  return [Math.max(-0.8, Math.min(1.6, B)), Math.max(-1.6, Math.min(1.6, T))];
}

function measureWords(it) {
  if (!it.wordEls.length) return;
  it.ww = it.wordEls.map((x) => x.offsetWidth);
  it.rows = it.wordEls.map((x) => x.offsetTop);
}

function drawWords(it, pos, rd) {
  if (it.lastW === "done" && pos > it.end) return;
  const w = it.wordEls;
  const n = w.length;
  const st = [];
  let sig = "";
  if (rd) {
    const o = clamp01((pos - it.start) / FADE_MS);
    sig = o.toFixed(3);
    for (let i = 0; i < n; i++) st.push([o, "", ""]);
  } else {
    const S = [];
    for (let i = 0; i < n; i++) S.push(wordState(it, i, pos));
    // keep neighbours clear of a growing word: push them apart along the row
    for (let j = 0; j < n; j++) {
      let dx = 0;
      for (let i = 0; i < n; i++) {
        if (i === j || it.rows[i] !== it.rows[j]) continue;
        const extra = Math.max(0, it.ww[i] * (S[i].sc - 1));
        dx += (i < j ? 0.5 : -0.5) * extra;
      }
      const v = S[j];
      const tf = `translate3d(${dx.toFixed(1)}px,${v.hop.toFixed(2)}px,0) scale(${v.sc.toFixed(3)})`;
      st.push([v.op, tf, v.bl > 0.05 ? `blur(${v.bl.toFixed(2)}px)` : ""]);
      sig += v.op.toFixed(3) + tf + st[j][2] + "|";
    }
  }
  const last = it.wt[n - 1];
  if (pos > (rd ? it.start + FADE_MS : last.end_ms + 200) && pos > it.end) sig = "done";
  if (sig === it.lastW) return;
  it.lastW = sig;
  for (let i = 0; i < n; i++) {
    w[i].style.opacity = st[i][0];
    w[i].style.transform = st[i][1];
    w[i].style.filter = st[i][2];
  }
}

function drawCard(it, pos, rd) {
  const c = it.cardEl;
  if (!c) return;
  const e = pos - it.start;
  let sig, op, tf = "none", fl = "";
  if (e > 1500) { sig = "end"; op = 1; }
  else if (rd) { op = clamp01(e / FADE_MS); sig = op.toFixed(2); }
  else {
    const sp = spring(e, 220, 11); // soft bounce: lower damping
    op = clamp01(e / 160);
    const ty = -unit * 6 * (1 - sp), sc = 0.9 + 0.1 * sp, bl = unit * 0.3 * (1 - clamp01(e / 250));
    tf = `translate3d(0,${ty.toFixed(1)}px,0) scale(${sc.toFixed(3)})`;
    fl = bl > 0.05 ? `blur(${bl.toFixed(1)}px)` : "";
    sig = op.toFixed(2) + tf + fl;
  }
  if (sig === it.lastC) return;
  it.lastC = sig;
  c.style.opacity = op;
  c.style.transform = tf;
  c.style.filter = fl;
}

// ---- main loop ----------------------------------------------------------------
let capShown = "";
function frame(now) {
  requestAnimationFrame(frame);   // first, so one bad frame never stops the loop
  updateHeader();
  REDUCED_CSS();
  const pos = ag.livePositionMs();
  const lines = ag.syncedLines;
  const rd = reduced();
  const S = computeWanted(pos);
  if (S.caption !== capShown) {
    capShown = S.caption;
    if (S.caption) caption.textContent = S.caption;
    caption.classList.toggle("on", !!S.caption);
  }

  // new song or new lyrics: old bubbles fade out by wall clock (instantly with ?still=1)
  const trackKey = (ag.track ? ag.track.id : "") + "|" + (ag.lyrics ? ag.lyrics.track_id + ag.lyrics.status : "");
  if (trackKey !== lastTrackKey) {
    lastTrackKey = trackKey;
    for (const it of items.values()) {
      if (STILL) { it.el.remove(); continue; }
      it.ghostAt = now; it.op0 = parseFloat(it.lastO) || 0;
      ghosts.push(it);
    }
    items.clear();
  }
  if (ghosts.length) {
    ghosts = ghosts.filter((g) => {
      const k = (now - g.ghostAt) / (rd ? FADE_MS : 220);
      if (k >= 1) { g.el.remove(); return false; }
      g.el.style.opacity = (g.op0 * (1 - k)).toFixed(3);
      return true;
    });
  }

  // what the stack looked like just before the latest change (for the springs)
  const P = S.t != null && pos - S.t < ANIM_MS ? computeWanted(S.t - 1) : S;
  ensure(S.wanted, lines);
  if (P !== S) ensure(P.wanted, lines);
  drawStack(S, P, pos, lines, now, rd);
}

// ---- offset keys ---------------------------------------------------------------
let toastTimer = 0;
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  let d = 0;
  if (e.key === "[") d = -50; else if (e.key === "]") d = 50; else return;
  const v = ag.setOffset(ag.lyricsOffsetMs + d);
  toast.textContent = `Lyrics offset ${v > 0 ? "+" : ""}${v} ms`;
  toast.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("on"), 1400);
});

unit = Math.min(innerWidth, innerHeight) / 100;
placesReady.then(() => requestAnimationFrame(frame));
