import { autoHideCursor } from "../../shared/cursor.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { timingAt, wordTimings, hasLyricText } from "../../shared/timing.js";
import { loadIconData, iconFor } from "../../shared/icons.js";
import { spring } from "./spring.js";
import { frameGate } from "../../shared/framecap.js";
import { textScale, accentFor, lyricsFont } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";

autoHideCursor();

const ag = createClient();
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("kinetic"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Kinetic", groups: QUICK_SETTINGS, bar: mountControlBar(ag) });
loadIconData().catch(() => {}); // icons are optional

const params = new URLSearchParams(location.search);
const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) document.documentElement.classList.add("still");
const reduced = () =>
  params.get("motion") === "reduced" || !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches);

const wordsEl = document.getElementById("words");
const card = document.getElementById("card");
const cardTitle = document.getElementById("card-title");
const cardArtist = document.getElementById("card-artist");

const ENTER_DAMPING = 16;     // a bit springier than the default: peak scale about 1.08
const ICON_DAMPING = 14;
const LONG_WORD = 8;          // letters
const LETTER_STAGGER_MS = 15;
const ICON_DELAY_MS = 80;
const FALL_MS = 190;
const EARLY_MS = 150;         // back-to-back lines: the old line starts clearing this long before the next one starts
const SLOT_STIFFNESS = 450;   // previous words move a little quicker than the default spring
const SLOT_DAMPING = 26;
const FADE_MS = 120;          // reduced motion
const SETTLED = 1e6;
// Slot 0 = current word, 1..3 = earlier words. y in vmin, scale relative to the 24vmin current word.
const BASE_Y = 6;
const SLOTS = [
  { y: 0, s: 1, o: 1 },
  { y: -18, s: 7 / 24, o: 0.62 },
  { y: -27, s: 5.4 / 24, o: 0.36 },
  { y: -33, s: 0.18, o: 0 },
];

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const rows = new Map(); // key -> row
let cardOn = false;
let cardText = "";
let lastColor = "";
let vmin = 1;
let driftPx = 20;
let blurPx = 8;
let ts = 1;   // lyrics_text_scale, read when the settings change
ag.on("settings", () => {
  const v = textScale(ag.settings);
  if (v === ts) return;
  ts = v;
  document.documentElement.style.setProperty("--ts", String(ts));
  for (const r of rows.values()) r.natural = 0;   // widths change with the font size
});
// lyrics_font: the font is loaded first, then switched and the words measured again in the same
// frame, so nothing jumps. (lyrics_align does not apply: every word is centred by design.)
let fontWanted = "view";
ag.on("settings", () => {
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    applyLyricsFontVars(f, document.documentElement.style);
    for (const r of rows.values()) r.natural = 0;
  });
});
// a font finishing loading later (another script's letters) changes the widths too
if (document.fonts) document.fonts.addEventListener("loadingdone", () => { for (const r of rows.values()) r.natural = 0; });

function lerpSlot(slot, key) {
  const s = slot < 0 ? 0 : slot > 3 ? 3 : slot;
  const i = Math.min(2, Math.floor(s));
  const a = SLOTS[i][key], b = SLOTS[i + 1][key];
  return a + (b - a) * (s - i);
}

// Position follows the spring; size and brightness lead it in the first step,
// so an outgoing word is already shrunk and dimmed while it is still near the new word.
function slotProps(slot) {
  const c = slot < 0 ? 0 : slot;
  const ss = c < 1 ? 1 - (1 - c) * (1 - c) : c;
  const os = c < 1 ? 1 - (1 - c) * (1 - c) * (1 - c) : c;
  return { y: lerpSlot(c, "y"), s: lerpSlot(ss, "s"), o: lerpSlot(os, "o") };
}

function countLetters(text) {
  const m = text.match(/[\p{L}\p{N}]/gu);
  return m ? m.length : 0;
}

