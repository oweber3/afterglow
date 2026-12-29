import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { timingAt, wordTimings } from "../../shared/timing.js";
import { lyricsId, mountStatus, statusAt, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { loadIconData, iconFor } from "../../shared/icons.js";
import { spring } from "./spring.js";
import { frameGate, followQuality } from "../../shared/framecap.js";
import { textScale, accentFor, lyricsFont } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { OPTIONS, springFor, historyFade, POSITION_Y, entranceAt, wordColour } from "./options.js";
import { createOptionStore } from "../../shared/optionstore.js";
import { mountSongCard, cardShown } from "./songcard.js";
import { createCardClock } from "../../shared/cardclock.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
const params = new URLSearchParams(location.search);
// ---- this view's own options (options.js): song card, words, look ----
let storage = null;
try { storage = window.localStorage; } catch { /* unavailable */ }
const opts = createOptionStore(ag, OPTIONS, { view: "kinetic", params, storage });
// ---- the Settings button on the player bar: a small panel with this view's look ----
// The view's options and the lyric options it follows: web/shared/data/viewoptions.json.
export const QUICK_SETTINGS = viewQuickOptions("kinetic");
const bar = mountControlBar(ag, { avoidTop: [".kc"] });
{
  const ag = opts.panelClient;   // the client as the panel sees it: with this view's own options too
  mountQuickPanel(ag, { title: "Kinetic", groups: QUICK_SETTINGS, bar });
}
loadIconData().catch(() => {}); // icons are optional

const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) document.documentElement.classList.add("still");
const reduced = () =>
  params.get("motion") === "reduced" || !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches);

const wordsEl = document.getElementById("words");
const card = document.getElementById("card");
const cardTitle = document.getElementById("card-title");
const cardArtist = document.getElementById("card-artist");
const songCard = mountSongCard(document.body);
// The status line: one short message whenever there is no word to show, so the screen is never
// blank - no lyrics, loading, an instrumental, nothing playing, or a long gap between two lines
// (three dots), as in every look (shared/lyricstatus.js) (AG33).
const status = mountStatus(document);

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
let BASE_Y = POSITION_Y.middle;
let drawn = 0;   // how much of a word of this song is on screen this frame (0 = nothing drawn)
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
// Option values as they stand this frame (see applyOptions).
let O = opts.values;
let enterSpring = springFor("normal", 300, ENTER_DAMPING);
let iconSpring = springFor("normal", 300, ICON_DAMPING);
let slotSpring = springFor("normal", SLOT_STIFFNESS, SLOT_DAMPING);
let palette = [];
function applyOptions(v) {
  O = v;
  enterSpring = springFor(v.kinetic_speed, 300, ENTER_DAMPING);
  iconSpring = springFor(v.kinetic_speed, 300, ICON_DAMPING);
  slotSpring = springFor(v.kinetic_speed, SLOT_STIFFNESS, SLOT_DAMPING);
  BASE_Y = POSITION_Y[v.kinetic_position] || POSITION_Y.middle;
  const root = document.documentElement;
  root.dataset.glow = v.kinetic_glow;
  for (const r of rows.values()) r.wc = "";   // colours are set again on the next frame
}
opts.on(applyOptions);
applyOptions(opts.values);
let ts = 1;   // lyrics_text_scale, read when the settings change
ag.on("settings", () => {
  const v = textScale(ag.settings, "kinetic");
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
    st: "", op: "", fl: "", ist: "", iop: "", wc: "", long: !text.includes(" ") && countLetters(text) >= LONG_WORD,
    index: Number(String(key).split("|").pop()) || 0,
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

// Enter animation e ms after start: scale, x and y (1 = full drift; y downwards), opacity,
// blur (1 = full). The style is the Entrance option (rise, zoom or slide).
function enterProps(e, red) {
  if (red) return { sc: 1, x: 0, y: 0, op: clamp01(e / FADE_MS), blur: 0 };
  const sp = e <= 0 ? 0 : spring(e, enterSpring.stiffness, enterSpring.damping);
  const en = entranceAt(O.kinetic_entrance, sp);
  if (e <= 0) return { ...en, op: 0, blur: 1 };
  return { ...en, op: clamp01(e / 110), blur: clamp01(1 - e / 200) };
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
  let x = 0;
  let y = (BASE_Y + p.y) * vmin * ts;
  let op = p.o * historyFade(slot, O.kinetic_history);
  let blur = moveBlur * blurPx;
  let enter = 0;   // the word's own share of that: 0 until it starts entering

  if (row.letters) {
    // Letters carry the enter animation, staggered.
    for (let j = 0; j < row.letters.length; j++) {
      const L = row.letters[j];
      const en = enterProps(red ? e : e - j * LETTER_STAGGER_MS, red);
      const st = en.sc === 1 && en.y === 0 && en.x === 0 ? ""
        : `translate(${(en.x * driftPx).toFixed(2)}px,${(en.y * driftPx).toFixed(2)}px) scale(${en.sc.toFixed(4)})`;
      const o = en.op >= 1 ? "" : en.op.toFixed(3);
      const f = en.blur > 0.01 ? `blur(${(en.blur * blurPx).toFixed(2)}px)` : "";
      enter = Math.max(enter, en.op);
      if (st !== L.st) { L.el.style.transform = st; L.st = st; }
      if (o !== L.op) { L.el.style.opacity = o; L.op = o; }
      if (f !== L.fl) { L.el.style.filter = f; L.fl = f; }
    }
  } else {
    const en = enterProps(e, red);
    sc *= en.sc;
    x += en.x * driftPx;
    y += en.y * driftPx;
    op *= en.op;
    enter = en.op;
    blur += en.blur * blurPx;
  }

  if (fall >= 0) {
    if (red) op *= 1 - clamp01(fall / FADE_MS);
    else {
      const u = clamp01(fall / FALL_MS);
      y += Math.pow(u, 1.5) * 14 * vmin;
      op *= 1 - u;
    }
    enter *= 1 - clamp01(fall / (red ? FADE_MS : FALL_MS));
  }
  // Lighten the tint toward white once the word is no longer the current one.
  const tn = (0.5 * clamp01(slot)).toFixed(3);
  if (tn !== row.tn) { row.tint.style.opacity = tn; row.tn = tn; }

  const wc = wordColour(O.kinetic_colour, row.index, lastColor || "#ffffff", palette);
  if (wc !== row.wc) { row.el.style.setProperty("--wc", wc); row.wc = wc; }

  const st = `translate(-50%,-50%) translate(${x.toFixed(2)}px,${y.toFixed(2)}px) scale(${sc.toFixed(4)})`;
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
        const sp = spring(ie, iconSpring.stiffness, iconSpring.damping);
        ist = `scale(${(0.4 + 0.6 * sp).toFixed(4)}) rotate(${(-12 * (1 - sp)).toFixed(3)}deg)`;
        io = clamp01(ie / 80);
      }
    }
    io *= 1 - clamp01(slot);
    const ios = io.toFixed(3);
    if (ist !== row.ist) { row.icon.style.transform = ist; row.ist = ist; }
    if (ios !== row.iop) { row.icon.style.opacity = ios; row.iop = ios; }
  }
  // How much of this word is on screen: the slot's brightness, the word's entrance and its fall,
  // all multiplied together. The status line asks this, because a row that exists with nothing
  // drawn in it (a song paused on the very timestamp its word starts at) is not a word on screen.
  return enter * op;
}

