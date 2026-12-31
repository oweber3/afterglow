import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { frameGate, followQuality } from "../../shared/framecap.js";
import { timingAt, wordTimings, splitWords } from "../../shared/timing.js";
import { lyricsId, mountStatus, statusAt, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { textScale, accentFor, lyricsFont, lyricsAlign, fullLine } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { cardFontSize, splitLongWord, MIN_SCALE } from "./cardfit.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { OPTIONS, tubeColours, strikeLevel, buzzLevel } from "./options.js";
import { createOptionStore } from "../../shared/optionstore.js";
import { mountSongCard, cardShown } from "./songcard.js";
import { createCardClock } from "../../shared/cardclock.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
const params = new URLSearchParams(location.search);
// ---- this view's own options (options.js): song card, tubes, wall ----
let storage = null;
try { storage = window.localStorage; } catch { /* unavailable */ }
const opts = createOptionStore(ag, OPTIONS, { view: "neon", params, storage });
// ---- the Settings button on the player bar: a small panel with this view's look ----
// The view's options and the lyric options it follows: web/shared/data/viewoptions.json.
export const QUICK_SETTINGS = viewQuickOptions("neon");
const bar = mountControlBar(ag, { avoidTop: [".nc"] });
{
  const ag = opts.panelClient;   // the client as the panel sees it: with this view's own options too
  mountQuickPanel(ag, { title: "Neon", groups: QUICK_SETTINGS, bar });
}
const STILL = params.get("still") === "1";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) document.documentElement.classList.add("still");
const reduced = () =>
  params.get("motion") === "reduced" || !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches);

const stageEl = document.getElementById("stage");
const washEl = document.getElementById("wash");
const cardEl = document.getElementById("card");
const songCard = mountSongCard(document.body);
// The status line: one short message whenever there is no sign to show, so the wall is never blank
// (shared/lyricstatus.js).
const status = mountStatus(document);

const IN_LEAD_MS = 120;     // new outline starts fading in this long before its line starts
const IN_MS = 180;
const OFF_MS = 200;         // old sign switching off
const FADE_MS = 120;        // reduced motion
const SETTLE_MS = 300;      // current word -> settled brightness after it ends
const SETTLED = 0.75;
const MAX_ROWS = 3;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// The strike as a word lights and the "lively" buzz are in options.js (strikeLevel, buzzLevel).

// Switching off: one flicker, then decay. f = ms since the sign started going out.
function offEnv(f) {
  if (f <= 0) return 1;
  if (f >= OFF_MS) return 0;
  if (f < 35) return 0.45;
  if (f < 65) return 0.9;
  return 0.9 * (1 - (f - 65) / (OFF_MS - 65));
}

const smooth = (x) => { const c = clamp01(x); return c * c * (3 - 2 * c); };

// ---------- colours ----------
function mixWhite(hex, k) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return hex || "#ffffff";
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * k));
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}
let lastColorKey = "";
function applyColors(track) {
  const acc = accentFor(track, ag.settings);
  const color = acc.color || "#ffffff";
  const pal = (Array.isArray(acc.palette) && acc.palette.length) ? acc.palette : [color, color, color];
  const key = color + "|" + pal.join(",") + "|" + O.neon_colours;
  if (key === lastColorKey) return;
  lastColorKey = key;
  // Row colours: the main colour, the light palette entry, then the dark one lifted so it still glows.
  const c2 = pal[2] || pal[1] || color;
  const c3 = mixWhite(pal[1] || color, 0.3);
  const [k1, k2, k3] = tubeColours(O.neon_colours, [color, c2, c3]);   // Tube colours option
  const root = document.documentElement.style;
  root.setProperty("--c1", k1);
  root.setProperty("--c2", k2);
  root.setProperty("--c3", k3);
}

// ---------- word / line DOM ----------
function makeWord(text, cls) {
  const w = document.createElement("span");
  w.className = "w " + (cls || "");
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = text;
  const lit = document.createElement("span");
  lit.className = "lit";
  for (const c of ["b", "g", "k"]) {
    const s = document.createElement("span");
    s.className = c;
    s.textContent = text;
    lit.appendChild(s);
  }
  w.append(t, lit);
  return { el: w, lit, op: "", width: 0 };
}

