import { AfterglowClient } from "../../shared/client.js";
import { currentLine, currentWord } from "../../shared/timing.js";
import { findPlace, ready as placesReady } from "../../shared/places.js";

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
// Returns {keys: [{key, kind, idx, side}] newest first, caption}
function computeWanted(pos) {
  const t = ag.track;
  if (!t) return { wanted: [], caption: "Nothing playing" };
  const ly = ag.lyrics;
  if (!ly || ly.track_id !== t.id || ly.status === "loading") {
    return { wanted: [{ key: "dots", kind: "dots", side: 0 }], caption: "" };
  }
  if (ly.status === "instrumental") return { wanted: [], caption: "Instrumental" };
  if (ly.status === "not_found") return { wanted: [], caption: "No lyrics found" };
  if (ly.status === "plain") return { wanted: [], caption: "These lyrics aren’t timed" };
  const lines = ag.syncedLines;
  if (!lines.length) return { wanted: [], caption: "No lyrics found" };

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
  let n = 0;
  for (let k = m.real.length - 1; k >= 0 && wanted.length < maxVisible(); k--) {
    const i = m.real[k];
    if (i > cl.index) continue;
    wanted.push({ key: "l" + i, kind: "line", idx: i, side: m.side.get(i) });
    n++;
  }
  return { wanted, caption: "", current: cl.gap ? -1 : cl.index };
}

// ---- items ------------------------------------------------------------------
const PIN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff453a" d="M12 2C7.6 2 4.5 5.2 4.5 9.3c0 5.2 6 11.6 7.1 12.7a.6.6 0 0 0 .8 0c1.1-1.1 7.1-7.5 7.1-12.7C19.5 5.2 16.4 2 12 2Z"/><circle cx="12" cy="9.3" r="2.8" fill="#1c1c1e"/></svg>`;

const items = new Map(); // key -> item
let unit = 10;           // px per vmin
let lastTrackKey = "";

function makeItem(w, lines) {
  const el = document.createElement("div");
  el.className = `item s${w.side}`;
  const item = { key: w.key, kind: w.kind, idx: w.idx, side: w.side, el, h: 0, y: 0, ty: 0, op: 0, top: 0, sc: 1, leaving: false, words: null, shown: "", wordEls: [], cardEl: null, lastT: "", lastO: "" };
  if (w.kind === "dots") {
    const b = document.createElement("div");
    b.className = "bubble dots";
    b.innerHTML = "<i></i><i></i><i></i>";
    el.appendChild(b);
  } else {
    const text = lines[w.idx].text;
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
    text.split(/\s+/).filter(Boolean).forEach((word, i, arr) => {
      const sp = document.createElement("span");
      sp.className = "w";
      sp.textContent = word;
      b.appendChild(sp);
      if (i < arr.length - 1) b.appendChild(document.createTextNode(" "));
      item.wordEls.push(sp);
    });
    el.appendChild(b);
  }
  stack.appendChild(el);
  item.h = el.offsetHeight;
  return item;
}

function measureAll() {
  unit = Math.min(innerWidth, innerHeight) / 100;
  for (const it of items.values()) it.h = it.el.offsetHeight;
}
new ResizeObserver(measureAll).observe(stack);
addEventListener("resize", measureAll);

function setWords(item, upTo, frac) {
  // upTo: words with index < upTo fully shown; word at upTo fades by frac
  const sig = upTo + ":" + (frac * 20 | 0);
  if (sig === item.shown) return;
  item.shown = sig;
  const w = item.wordEls;
  for (let i = 0; i < w.length; i++) {
    w[i].style.opacity = i < upTo ? 1 : i === upTo ? frac : 0;
  }
}