function getRow(key, text) {
  let r = rows.get(key);
  if (!r) { r = makeRow(key, text); rows.set(key, r); }
  r.used = true;
  return r;
}

// Draw word w of a line plus up to three earlier words. settled: the line is
// over (all words at rest in their final slots), only falling away. `song` identifies the words
// themselves (shared/lyricstatus.js lyricsId), so a plain lyric upgraded to a synced one for the
// same song never draws a word the other message estimated.
function drawLine(song, lineIdx, words, w, pos, red, fall, settled) {
  const sp = red || settled ? 1 : spring(pos - words[w].start_ms, slotSpring.stiffness, slotSpring.damping);
  const mb = red || settled || sp >= 1 ? 0 : 0.5 * 4 * sp * (1 - sp); // motion blur while moving
  for (let i = Math.max(0, w - 3); i <= w; i++) {
    const row = getRow(`${song}|${lineIdx}|${i}`, words[i].text);
    const moving = !(red || i === w);
    const slot = moving ? w - i - 1 + sp : w - i;
    const e = settled ? SETTLED : pos - words[i].start_ms;
    const visible = drawRow(row, slot, e, fall, red, moving ? mb : 0);
    if (visible > drawn) drawn = visible;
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

// What there is to read, and what to say when there is nothing: worked out when the song, its
// lyrics or the connection change, not once a frame.
let seenTrack = null, seenLyrics = null, seenConnected = null;
let linesNow = null;
let linesId = "";   // which words these are, for the row cache (shared/lyricstatus.js lyricsId)
let statusNow = { kind: "", text: "" };
function readSource() {
  if (seenTrack === ag.track && seenLyrics === ag.lyrics && seenConnected === ag.connected) return;
  seenTrack = ag.track;
  seenLyrics = ag.lyrics;
  seenConnected = ag.connected;
  // Timed lines, or plain lyrics on an even share of the song: untimed lyrics are read as text.
  linesNow = timedLines(ag.track, ag.lyrics, ag.syncedLines);
  // Kinetic reveals one word at a time. Give simultaneous phrases a single
  // slot so neither singer has to wait for the other to finish.
  if (linesNow?.some(line => line.simultaneous)) {
    linesNow = linesNow.map(line => line.simultaneous
      ? { ...line, words: [{ text: line.text, start_ms: line.start_ms, end_ms: line.end_ms }] }
      : line);
  }
  linesId = lyricsId(ag.track, ag.lyrics);
  statusNow = statusOf({ connected: ag.connected, track: ag.track, lyrics: ag.lyrics, syncedLines: ag.syncedLines });
}

const gate = frameGate();
// The backdrop's drifting colour fields (shared/backdrop.js, `stepped`): posed here on this view's
// own 30 Hz clock, so they land in a frame the view draws anyway. On a loop of their own they land
// in other frames, and the page is drawn twice as often for the same picture.
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;
function frame(now) {
  if (!gate(now)) return;
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }
  const track = ag.track;
  const acc = accentFor(track, ag.settings);
  const color = acc.color || "#ffffff";
  const pal = Array.isArray(acc.palette) && acc.palette.length ? acc.palette : [color];
  if (color !== lastColor || pal.join() !== palette.join()) {
    lastColor = color;
    palette = pal;
    document.documentElement.style.setProperty("--accent", color);
    for (const r of rows.values()) r.wc = "";
  }
  const minDim = Math.min(window.innerWidth, window.innerHeight);
  vmin = minDim / 100;
  driftPx = minDim * (20 / 1440); // about 20 px at 1440p
  blurPx = O.kinetic_blur ? minDim * (8 / 1440) : 0;   // Motion blur off: no blur filters at all

  readSource();
  const reading = !!linesNow;
  drawn = 0;   // a word of this song's lyrics is on screen
  for (const r of rows.values()) r.used = false;

  if (reading) {
    const lines = linesNow;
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
        drawLine(linesId, k, t.words, t.wordIndex, pos, red, f, false);
        activeDrawn = true;
      } else if (!active || k !== t.lineIndex) {
        const ws = wordTimings(lines[k]);
        if (ws.length) drawLine(linesId, k, ws, ws.length - 1, pos, red, f, true);
      }
    }
    if (active && !activeDrawn) drawLine(linesId, t.lineIndex, t.words, t.wordIndex, pos, red, -1, false);
    // A gap between two lines has no word on screen: the status line shows the dots instead (below).
  }
  for (const [key, r] of rows) {
    if (!r.used) { r.el.remove(); rows.delete(key); }
  }

  // Anything without words to show (loading, an instrumental, a missing lyric, plain lyrics with
  // no text at all) shows a dim title card instead.
  showCard(track, !!track && !reading);
  // The status line, so the screen is never blank: what there is to say, or the dots of a gap
  // between two lines. Before the song's first line, and between its calls, no word is on screen:
  // the dots stand there too (with the song card off, they are the only thing that does). What
  // counts is a word actually drawn, not a row that exists: paused on the timestamp a word starts
  // at, its row is there with an opacity of 0, and the screen would be empty with nothing said.
  status.set(statusAt(statusNow, { reading, blank: !(drawn > 0.01) }));

  // The song card at the top (Song card option), timed from when this song appeared.
  // "At start" counts from when timed lyrics first show for this song (they may come late).
  const tid = track && reading ? track.id : null;
  if (tid) cardSince = cardClock.at(tid, ag.positionMs(), now);  // a new song, or this one again
  const red = reduced();
  if (red !== redShown) { redShown = red; document.documentElement.classList.toggle("reduced", red); }
  songCard.update(track, {
    shown: cardShown(O.kinetic_card, STILL ? 0 : now - cardSince, reading, !!track),
    place: O.kinetic_card_place, art: O.kinetic_card_art, accent: color,
  });
}
const cardClock = createCardClock();
let cardSince = 0, redShown = null;
startVisibleLoop(frame);

window.addEventListener("resize", () => { for (const r of rows.values()) r.natural = 0; });
window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// ---- background behind the view (settings.kinetic_background: black, art or color) ----
import { mountBackdrop } from "../../shared/backdrop.js";
const backLayer = mountBackdrop(ag, "kinetic", { reduced: reduced, stepped: true });