const lines = new Map(); // key -> line
// Option values (opts.values) as they stand; see applyOptions.
let O = opts.values;
let reserve = 0;   // px kept free at the top for the song card
function applyOptions(v) {
  O = v;
  const root = document.documentElement;
  root.dataset.glow = v.neon_glow;
  root.dataset.flicker = v.neon_flicker;
  root.dataset.outline = v.neon_outline ? "on" : "off";
  root.dataset.wall = v.neon_wall;
  lastColorKey = "";
  for (const l of lines.values()) l.layoutW = 0;   // the room left for the lyrics may have changed
}
opts.on(applyOptions);
applyOptions(opts.values);
let ts = 1;   // lyrics_text_scale, read when the settings change
ag.on("settings", () => {
  const v = textScale(ag.settings, "neon");
  if (v === ts) return;
  ts = v;
  for (const l of lines.values()) l.layoutW = 0;   // lay every line out again at the new size
});
// lyrics_font: loaded first, then switched and every sign measured again at once (no jump).
// lyrics_align: neon.css lines the rows up from <html data-lyrics-align>; "view" = centred.
let fontWanted = "view";
const relayout = () => { for (const l of lines.values()) l.layoutW = 0; cardW = 0; songCard.refit(); };
ag.on("settings", () => {
  document.documentElement.dataset.lyricsAlign = lyricsAlign(ag.settings);
  document.documentElement.toggleAttribute("data-full-line", fullLine(ag.settings));
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    applyLyricsFontVars(f, document.documentElement.style);
    relayout();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", relayout);

function makeLine(key, wordTexts, index) {
  const el = document.createElement("div");
  el.className = "sign";
  const words = wordTexts.map((t) => makeWord(t));
  stageEl.appendChild(el);
  const ln = { key, el, words, index, op: "", fs: 0, layoutW: 0, layoutH: 0, reserve: 0, used: true };
  layoutLine(ln);
  return ln;
}

// Choose the largest type size that fits the line in at most MAX_ROWS centred rows, and rebuild the rows.
function layoutLine(ln) {
  const W = window.innerWidth, H0 = window.innerHeight;
  const H = H0 - reserve;   // the song card keeps the top free
  const minDim = Math.min(W, H0);
  ln.reserve = reserve;
  ln.el.style.setProperty("--reserve", reserve.toFixed(1) + "px");
  // Measure every word at a 100 px reference size in one flat, hidden row.
  ln.el.textContent = "";
  const probe = document.createElement("div");
  probe.className = "row";
  probe.style.cssText = "font-size:100px;visibility:hidden;position:absolute;left:0;top:0;";
  for (const w of ln.words) { w.el.className = "w"; probe.appendChild(w.el); }
  ln.el.appendChild(probe);
  for (const w of ln.words) w.width = w.el.offsetWidth || 1;
  ln.el.textContent = "";

  const maxW = W * 0.9;
  const gap = 0.3;
  const maxFs = minDim * 0.19;
  const fitFrom = (start) => {
    let fs = start, rows = [];
    for (let tries = 0; tries < 60; tries++) {
      rows = [];
      let cur = [], used = 0;
      for (let i = 0; i < ln.words.length; i++) {
        const wpx = (ln.words[i].width * fs) / 100;
        const add = cur.length ? wpx + gap * fs : wpx;
        if (cur.length && used + add > maxW) { rows.push(cur); cur = []; used = 0; }
        used += cur.length ? wpx + gap * fs : wpx;
        cur.push(i);
      }
      if (cur.length) rows.push(cur);
      const widest = Math.max(...rows.map((r) => r.reduce((a, i, k) => a + (ln.words[i].width * fs) / 100 + (k ? gap * fs : 0), 0)));
      const tall = rows.length * fs * 1.22;
      if (rows.length <= MAX_ROWS && widest <= maxW && tall <= H * 0.7) break;
      fs *= 0.94;
    }
    return { fs, rows };
  };
  // The text-size setting scales the size the line would have had, then it is fitted again.
  let { fs, rows } = fitFrom(maxFs);
  if (ts !== 1) ({ fs, rows } = fitFrom(ts < 1 ? fs * ts : maxFs * ts));
  ln.fs = fs;
  ln.el.style.fontSize = fs.toFixed(2) + "px";
  rows.forEach((r, ri) => {
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    for (const i of r) {
      ln.words[i].el.className = "w r" + (ri % 3);
      ln.words[i].waiting = undefined;   // the class went with the old name
      rowEl.appendChild(ln.words[i].el);
    }
    ln.el.appendChild(rowEl);
  });
  ln.layoutW = W;
  ln.layoutH = H0;
}

function setOpacity(obj, key, v) {
  const s = v <= 0.001 ? "0" : v >= 0.999 ? "1" : v.toFixed(3);
  if (s !== obj[key]) {
    obj[key] = s;
    return true;
  }
  return false;
}

// Draw one line at pos. Returns the average lit level (0..1), weighted by its envelope, for the wall wash.
function drawLine(ln, timings, pos, env, red) {
  if (ln.layoutW !== window.innerWidth || ln.layoutH !== window.innerHeight || ln.reserve !== reserve) layoutLine(ln);
  if (setOpacity(ln, "op", env)) ln.el.style.opacity = ln.op;
  let sum = 0;
  for (let i = 0; i < timings.length; i++) {
    const t = timings[i];
    const e = pos - t.start_ms;
    const settle = smooth((pos - t.end_ms) / SETTLE_MS);
    const base = 1 - (1 - SETTLED) * settle;
    let level = (red ? clamp01(e / FADE_MS) : strikeLevel(e, O.neon_flicker)) * base;
    // "Lively": a lit, settled word buzzes now and then
    if (!red && !STILL && O.neon_flicker === "lively" && pos > t.end_ms) level *= buzzLevel(pos, ln.index * 31 + i);
    const w = ln.words[i];
    if (setOpacity(w, "op", level)) w.lit.style.opacity = w.op;
    const waiting = e < (red || O.neon_flicker === "off" ? FADE_MS / 2 : 0);   // a fade hands over halfway
    if (w.waiting !== waiting) { w.waiting = waiting; w.el.classList.toggle("waiting", waiting); }
    sum += level;
  }
  return timings.length ? (sum / timings.length) * env : 0;
}

// ---------- non-synced card ----------
let cardKey = "", cardW = 0, cardH = 0;
const cardWords = new Map();   // card line element -> its words

// Fill a card line; each entry is one word, as one or more pieces (a long word split to wrap).
function fillCardLine(d, words) {
  d.textContent = "";
  for (const pieces of words) {
    pieces.forEach((pc, k) => {
      const w = makeWord(pc).el;
      if (k > 0) w.classList.add("cont");
      if (k < pieces.length - 1) w.classList.add("brk");
      if (k > 0) d.appendChild(document.createTextNode("\u200b"));   // lets the pieces wrap, takes no room
      d.appendChild(w);
    });
    d.appendChild(document.createTextNode(" "));
  }
  for (const l of d.querySelectorAll(".lit")) l.style.opacity = "0.9";
}
const outerW = (w) => {
  const cs = getComputedStyle(w);
  return w.offsetWidth + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
};
const widestWord = (d) => Math.max(0, ...[...d.querySelectorAll(":scope > .w")].map(outerW));

// Make each card line fit: shrink it to its widest word, break very long words, then keep it short enough.
function fitCard() {
  const W = window.innerWidth, H = window.innerHeight;
  cardW = W; cardH = H;
  const boxW = cardEl.clientWidth;
  for (const d of cardEl.children) {
    const words = cardWords.get(d) || [];
    d.style.fontSize = "";
    fillCardLine(d, words.map((wd) => [wd]));
    const base = parseFloat(getComputedStyle(d).fontSize) || 0;
    let fs = cardFontSize(base, widestWord(d), boxW);
    if (fs < base * MIN_SCALE) {
      fs = base * MIN_SCALE;
      d.style.fontSize = fs.toFixed(2) + "px";
      const ws = [...d.querySelectorAll(":scope > .w")];
      fillCardLine(d, words.map((wd, i) => splitLongWord(wd, outerW(ws[i]), boxW)));
      fs = cardFontSize(fs, widestWord(d), boxW);
    }
    if (fs !== base) d.style.fontSize = fs.toFixed(2) + "px";
    // a title of many words wraps onto many rows: keep it within about half the screen
    const maxH = H * (d.classList.contains("ct") ? 0.5 : 0.2);
    for (let tries = 0; tries < 40 && d.offsetHeight > maxH; tries++) {
      fs *= 0.94;
      d.style.fontSize = fs.toFixed(2) + "px";
    }
  }
}
window.addEventListener("resize", () => { cardW = 0; songCard.refit(); });

function showCard(track, on) {
  if (on && track) {
    const key = track.title + "\n" + track.artist;
    if (key !== cardKey) {
      cardKey = key;
      cardW = 0;
      cardEl.textContent = "";
      cardWords.clear();
      for (const [cls, text] of [["ct", track.title || ""], ["ca", track.artist || ""]]) {
        const d = document.createElement("div");
        d.className = cls;
        cardWords.set(d, splitWords(text));
        cardEl.appendChild(d);
      }
    }
    if (cardW !== window.innerWidth || cardH !== window.innerHeight) fitCard();
  }
  cardEl.classList.toggle("on", on);
}

// ---------- frame loop ----------
const washState = { op: "" };
let washV = 0, lastNow = 0;
const cardClock = createCardClock();
let cardSince = 0, redShown = null;

// What there is to read, and what to say when there is nothing: worked out when the song, its
// lyrics or the connection change, not once a frame.
let seenTrack = null, seenLyrics = null, seenConnected = null;
let linesNow = null;
let linesId = "";   // which words these are, for the sign cache (shared/lyricstatus.js lyricsId)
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
  applyColors(track);
  const red0 = reduced();
  if (red0 !== redShown) { redShown = red0; document.documentElement.classList.toggle("reduced", red0); }
  // Room for the song card whenever it is not off, so the lyrics never jump when it hides.
  const want = O.neon_card === "off" ? 0 : Math.round(Math.min(window.innerWidth, window.innerHeight) * 0.15);
  if (want !== reserve) reserve = want;

  readSource();
  const reading = !!linesNow;
  for (const l of lines.values()) l.used = false;
  let lit = 0;
  let drawn = false;   // a sign of this song is on screen (its outline alone is enough)

  if (reading) {
    const ls = linesNow;
    const pos = ag.livePositionMs();
    const red = reduced();
    const t = timingAt(ls, pos);
    const inMs = red ? FADE_MS : IN_MS;
    const offMs = red ? FADE_MS : OFF_MS;
    const lead = red ? 60 : IN_LEAD_MS;

    // When the next line follows straight on, the old sign starts going out as the new outline comes in.
    const offStart = (k) => {
      const nx = ls[k + 1];
      if (nx && nx.text.trim() && nx.start_ms - ls[k].end_ms < 100) return nx.start_ms - lead;
      return ls[k].end_ms;
    };

    const lo = Math.max(0, t.lineIndex - 1), hi = Math.min(ls.length - 1, Math.max(t.lineIndex, -1) + 1);
    for (let k = lo; k <= hi; k++) {
      const line = ls[k];
      if (!line.text.trim()) continue;
      const inP = clamp01((pos - (line.start_ms - lead)) / inMs);
      if (inP <= 0) continue;
      const f = pos - offStart(k);
      let off;
      if (red) off = 1 - clamp01(f / offMs);
      else off = offEnv(f);
      if (f >= offMs || off <= 0) continue;
      const env = (red ? inP : smooth(inP)) * off;
      // The signs are kept per song AND per lyrics message: a plain lyric upgraded to a synced one
      // for the same song gives its lines new word timing, so they must not reuse the old signs.
      const key = linesId + "|" + k;
      let ln = lines.get(key);
      if (!ln) {
        ln = makeLine(key, wordTimings(line).map((w) => w.text), k);
        ln.timings = wordTimings(line);
        lines.set(key, ln);
      }
      ln.used = true;
      // The sign is on screen from its first flicker of an outline: that is what the dots must not
      // be drawn over, so the test is the sign's own opacity, not how many tubes are lit yet.
      if (env > 0.001) drawn = true;
      lit = Math.max(lit, drawLine(ln, ln.timings, pos, env, red));
    }
  }
  for (const [key, l] of lines) {
    if (!l.used) { l.el.remove(); lines.delete(key); }
  }

  // Wall wash: strength follows how many tubes are lit, with a very slow hum when not frozen.
  // It eases toward that level (about 90 ms), so the wall never snaps dark when a sign goes out.
  const hum = STILL ? 0 : 0.04 * Math.sin(performance.now() / 1900);
  const target = lit > 0 ? 0.12 + 0.5 * lit + hum * lit : 0;
  const dt = lastNow ? Math.min(200, now - lastNow) : 1000;
  lastNow = now;
  washV = STILL ? target : washV + (target - washV) * (1 - Math.exp(-dt / 90));
  if (washV < 0.002) washV = 0;
  if (setOpacity(washState, "op", Math.min(1, washV))) washEl.style.opacity = washState.op;

  showCard(track, !!track && !reading);
  // The status line, so the wall is never blank: what there is to say, or the dots of a gap
  // between two signs. The dots stand there exactly while no sign is on the wall - before the song's
  // first one, in a gap, and in the moment before the next sign's outline flickers on - and never
  // over one that is: an outline coming in is already the next line.
  const blank = reading && !drawn;
  status.set(statusAt(statusNow, { reading, blank }));

  // The song card at the top (Song card options), timed from when this song appeared.
  // "At start" counts from when timed lyrics first show for this song (they may come late).
  const tid = track && reading ? track.id : null;
  if (tid) cardSince = cardClock.at(tid, ag.positionMs(), now);  // a new song, or this one again
  songCard.update(track, {
    shown: cardShown(O.neon_card, STILL ? 0 : now - cardSince, reading, !!track),
    frame: "tube", place: O.neon_card_place,   // the retired Card frame: always the tube
  });
}
startVisibleLoop(frame);

window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// ---- background behind the view (settings.neon_background: black, art or color) ----
import { mountBackdrop } from "../../shared/backdrop.js";
const backLayer = mountBackdrop(ag, "neon", { reduced: reduced, stepped: true });