function reconcile(wanted, current, lines) {
  const trackKey = (ag.track ? ag.track.id : "") + "|" + (ag.lyrics ? ag.lyrics.track_id + ag.lyrics.status : "");
  if (trackKey !== lastTrackKey) { // song or lyrics changed: drop everything quickly
    lastTrackKey = trackKey;
    for (const it of items.values()) { it.leaving = true; it.fast = true; }
  }
  const keep = new Set();
  let created = 0;
  wanted.forEach((w, rank) => {
    keep.add(w.key);
    let it = items.get(w.key);
    if (it && it.leaving) { // came back (e.g. small seek): treat as new
      it.el.remove(); items.delete(w.key); it = null;
    }
    if (!it) {
      it = makeItem(w, lines);
      it.fresh = true;
      items.set(w.key, it);
      created++;
    }
    it.rank = rank;
  });
  for (const [key, it] of items) {
    if (!keep.has(key)) it.leaving = true;
  }
  return created;
}

function rankOpacity(rank, n) {
  if (rank >= n) return 0;
  if (n <= RANK_OPACITY.length) return RANK_OPACITY[rank];
  return 1 - (0.78 * rank) / (n - 1); // newest 1 -> oldest 0.22
}

function layout(dt, created) {
  const gap = unit * 1.2;
  const nMax = maxVisible();
  const H = stack.clientHeight;
  const live = [...items.values()].filter((i) => !i.leaving).sort((a, b) => a.rank - b.rank);
  let off = 0;
  for (const it of live) {
    it.ty = -off;
    const topEdge = off + it.h;
    off = topEdge + gap;
    it.tOp = rankOpacity(it.rank, nMax);
    if (topEdge > H) it.tOp = 0;
    if (it.fresh) {
      it.fresh = false;
      if (created === 1 && it.rank === 0) { // the one new bubble pops in
        it.y = it.ty + unit * 4; it.op = 0; it.sc = 0.82;
        if (it.cardEl) requestAnimationFrame(() => it.cardEl.classList.add("show"));
      } else { // jumps (load, seek): no animation
        it.y = it.ty; it.op = it.tOp; it.sc = 1;
        if (it.cardEl) { it.cardEl.style.transition = "none"; it.cardEl.classList.add("show"); }
      }
    }
  }
  const kMove = 1 - Math.exp(-dt * 11);
  const kFade = 1 - Math.exp(-dt * 9);
  for (const [key, it] of items) {
    if (it.leaving) {
      const k = 1 - Math.exp(-dt * (it.fast ? 24 : it.kind === "dots" ? 22 : 8));
      it.op += (0 - it.op) * k;
      if (it.kind === "dots") it.sc += (0.85 - it.sc) * k;
      if (it.op < 0.015) { it.el.remove(); items.delete(key); continue; }
    } else {
      it.y += (it.ty - it.y) * kMove;
      it.op += (it.tOp - it.op) * kFade;
      it.sc += (1 - it.sc) * kMove;
    }
    const t = `translate3d(0,${it.y.toFixed(1)}px,0) scale(${it.sc.toFixed(3)})`;
    if (t !== it.lastT) { it.el.style.transform = t; it.lastT = t; }
    const o = it.op.toFixed(3);
    if (o !== it.lastO) { it.el.style.opacity = o; it.lastO = o; }
  }
}

// ---- main loop ----------------------------------------------------------------
let capShown = "";
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  updateHeader();
  const pos = ag.livePositionMs();
  const lines = ag.syncedLines;
  const { wanted, caption: cap, current } = computeWanted(pos);
  if (cap !== capShown) {
    capShown = cap;
    if (cap) caption.textContent = cap;
    caption.classList.toggle("on", !!cap);
  }
  const created = reconcile(wanted, current, lines);
  layout(dt, created);

  // word-by-word fill
  for (const it of items.values()) {
    if (it.kind !== "line" || it.leaving) continue;
    if (it.idx === current) {
      const cw = currentWord(lines[it.idx], pos);
      const ix = cw.index < 0 ? 0 : cw.index;
      setWords(it, ix, cw.index < 0 ? 0 : cw.progress);
    } else {
      setWords(it, it.wordEls.length, 0);
    }
  }
  requestAnimationFrame(frame);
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