function makeRow(key, text) {
  const el = document.createElement("div");
  el.className = "row";
  const row = {
    key, el, icon: null, letters: null, natural: 0, nw: 0, used: true,
    st: "", op: "", fl: "", ist: "", iop: "", long: countLetters(text) >= LONG_WORD,
  };
  const src = iconFor(text);
  if (src) {
    const i = document.createElement("span");
    i.className = "icon";
    i.style.setProperty("--icon", `url("../../shared/${src}")`);
    i.style.opacity = "0";
    el.appendChild(i);
    row.icon = i;
  }
  // The word, plus a white copy on top whose opacity lightens the accent tint once the word is "previous".
  const wrap = document.createElement("span");
  wrap.className = "wrap";
  const build = (animated) => {
    const t = document.createElement("span");
    if (row.long) {
      if (animated) row.letters = [];
      for (const ch of Array.from(text)) {
        const l = document.createElement("span");
        l.className = "ltr";
        l.textContent = ch;
        t.appendChild(l);
        if (animated) row.letters.push({ el: l, st: "", op: "", fl: "" });
      }
    } else {
      t.textContent = text;
    }
    return t;
  };
  wrap.appendChild(build(true));
  const tint = build(false);
  tint.className = "tint";
  tint.style.opacity = "0";
  wrap.appendChild(tint);
  row.tint = tint;
  row.tn = "";
  el.appendChild(wrap);
  el.style.opacity = "0";
  wordsEl.appendChild(el);
  return row;
}

function naturalWidth(row) {
  if (!row.natural || row.nw !== window.innerWidth) {
    row.natural = row.el.offsetWidth || 1;
    row.nw = window.innerWidth;
  }
  return row.natural;
}

// Enter animation e ms after start: scale, y (1 = full drift, downwards), opacity, blur (1 = full).
function enterProps(e, red) {
  if (red) return { sc: 1, y: 0, op: clamp01(e / FADE_MS), blur: 0 };
  if (e <= 0) return { sc: 0.6, y: 1, op: 0, blur: 1 };
  const sp = spring(e, 300, ENTER_DAMPING);
  return { sc: 0.6 + 0.4 * sp, y: 1 - sp, op: clamp01(e / 110), blur: clamp01(1 - e / 200) };
}

// Draw one word row.
//   slot  fractional slot (0 = current word)
//   e     ms since this word started
//   fall  ms since its line ended, or -1
function drawRow(row, slot, e, fall, red, moveBlur = 0) {
  const p = slotProps(slot);
  const fit = Math.min(1, (window.innerWidth * 0.92) / naturalWidth(row));
  const ff = 1 + (fit - 1) * clamp01(1 - slot);

  let sc = p.s * ff;
  let y = (BASE_Y + p.y) * vmin * ts;
  let op = p.o;
  let blur = moveBlur * blurPx;

  if (row.letters) {
    // Letters carry the enter animation, staggered.
    for (let j = 0; j < row.letters.length; j++) {
      const L = row.letters[j];
      const en = enterProps(red ? e : e - j * LETTER_STAGGER_MS, red);
      const st = en.sc === 1 && en.y === 0 ? "" : `translateY(${(en.y * driftPx).toFixed(2)}px) scale(${en.sc.toFixed(4)})`;
      const o = en.op >= 1 ? "" : en.op.toFixed(3);
      const f = en.blur > 0.01 ? `blur(${(en.blur * blurPx).toFixed(2)}px)` : "";
      if (st !== L.st) { L.el.style.transform = st; L.st = st; }
      if (o !== L.op) { L.el.style.opacity = o; L.op = o; }
      if (f !== L.fl) { L.el.style.filter = f; L.fl = f; }
    }
  } else {
    const en = enterProps(e, red);
    sc *= en.sc;
    y += en.y * driftPx;
    op *= en.op;
    blur += en.blur * blurPx;
  }

  if (fall >= 0) {
    if (red) op *= 1 - clamp01(fall / FADE_MS);
    else {
      const u = clamp01(fall / FALL_MS);
      y += Math.pow(u, 1.5) * 14 * vmin;
      op *= 1 - u;
    }
  }
  // Lighten the tint toward white once the word is no longer the current one.
  const tn = (0.5 * clamp01(slot)).toFixed(3);
  if (tn !== row.tn) { row.tint.style.opacity = tn; row.tn = tn; }

  const st = `translate(-50%,-50%) translate(0,${y.toFixed(2)}px) scale(${sc.toFixed(4)})`;
  const o = op.toFixed(3);
  const f = blur > 0.01 ? `blur(${blur.toFixed(2)}px)` : "";
  if (st !== row.st) { row.el.style.transform = st; row.st = st; }
  if (o !== row.op) { row.el.style.opacity = o; row.op = o; }
  if (f !== row.fl) { row.el.style.filter = f; row.fl = f; }

  if (row.icon) {
    let ist = "";
    let io;
    if (red) {
      io = clamp01(e / FADE_MS);
    } else {
      const ie = e - ICON_DELAY_MS;
      if (ie <= 0) {
        ist = "scale(0.4) rotate(-12deg)";
        io = 0;
      } else {
        const sp = spring(ie, 300, ICON_DAMPING);
        ist = `scale(${(0.4 + 0.6 * sp).toFixed(4)}) rotate(${(-12 * (1 - sp)).toFixed(3)}deg)`;
        io = clamp01(ie / 80);
      }
    }
    io *= 1 - clamp01(slot);
    const ios = io.toFixed(3);
    if (ist !== row.ist) { row.icon.style.transform = ist; row.ist = ist; }
    if (ios !== row.iop) { row.icon.style.opacity = ios; row.iop = ios; }
  }
}

function getRow(key, text) {
  let r = rows.get(key);
  if (!r) { r = makeRow(key, text); rows.set(key, r); }
  r.used = true;
  return r;
}

// Draw word w of a line plus up to three earlier words. settled: the line is
// over (all words at rest in their final slots), only falling away.
function drawLine(trackId, lineIdx, words, w, pos, red, fall, settled) {
  const sp = red || settled ? 1 : spring(pos - words[w].start_ms, SLOT_STIFFNESS, SLOT_DAMPING);
  const mb = red || settled || sp >= 1 ? 0 : 0.5 * 4 * sp * (1 - sp); // motion blur while moving
  for (let i = Math.max(0, w - 3); i <= w; i++) {
    const row = getRow(`${trackId}|${lineIdx}|${i}`, words[i].text);
    const moving = !(red || i === w);
    const slot = moving ? w - i - 1 + sp : w - i;
    const e = settled ? SETTLED : pos - words[i].start_ms;
    drawRow(row, slot, e, fall, red, moving ? mb : 0);
  }
}

function showCard(track, on) {
  if (on && track) {
    const text = track.title + "\n" + track.artist;
    if (text !== cardText) {
      cardText = text;
      cardTitle.textContent = track.title || "";
      cardArtist.textContent = track.artist || "";
    }
  }
  if (on !== cardOn) { cardOn = on; card.classList.toggle("on", on); }
}

const gate = frameGate();
function frame(now) {
  requestAnimationFrame(frame);
  if (!gate(now)) return;
  const track = ag.track;
  const color = accentFor(track, ag.settings).color || "#ffffff";
  if (color !== lastColor) {
    lastColor = color;
    document.documentElement.style.setProperty("--accent", color);
  }
  const minDim = Math.min(window.innerWidth, window.innerHeight);
  vmin = minDim / 100;
  driftPx = minDim * (20 / 1440); // about 20 px at 1440p
  blurPx = minDim * (8 / 1440);

  const lyr = ag.lyrics;
  const synced = !!track && !!lyr && lyr.track_id === track.id && lyr.status === "synced" && hasLyricText(ag.syncedLines);
  for (const r of rows.values()) r.used = false;

  if (synced) {
    const lines = ag.syncedLines;
    const pos = ag.livePositionMs();
    const red = reduced();
    const t = timingAt(lines, pos);
    const active = t.inLine && !!t.word && !t.gap;

    const dur = red ? FADE_MS : FALL_MS;
    // When the next line follows straight on, a line starts clearing out EARLY_MS
    // before it, so the old words are gone by the time the new word is half in.
    const fallStart = (k) => {
      const nx = lines[k + 1];
      if (!red && nx && nx.text.trim() && nx.start_ms - lines[k].end_ms < 100) return nx.start_ms - EARLY_MS;
      return lines[k].end_ms;
    };
    let activeDrawn = false;
    for (const k of [t.lineIndex - 1, t.lineIndex]) {
      if (k < 0 || !lines[k].text.trim()) continue;
      const f = pos - fallStart(k);
      if (f < 0 || f >= dur) continue;
      if (active && k === t.lineIndex) {
        drawLine(track.id, k, t.words, t.wordIndex, pos, red, f, false);
        activeDrawn = true;
      } else if (!active || k !== t.lineIndex) {
        const ws = wordTimings(lines[k]);
        if (ws.length) drawLine(track.id, k, ws, ws.length - 1, pos, red, f, true);
      }
    }
    if (active && !activeDrawn) drawLine(track.id, t.lineIndex, t.words, t.wordIndex, pos, red, -1, false);
  }
  for (const [key, r] of rows) {
    if (!r.used) { r.el.remove(); rows.delete(key); }
  }

  // Anything without timed words (loading, plain, instrumental, not_found)
  // shows a dim title card instead.
  showCard(track, !!track && !synced);
}
requestAnimationFrame(frame);

window.addEventListener("resize", () => { for (const r of rows.values()) r.natural = 0; });
window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// ---- background behind the view (settings.kinetic_background: black, art or color) ----
import { mountBackdrop } from "../../shared/backdrop.js";
mountBackdrop(ag, "kinetic", { reduced: reduced });
