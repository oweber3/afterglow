import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { currentLine, wordTimings } from "../../shared/timing.js";
import { statusWords, timedLines } from "../../shared/lyricstatus.js";
import { frameGate, followQuality } from "../../shared/framecap.js";
import { effectScale, renderQuality } from "../../shared/quality.js";
import { findPlace, ready as placesReady } from "../../shared/places.js";
import { spring, clamp01 } from "./spring.js";
import * as M from "./motion.js";
import { createBackground } from "./background.js";
import { createArtGate } from "./artgate.js";
import * as P from "./placecard.js";
import { planMoments, momentLabels } from "./mapwords.js";
import { pickOption, staleKeys, nextHeader, HEADER_VALUES, BG_VALUES, readOptions, visibleCount, bounceScale, tint, themeColors, sidePlan, stampPlan, songSeed, appearsEarly, backingBubble, READ_MS } from "./options.js";
import { textScale, accentFor, placeCardOn, mapMomentsOn, lyricsFont, fullLine, AHEAD_OPACITY } from "../../shared/prefs.js";
import { fontStyle, CLOCK_FONT_DEFAULT, SONG_FONT_DEFAULT, applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";

autoHideCursor();

const portrait = () => innerHeight > innerWidth;
let opts = null;   // look options (options.js), read when the settings change
const maxVisible = () => visibleCount(portrait());   // bubbles on screen, newest included
const RANK_OPACITY = [1, 0.72, 0.46, 0.22];

const $ = (id) => document.getElementById(id);
const body = document.body;
const stack = $("stack");
const caption = $("caption");
const toast = $("toast");

// Lock screen mode (?wallpaper=1): Bubbles draws the glow itself, in its own frame loop below.
const ag = createClient({ wallpaperGlow: "manual" });
const qs = new URLSearchParams(location.search);
const WALLPAPER = qs.get("wallpaper") === "1";
const wallpaperGlow = ag.wallpaperGlow;
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("bubbles"); // web/shared/data/viewoptions.json
const quickPanel = WALLPAPER ? null : mountQuickPanel(ag, { title: "Bubbles", groups: QUICK_SETTINGS, bar: mountControlBar(ag, { avoidTop: ["#head"] }) });
// greyed out and not clickable while the place card is off (the panel itself has no such rule)
function syncMapMomentsRow() {
  const input = quickPanel?.panel?.querySelector('input[id$="-bubbles_map_moments"]');
  if (!input) return;
  const off = !placeCardOn(ag.settings);
  input.disabled = off;
  const row = input.closest(".ag-qp-row");
  if (row) { row.style.opacity = off ? "0.45" : ""; row.setAttribute("aria-disabled", String(off)); }
}
syncMapMomentsRow();
ag.on("settings", syncMapMomentsRow);

// ---- motion settings -----------------------------------------------------------
const STILL = qs.has("still") && qs.get("still") !== "0";
if (STILL) document.documentElement.classList.add("still");
const mq = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => ag.settings.reduced_motion === true || mq.matches || qs.get("motion") === "reduced";
const FADE_MS = M.FADE_MS;
const REDUCED_CSS = () => document.documentElement.classList.toggle("reduced", reduced());

// ---- header and background options: from the settings window (URL overrides) ------
// A click on the header shows the next option at once (headerClicked) and saves it like the
// settings window does. The backend answers every set_settings with a `settings` message (the
// saved value, or the old one if saving failed), and that answer wins. After a click the URL
// parameter (a testing override) no longer applies.
let headerClicked = null;
let urlHeader = qs.get("header");
const headerOpt = {
  get: () => WALLPAPER ? "none" : pickOption(HEADER_VALUES, headerClicked ? null : urlHeader, headerClicked || (ag.settings && ag.settings.bubbles_header)),
};
if (WALLPAPER) $("head").style.display = "none";
else $("head").addEventListener("click", () => {
  const next = nextHeader(headerOpt.get());
  headerClicked = next;
  urlHeader = null;
  ag.setSettings({ bubbles_header: next });   // not connected: shown here until the next `settings`
  updateHeader();
});
ag.on("settings", () => { headerClicked = null; });
const bgOpt = { get: () => pickOption(BG_VALUES, qs.get("bg"), ag.settings && ag.settings.bubbles_background) };
// an earlier version stored a per-monitor choice here; it must not linger
try {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
  for (const k of staleKeys(keys)) localStorage.removeItem(k);
} catch { /* storage unavailable */ }

// ---- font styles: the clock and the song header (?clockfont= / ?songfont= override, for testing) ----
function setFonts() {
  $("hClock").dataset.font = fontStyle(ag.settings, "bubbles_clock_font", CLOCK_FONT_DEFAULT, qs.get("clockfont"));
  const song = fontStyle(ag.settings, "bubbles_song_font", SONG_FONT_DEFAULT, qs.get("songfont"));
  $("hSong").dataset.font = song;
  $("cSong").dataset.font = song;
}
setFonts();
ag.on("settings", setFonts);

// ---- lyric font (lyrics_font; Bubbles keeps its own alignment: lyrics_align is not for it) ----
// The font is loaded first, then switched and every bubble measured again at once (no jump).
let lyricsFontWanted = "view";
ag.on("settings", () => {
  const f = lyricsFont(ag.settings);
  if (f === lyricsFontWanted) return;
  lyricsFontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (lyricsFontWanted !== f) return;
    applyLyricsFontVars(f, document.documentElement.style);
    measureAll();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", () => measureAll());

// ---- look settings: text size, accent colour, place card (read when the settings change) ----
const accentColor = () => accentFor(ag.track, ag.settings).color;
let ts = 1, cardsOn = true, momentsOn = true, accentSeen = "";
ag.on("settings", () => {
  const v = textScale(ag.settings, "bubbles");
  if (v !== ts) {
    ts = v;
    document.documentElement.style.setProperty("--ts", String(ts));
    measureAll();   // bubbles are taller or shorter now; the layout follows the new heights
  }
  const c = placeCardOn(ag.settings);
  if (c !== cardsOn) { cardsOn = c; lastTrackKey = ""; }   // the thread is built again, with or without cards
  const mm = mapMomentsOn(ag.settings);
  if (mm !== momentsOn) { momentsOn = mm; if (cardsOn) lastTrackKey = ""; }
  const a = accentColor();
  if (a !== accentSeen) {
    accentSeen = a;
    for (const it of items.values()) setRingColor(it);
    shownTrackId = null;   // the header's colour follows
  }
});

// ---- header -------------------------------------------------------------------
let shownTrackId = null, shownMode = "", clockKey = "";
// Lock-screen clock: "Sun Nov 29" small on top, "12:16" large under it (no seconds, no
// AM/PM; 12- or 24-hour as the system locale says).
const STILL_TIME = new Date(2026, 10, 29, 10, 9);   // Sun Nov 29, 10:09
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const fmtDate = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
export function clockText(d, ft = fmtTime, fd = fmtDate) {
  const time = ft.formatToParts(d).filter((p) => p.type !== "dayPeriod").map((p) => p.value).join("").trim();
  const date = fd.formatToParts(d).filter((p) => p.type !== "literal").map((p) => p.value.replace(/\.$/, "")).join(" ");
  return { time, date };
}
function updateClock() {
  const d = STILL ? STILL_TIME : new Date();
  const k = STILL ? "still" : String(Math.floor(d.getTime() / 60000));
  if (k === clockKey) return;
  clockKey = k;
  const c = clockText(d);
  $("cTime").textContent = c.time;
  $("cDate").textContent = c.date;
}
// The header cover: the old cover goes the moment the track changes (the circle shows the
// song's colour), and the new one fades in once it has loaded, if it is still the current one.
const avatarGate = createArtGate();
function showAvatar(t) {
  const el = $("avatar"), im = $("avatarImg");
  const col = (t.palette && t.palette[0]) || t.color || "";
  el.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(col) ? col : "";
  const key = t.id + "|" + (t.art_url || "");
  if (key === avatarGate.key) return;   // only the title or artist text changed
  im.classList.remove("on");
  im.style.backgroundImage = "none";
  avatarGate.request(key, t.art_url, (url) => {
    im.style.backgroundImage = `url("${url}")`;
    im.classList.add("on");
  });
}
function updateHeader() {
  const t = ag.track;
  const mode = headerOpt.get();
  const id = t ? t.id + "|" + (t.art_url || "") + "|" + t.title + "|" + t.artist + "|" + (t.album || "") : null;
  if (id !== shownTrackId) {
    shownTrackId = id;
    if (t) {
      const was = $("title").textContent;
      $("title").textContent = t.title || "";
      $("artist").textContent = t.artist || "";
      $("album").textContent = t.album || "";
      // a new song: its name fades in (no movement, so reduced motion keeps it)
      if (was && was !== $("title").textContent && !STILL) $("who").animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduced() ? 120 : 320, easing: "ease-out" });
      showAvatar(t);
      applyTheme();
      $("cSong").textContent = [t.title, t.artist].filter(Boolean).join(" · ");
      const ac = accentColor();
      $("head").style.setProperty("--tc", /^#[0-9a-f]{6}$/i.test(ac || "") ? ac : "#ffffff");
    }
    shownMode = "";
  }
  if (mode === "clock" || mode === "both") updateClock();
  const k = mode + "|" + !!t;
  if (k === shownMode) return;
  shownMode = k;
  $("hSong").classList.toggle("on", mode === "song" && !!t);
  $("hClock").classList.toggle("on", mode === "clock" || mode === "both");
  $("cSong").classList.toggle("on", mode === "both" && !!t);
}

// ---- background ---------------------------------------------------------------
const background = createBackground($("bg"), { still: STILL });
let backgroundScale;
const syncBackgroundScale = () => { backgroundScale = effectScale(renderQuality(ag.settings)); };
ag.on("settings", syncBackgroundScale);
window.addEventListener("resize", syncBackgroundScale);
syncBackgroundScale();
let bgShown = "";
let beatT = -1e9;
// lyric positions of recent beats and level jumps: they boost a ring, never start one
let accents = M.accentLog();
let accentTrack = null;
let prevLevel = 0;
ag.on("track", () => {
  const id = ag.track?.id ?? null;
  if (id === accentTrack) return; // art refresh
  accentTrack = id;
  accents = M.accentLog();
  prevLevel = 0;
  beatT = -1e9;
});
ag.on("karaoke", () => { accents.clear(); });
ag.on("audio", () => {
  if (accentTrack == null || ag.playback?.track_id !== accentTrack) return;
  const a = ag.audio;
  if (!a) return;
  const jump = (a.level || 0) - prevLevel > 0.18;
  prevLevel = a.level || 0;
  if (a.beat) beatT = performance.now();
  if ((a.beat || jump) && ag.playback && ag.playback.playing) {
    accents.add(ag.audiblePositionMs() + ag.lyricsOffsetMs); // where the music is (no built-in lead)
  }
});

// ---- lyric metadata (cached per lines array and side rule) -------------------
let metaFor = null;
let metaKey = "";
let meta = { real: [], side: new Map(), stamp: new Set(), duet: false };
// Who sits on which side, and where the time stamps go (options.js: sidePlan, stampPlan).
// A duet whose "Singers on their own sides" is off is laid out exactly as if it were not one:
// normal sides, no duet colour or outline.
function metaOf(lines) {
  const duet = !!(opts && opts.duet) && ag.lyrics?.duet === true;
  const seed = songSeed(ag.track ? ag.track.id : "");
  const key = [duet, !!(opts && opts.pause), seed].join("|");
  if (metaFor === lines && metaKey === key) return meta;
  metaFor = lines;
  metaKey = key;
  const real = [];
  lines.forEach((l, i) => { if (l.text && l.text.trim()) real.push(i); });
  const sung = real.map((i) => lines[i]);
  const sides = sidePlan(sung, { duet, pauseSides: !!(opts && opts.pause), seed });
  const stamps = stampPlan(sung);
  const side = new Map();
  const stamp = new Set();
  real.forEach((i, k) => { side.set(i, sides[k]); if (stamps[k]) stamp.add(i); });
  meta = { real, side, stamp, duet };
  return meta;
}

// The time stamp over a bubble ("Today 21:04"), in the reader's own clock format, like the
// header clock's. The time is the wall clock when that point is reached (a still picture uses
// the clock's fixed time), kept per line so a bubble that scrolls away and back keeps its own.
const STAMP_DAY = "Today";
let stampFor = null;
const stampAt = new Map();
function stampTimeOf(idx, lines) {
  if (stampFor !== lines) { stampFor = lines; stampAt.clear(); }
  let when = stampAt.get(idx);
  if (!when) {
    when = STILL ? STILL_TIME : new Date();
    stampAt.set(idx, when);
  }
  return fmtTime.format(when);
}

// Which lines get a map card (cached per lines array and settings): line index ->
// {place} (a real place: always) or {moment} (a journey or mood map: a few, spaced out).
let planFor = null, planKey = "", cardPlan = new Map();
function cardPlanOf(lines) {
  const key = cardsOn + "|" + momentsOn;
  if (planFor === lines && planKey === key) return cardPlan;
  planFor = lines; planKey = key; cardPlan = new Map();
  if (!cardsOn) return cardPlan;
  const m = metaOf(lines);
  const texts = m.real.map((i) => lines[i].text);
  const places = texts.map((t) => findPlace(t));
  places.forEach((p, k) => { if (p) cardPlan.set(m.real[k], { place: p }); });
  if (momentsOn) for (const [k, mo] of planMoments(texts, places.map(Boolean))) cardPlan.set(m.real[k], { moment: mo });
  return cardPlan;
}

// ---- state -> wanted items --------------------------------------------------
// The lines of the song on screen: timed, or plain lyrics laid out on an even share of it, as in
// every look (shared/lyricstatus.js). Kept until the song or its lyrics message changes: the plain
// timeline is built anew on each call, and the caches below compare it by identity.
let srcTrack, srcLyrics, srcLines = null;
function sourceLines() {
  if (ag.track === srcTrack && ag.lyrics === srcLyrics) return srcLines;
  srcTrack = ag.track;
  srcLyrics = ag.lyrics;
  srcLines = timedLines(ag.track, ag.lyrics, ag.syncedLines);
  return srcLines;
}

// Pure function of the position and of those lines. Returns {wanted: [{key, kind, idx, side}]
// newest first, caption, current}.
function computeWanted(pos, lines = sourceLines()) {
  const t = ag.track;
  if (!t) return { wanted: [], caption: statusWords("idle", ag.connected), synced: false };
  const ly = ag.lyrics;
  if (!lines) {
    const kind = !ly || ly.track_id !== t.id || ly.status === "loading" ? "loading" : ly.status;
    // The other side is typing while the lyrics are on their way; the caption says so in the
    // shared wording, and why when there are none at all.
    const typing = kind === "loading" ? [{ key: "dots", kind: "dots", side: 0 }] : [];
    return { wanted: typing, caption: statusWords(kind, ag.connected), synced: false };
  }

  const m = metaOf(lines);
  const cl = currentLine(lines, pos);
  const wanted = [];
  let dotsSide = null, dotsSince = 0;
  if (cl.index < 0) {   // intro: the other side is typing until the first line arrives
    // However near that line is: a song that opens a second in is still a song with nothing to
    // read yet, and the dots are what stands there (a thread with no message on it is blank).
    const first = m.real[0];
    if (first !== undefined && pos >= 0) dotsSide = m.side.get(first);
  } else if (cl.gap && pos < cl.line.end_ms) {
    const next = m.real.find((i) => i > cl.index);
    if (next !== undefined) dotsSide = m.side.get(next);
    dotsSince = cl.line.start_ms;   // the other side started typing as the gap line began
  }
  if (dotsSide !== null) wanted.push({ key: "dots", kind: "dots", side: dotsSide, duet: m.duet, since: dotsSince });

  // Include an early backing vocal even when its main words have yet to start (only while
  // backing vocals are on: off, the line behaves as if it had none).
  const backing = !!(opts && opts.backing);
  for (let k = m.real.length - 1; k >= 0 && wanted.length < maxVisible(); k--) {
    const i = m.real[k];
    if (i > cl.index && !appearsEarly(lines[i], pos, backing)) continue;
    wanted.push({ key: "l" + i, kind: "line", idx: i, side: m.side.get(i), duet: m.duet, stamped: m.stamp.has(i) });
  }
  return { wanted, caption: "", current: cl.gap ? -1 : cl.index, synced: true };
}

// Times at which the thread changes (a line or dots arrive), cached per lines array.
let stepsFor = null, stepsKey = "", steps = [];
function stepsOfLines(lines) {
  const key = maxVisible() + "|" + (opts && opts.backing ? 1 : 0);
  if (stepsFor === lines && stepsKey === key) return steps;
  stepsFor = lines; stepsKey = key;
  const sig = (p) => computeWanted(p, lines).wanted.map((w) => w.key).join();
  const cand = [0];
  for (const line of lines) {
    cand.push(line.start_ms);
    if (opts && opts.backing && line.bg?.start_ms < line.start_ms) cand.push(line.bg.start_ms);
  }
  cand.sort((a, b) => a - b);
  const times = [];
  for (const T of cand) if ((!times.length || times[times.length - 1] !== T) && sig(T) !== sig(T - 1)) times.push(T);
  steps = M.stepsOf(times);
  return steps;
}

// ---- items ------------------------------------------------------------------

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

function ringColorFor(it) {
  return it.side ? (it.duet ? duetRing : meRing) : tint(accentColor(), 0.75);
}
function setRingColor(it) {
  if (it.kind !== "line") return;
  const c = ringColorFor(it);
  for (const r of it.rings) r.el.style.setProperty("--rc", c);
}

function makeItem(w, lines) {
  const el = document.createElement("div");
  el.className = `item s${w.side}`;
  if (w.duet && w.side === 1) el.classList.add("duet-sent");
  const item = {
    key: w.key, kind: w.kind, idx: w.idx, side: w.side, duet: w.duet,
    el, h: 0, bw: 0, bh: 0, born: performance.now(),
    bubEl: null, wordEls: [], wt: null, cardEl: null, rings: [], hl: null,
    stamp: null, receipt: null, winOn: false,
    lastT: "", lastO: "", lastS: "", lastW: "", lastC: "", lastF: "", lastB: "", lastH: "", lastRec: "", lastStamp: "", lastClip: "",
  };
  if (w.kind === "dots") {
    const b = document.createElement("div");
    b.className = "bubble dots";
    b.innerHTML = "<i></i><i></i><i></i>";
    el.appendChild(b);
    item.bubEl = b;
  } else {
    const line = lines[w.idx];
    if (w.duet && line.singer === 0) el.classList.add("duet-group");
    // The time stamp: over the bubble, centred on the column, and it scrolls with the thread.
    if (w.stamped && opts && opts.stamp) {
      const stamp = document.createElement("div");
      stamp.className = "stamp";
      const day = document.createElement("b");
      day.textContent = STAMP_DAY;
      stamp.append(day, " " + stampTimeOf(w.idx, lines));
      el.appendChild(stamp);
      item.stamp = stamp;
    }
    const text = line.text;
    const plan = cardPlanOf(lines).get(w.idx);
    if (plan) item.place = makePlaceCard(item, plan, text);
    const b = document.createElement("div");
    b.className = "bubble";
    const hl = document.createElement("b");
    hl.className = "hl";
    b.appendChild(hl);
    item.hl = hl;
    for (let r = 0; r < 2; r++) {
      const ring = document.createElement("b");
      ring.className = "ring";
      ring.style.setProperty("--rc", ringColorFor(item));
      b.appendChild(ring);
      item.rings.push({ el: ring, last: "", id: null });
    }
    const wt = wordTimings(line);
    item.wordEls = appendWords(b, text, wt);
    el.appendChild(b);
    if (backingBubble(line, opts && opts.backing)) {
      const bg = document.createElement("div");
      bg.className = "bubble background-vocal";
      const words = wordTimings(line.bg); // same lead as the main words
      const wordEls = appendWords(bg, line.bg.text, words);
      el.appendChild(bg);
      item.background = { ...line.bg, words, el: bg, wordEls };
    }
    item.bubEl = b;
    item.wt = wt;
    item.real = Array.isArray(line.words) && line.words.length > 0;
    item.ringFor = -1;
    item.start = line.start_ms;
    item.end = line.end_ms;
    const last = wt[wt.length - 1];
    item.sungEnd = Math.min(line.sung_end_ms || (last ? last.end_ms : line.end_ms), line.end_ms);
    const pc = item.place;
    if (pc && pc.moment) {
      // the dot travels while the line is sung; a journey's pin lands as the dot arrives, a
      // mood's pin drops on its word like a real place (a road's no later than the arrival)
      const tw = P.travelWindow(wt, line.start_ms, item.sungEnd);
      pc.t0 = tw.t0; pc.t1 = tw.t1;
      const onWord = P.pinDropMs(wt, pc.moment.matched, line.start_ms, item.sungEnd);
      const kind = pc.moment.kind;
      pc.dropT = kind === "journey" ? tw.t1 - P.FALL_MS : kind === "road" ? Math.min(onWord, tw.t1 - P.FALL_MS) : onWord;
    } else if (pc) pc.dropT = P.pinDropMs(wt, pc.data.matched, line.start_ms, item.sungEnd);
  }
  // The tail belongs to the moving bubble, including the typing indicator.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "tail");
  svg.setAttribute("viewBox", w.side ? "-4.5 -1.8 4.5 3.1" : "0 -1.8 4.5 3.1");
  const path = document.createElementNS(svg.namespaceURI, "path");
  const veil = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("class", "shape");
  veil.setAttribute("class", "veil");
  svg.append(path, veil);
  item.bubEl.appendChild(svg);
  item.tail = path; item.tailVeil = veil; item.lastTail = -1;
  // Delivered / Read under a sent bubble: added last, so a ring leaving the bubble passes
  // behind it; only the newest sent bubble shows its own (drawReceipt).
  if (w.kind === "line" && w.side === 1) {
    const receipt = document.createElement("div");
    receipt.className = "receipt";
    el.appendChild(receipt);
    item.receipt = receipt;
  }
  stack.appendChild(el);
  measure(item);
  return item;
}

function appendWords(bubble, text, timings) {
  const words = [];
  const groups = wordGroups(text, timings);
  groups.forEach((group, index) => {
    let host = bubble;
    if (group.length > 1) {   // syllables of one word: unbreakable, no gap between them
      host = document.createElement("span");
      host.style.cssText = "display:inline-block;white-space:nowrap";
      bubble.appendChild(host);
    }
    for (const entry of group) {
      const word = document.createElement("span");
      word.className = "w";
      word.textContent = entry.text;
      host.appendChild(word);
      words[entry.ti] = word;
    }
    if (index < groups.length - 1) bubble.appendChild(document.createTextNode(" "));
  });
  return words;
}

function measure(it) {
  const bg = it.background;
  if (bg) {
    bg.el.style.maxHeight = "";
    const full = bg.el.offsetHeight;
    const height = M.backingHeight(threadRoom(), full);
    bg.el.style.maxHeight = height + "px";
    bg.rows = full > height ? bg.wordEls.map(x => x.offsetTop) : null;
    bg.height = height;
    bg.scroll = 0;
    bg.el.scrollTop = 0;
  }
  it.h = it.el.offsetHeight;
  it.bw = it.bubEl.offsetWidth;
  it.bh = it.bubEl.offsetHeight;
  it.em = parseFloat(getComputedStyle(it.bubEl).fontSize) || unit * 4;
  if (it.wordEls.length) {
    it.ww = it.wordEls.map((x) => x.offsetWidth);
    it.rows = it.wordEls.map((x) => x.offsetTop);
  }
  it.lastW = "";
  for (const r of it.rings) r.last = "";
  if (it.place) layoutPlace(it.place);
}
function measureAll() {
  unit = Math.min(innerWidth, innerHeight) / 100;
  for (const it of items.values()) measure(it);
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

// The thread's own top fade is `--u` * FADE_VMIN tall (bubbles.css, .chat's mask-image): a lyric
// drawn into it is dimmed and then gone. So the thread's usable room stops below it, and a bubble
// taller than that shows a window of itself (motion.js bubbleWindow) rather than losing its first
// rows. Half the thread at most, so the fade can never leave a thread with no room at all.
const FADE_VMIN = 5.4;
function threadRoom() {
  return Math.max(0, stack.clientHeight - Math.min(FADE_VMIN * unit, stack.clientHeight * 0.5));
}

// Resting layout of the items that fit: key -> {y (px, negative = up), op, rank, kind, fit}
function layoutOf(wanted, room) {
  const gap = unit * 1.2;
  const nMax = maxVisible();
  const out = new Map();
  const keys = wanted.map((w) => w.key);
  const heights = wanted.map((w) => (items.get(w.key) || { h: 0 }).h);
  for (const { key, rank, y, fit } of M.threadLayout(keys, heights, room, gap)) {
    const op = rankOpacity(rank, nMax);
    // over album art, see-through bubbles lose their contrast: fade older ones less
    out.set(key, { y, op: bgShown !== "black" ? 0.5 + 0.5 * op : op, rank, kind: wanted[rank].kind, fit });
  }
  return out;
}

// ---- per-frame drawing (everything lyric-driven is a function of pos) -----------
function drawStack(S, pos, lines, now, rd) {
  // the thread: base layout plus the springs of every change still settling
  let tr;
  const keep = new Set();
  const room = threadRoom();
  if (S.synced) {
    const st = stepsOfLines(lines);
    let K = -1;
    while (K + 1 < st.length && st[K + 1].s <= pos) K++;
    let j = K + 1;
    while (j > 0 && pos - st[j - 1].s < M.SETTLE_MS) j--;
    const baseW = j > 0 ? computeWanted(st[j - 1].T).wanted : (st.length ? computeWanted(st[0].T - 1).wanted : S.wanted);
    const stepW = [];
    for (let k = j; k <= K; k++) stepW.push(computeWanted(st[k].T).wanted);
    ensure(baseW, lines);
    for (const w of stepW) ensure(w, lines);
    for (const w of baseW) keep.add(w.key);
    for (const ws of stepW) for (const w of ws) keep.add(w.key);
    const active = [];
    for (let k = j; k <= K; k++) active.push({ T: st[k].T, s: st[k].s, L: layoutOf(stepW[k - j], room) });
    tr = M.blendStack(pos, layoutOf(baseW, room), active, rd);
  } else {
    // loading dots: no lyric time, they rise in by wall clock
    ensure(S.wanted, lines);
    tr = new Map();
    for (const [k, v] of layoutOf(S.wanted, room)) {
      keep.add(k);
      tr.set(k, { y: v.y, op: v.op, fit: v.fit, enterT: null, wall: true, gone: false });
    }
  }

  const activeKey = S.current >= 0 ? "l" + S.current : null;
  const rec = receiptOf(S.wanted);
  for (const [key, it] of items) {
    const t = tr.get(key);
    if (!t || (t.gone && pos - t.exitAt > (t.morph ? M.SETTLE_MS : (rd ? FADE_MS : M.EXIT_MS) + 20))) {
      if (keep.has(key)) { hide(it); continue; }
      it.el.remove(); items.delete(key); continue;
    }
    let y = t.y, op = t.op, sx = 1, sy = 1, blur = 0, cardE = Infinity;
    if (t.wall || t.enterT != null) {
      const e = t.wall ? (STILL ? 1e9 : now - it.born) : pos - t.enterT;
      cardE = e;
      if (t.morph && !t.gone) {        // grows out of the typing dots it replaces
        const from = items.get(t.morph);
        const m = M.morphOf(e, rd);
        if (from) {
          sx = from.bw / it.bw + (1 - from.bw / it.bw) * m.p;
          sy = from.bh / it.h + (1 - from.bh / it.h) * m.p;
        }
        op *= m.op;
      } else {
        const en = M.enterOf(e, rd);
        op *= en.op; sx = sy = en.sc;
        y += en.rise * it.bh;
        blur = en.blur * unit * 0.5;
      }
    }
    if (t.gone) {
      const e = pos - t.exitAt;
      const to = t.morph && items.get(t.morph);
      if (to) {                        // dots turning into the line
        const m = M.morphOf(e, rd);
        sx *= 1 + (to.bw / it.bw - 1) * m.p;
        sy *= 1 + (to.bh / it.bh - 1) * m.p;   // to the new bubble, not its place card
        op *= 1 - clamp01(e / (rd ? FADE_MS : to.place ? 80 : 120));
      } else {
        const ex = M.exitOf(e, rd);
        op *= ex.op; sx *= ex.sc; sy *= ex.sc;
        blur += ex.blur * unit * 0.35;
      }
    }
    // A line taller than the thread shrinks to fit it (motion.js threadLayout): the whole bubble
    // scales, words and all, about the bottom anchor it sits on, so it is never drawn into the
    // header instead of on the thread.
    sx *= t.fit || 1; sy *= t.fit || 1;
    // And one too tall even for that shows a window of itself, the room under the thread's fade,
    // slid to the word being sung (motion.js bubbleWindow).
    const win = M.bubbleWindow({
      h: it.h, bh: it.bh, rows: it.rows, sung: M.sungIndexOf(it.wt, pos, it.end), room, fit: t.fit || 1,
    });
    if (win.clip > 0) {
      if (!it.winOn) { it.winOn = true; it.bubEl.classList.add("win"); }
      const top = `${win.clip.toFixed(1)}px`;
      if (top !== it.lastClip) { it.bubEl.style.setProperty("--win-top", top); it.lastClip = top; }
    } else if (it.winOn) {
      it.winOn = false;
      it.bubEl.classList.remove("win");
      it.bubEl.style.removeProperty("--win-top");
      it.lastClip = "";
    }
    const tf = `translate3d(0,${y.toFixed(1)}px,0)` + (sx !== 1 || sy !== 1 ? ` scale(${sx.toFixed(4)},${sy.toFixed(4)})` : "");
    if (tf !== it.lastT) { it.el.style.transform = tf; it.lastT = tf; }
    const o = Math.max(0, op).toFixed(3);
    if (o !== it.lastO) { it.el.style.opacity = o; it.lastO = o; }
    const f = blur > 0.05 ? `blur(${blur.toFixed(1)}px)` : "";
    if (f !== it.lastF) { it.el.style.filter = f; it.lastF = f; }
    const rank = S.wanted.findIndex((w) => w.key === key);
    const newer = rank > 0 ? S.wanted[rank - 1] : null;
    const nextStart = newer && newer.kind === "line" && newer.side === it.side ? lines[newer.idx].start_ms : null;
    // leaving the thread (rank -1): keep the tail as it was, a retracted one must not grow back
    const amount = rank < 0 && it.lastTail >= 0 ? it.lastTail : M.tailAmount(pos, nextStart, rd || STILL);
    if (amount !== it.lastTail) {
      const d = M.tailPath(amount, it.side ? -1 : 1);
      it.tail.setAttribute("d", d); it.tailVeil.setAttribute("d", d);
      it.lastTail = amount;
    }
    if (it.kind === "line") {
      if (it.background) drawBackgroundVocal(it, pos);
      drawBubble(it, pos, key === activeKey && !rd, rd);
      drawWords(it, pos, rd, win);
      drawCard(it, cardE, rd, pos, now);
      drawRings(it, pos, rd);
      drawStamp(it, cardE);
      drawReceipt(it, rec, pos);
    }
  }
}

// The bubble that Delivered / Read belongs to: the newest sent one, or the one under the
// typing dots while the other side is about to answer.
function receiptOf(wanted) {
  const [w0, w1] = wanted || [];
  if (w0 && w0.kind === "line" && w0.side === 1) return { holder: w0, dots: null };
  if (w0 && w0.kind === "dots" && w1 && w1.kind === "line" && w1.side === 1)
    return { holder: w1, dots: w0.side === 1 ? null : w0 };   // own dots: still Delivered
  return null;
}

// The time stamp fades in with its bubble.
function drawStamp(it, e) {
  if (!it.stamp) return;
  const v = (e === Infinity ? 1 : clamp01((e - 60) / 350)).toFixed(3);
  if (v === it.lastStamp) return;
  it.lastStamp = v;
  it.stamp.style.opacity = v;
}

// Delivered / Read: a small grey caption under the newest sent bubble, a moment after it is
// sung. "Read" once the other side has been typing for a moment (its dots are up).
const RECEIPT_DELAY_MS = 350, RECEIPT_FADE_MS = 120;
function drawReceipt(it, rec, pos) {
  if (!it.receipt) return;
  let sig = "off";
  if (rec && rec.holder.key === it.key) {
    const shown = clamp01((pos - it.sungEnd - RECEIPT_DELAY_MS) / RECEIPT_FADE_MS);
    if (shown > 0) {
      const read = !!rec.dots && pos - (rec.dots.since || 0) >= READ_MS;
      sig = `${read ? "Read" : "Delivered"}|${shown.toFixed(3)}`;
    }
  }
  if (sig === it.lastRec) return;
  it.lastRec = sig;
  if (sig === "off") { it.receipt.style.opacity = "0"; return; }
  const [text, op] = sig.split("|");
  if (it.receipt.textContent !== text) it.receipt.textContent = text;
  it.receipt.style.opacity = op;
}

function drawBackgroundVocal(it, pos) {
  const bg = it.background;
  it.el.classList.toggle("backing-first", pos < it.start);
  bg.el.classList.toggle("on", pos >= bg.start_ms);
  if (bg.rows) {
    const y = bg.rows[M.sungIndexOf(bg.words, pos, bg.end_ms)] || 0;
    const scroll = Math.max(0, y - bg.height / 4);
    if (scroll !== bg.scroll) bg.el.scrollTop = bg.scroll = scroll;
  }
  for (let i = 0; i < bg.words.length && i < bg.wordEls.length; i++) {
    const word = bg.words[i];
    bg.wordEls[i].classList.toggle("past", pos >= word.end_ms);
    bg.wordEls[i].classList.toggle("singing", pos >= word.start_ms && pos < word.end_ms);
  }
}

function hide(it) {
  if (it.lastO !== "0") { it.el.style.opacity = "0"; it.lastO = "0"; }
}

// Bubble: per-word jelly bump (active bubble only) and the "delivered" settle.
function drawBubble(it, pos, active, rd) {
  let B = 0, T = 0;
  if (active) { [B, T] = bubbleBump(it, pos); B *= bounceK; T *= bounceK; }
  const E = rd ? 0 : M.emphasisOf(pos, it.start, it.sungEnd);
  const sc = (1 + BUMP_SCALE * B) * (1 + 0.018 * E);
  const sx = sc * (1 + BUMP_SQUASH * B), sy = sc * (1 - BUMP_SQUASH * B);
  const lift = -unit * BUMP_LIFT * B;
  const tilt = BUMP_TILT * T;
  const s = Math.abs(B) < 1e-4 && Math.abs(E) < 1e-3 ? "" : `translate3d(0,${lift.toFixed(2)}px,0) rotate(${tilt.toFixed(3)}deg) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
  if (s !== it.lastS) { it.bubEl.style.transform = s; it.lastS = s; }
  const br = B > 0.01 ? `brightness(${(1 + BUMP_BRIGHT * B).toFixed(3)})` : "";
  if (br !== it.lastB) { it.bubEl.style.filter = br; it.lastB = br; }
  const h = Math.max(0, E * 0.12).toFixed(3);
  if (h !== it.lastH) { it.hl.style.opacity = h; it.tailVeil.style.opacity = h; it.lastH = h; }
}

// Ripple rings: each sung word sends a ring off the bubble's outline. Two ring elements;
// d (vmin) is how far out it has gone: scale per axis keeps the gap equal on every side.
function drawRings(it, pos, rd) {
  const wt = it.wt;
  if (rd || !wt.length || pos < it.start || pos > wt[wt.length - 1].start_ms + M.RING_MS + M.ECHO_MS) {
    for (const r of it.rings) if (r.last !== "off") { r.el.style.opacity = "0"; r.last = "off"; }
    return;
  }
  if (it.ringFor !== accents.count) {   // recompute when a new beat was heard
    it.ringFor = accents.count;
    it.ringEv = M.emphasisEvents(wt, it.real, accents.near);
  }
  const live = M.ringsAt(pos, wt, it.ringEv);
  const bw0 = unit * 0.4;
  it.rings.forEach((r, n) => {
    const ring = live[n];
    if (!ring) { if (r.last !== "off") { r.el.style.opacity = "0"; r.last = "off"; } return; }
    const { d, op } = M.ringLook(ring.e, ring.s);
    const W = it.bw + 2 * bw0, H = it.bh + 2 * bw0;
    const px = d * unit;
    const tf = `scale(${(1 + (2 * px) / W).toFixed(4)},${(1 + (2 * px) / H).toFixed(4)})`;
    const sig = tf + op.toFixed(3);
    if (sig === r.last) return;
    r.last = sig;
    r.el.style.transform = tf;
    r.el.style.opacity = op.toFixed(3);
  });
}

// Per-word arrival: the word starts raised (~0.35 em) and small, slightly blurred, drops
// past the baseline and bounces back. The word being sung stays a little bigger; the
// last word of the line lands bigger still.
const SUNG_OP = 0.92;
let dimOp = 0.78;   // a word still to come; clearly gray with lyrics_full_line
function wordState(it, i, pos) {
  const w = it.wt[i];
  const e = pos - w.start_ms;
  if (e <= 0) return { op: dimOp, sc: 1, hop: 0, bl: 0 };
  const a = M.wordArrive(e);
  const settle = clamp01((pos - w.end_ms) / 160);        // 0 while being sung, 1 once passed
  const emph = (i === it.wt.length - 1 ? 0.09 : 0.04) * (1 - settle) * clamp01(e / 120);
  const o = dimOp + (1 - dimOp) * a.op;
  return {
    op: o - (1 - SUNG_OP) * settle * (o > 0.99 ? 1 : 0),
    sc: 1 + (a.sc - 1 + emph) * bounceK,
    hop: a.y * it.em * bounceK,
    bl: a.blur * it.em,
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

// win: a windowed bubble's window (motion.js bubbleWindow) - the px cut off its top and the px its
// words are slid down by so the word being sung is one of the rows it shows. A line that fits shows
// every row, and no window is passed at all.
function drawWords(it, pos, rd, win = null) {
  if (it.lastW === "done" && pos > it.end) return;
  const w = it.wordEls;
  const n = w.length;
  const st = [];
  const scroll = win ? win.scroll : 0;
  // The window keeps the bubble's own box: a row slid past its bottom is not drawn, whatever the
  // tail's room below the box leaves visible.
  const past = (i) => (win && win.clip > 0 ? it.rows[i] + scroll >= it.bh - 0.5 : false);
  let sig = "";
  if (rd) {
    const o = clamp01((pos - it.start) / FADE_MS);
    const at = scroll ? `translate3d(0,${scroll.toFixed(2)}px,0)` : "";
    sig = o.toFixed(3) + at;
    for (let i = 0; i < n; i++) {
      const op = past(i) ? 0 : fullLine(ag.settings) && pos < it.wt[i].start_ms ? o * dimOp : o;
      st.push([op, at, ""]);
      sig += op.toFixed(3) + "|";
    }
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
      const tf = `translate3d(${dx.toFixed(1)}px,${(v.hop + scroll).toFixed(2)}px,0) scale(${v.sc.toFixed(3)})`;
      const op = past(j) ? 0 : v.op;
      st.push([op, tf, v.bl > 0.05 ? `blur(${v.bl.toFixed(2)}px)` : ""]);
      sig += op.toFixed(3) + tf + st[j][2] + "|";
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

// Place card: enters with its bubble as one unit, slightly ahead of it.
function drawCard(it, e, rd, pos, now) {
  const c = it.cardEl;
  if (!c) return;
  let sig, op, tf = "none";
  const ec = e + 60;
  if (ec > 1500) { sig = "end"; op = 1; }
  else if (rd) { op = clamp01(e / FADE_MS); sig = op.toFixed(2); }
  else {
    const sp = spring(ec, M.POP[0], M.POP[1]);
    op = clamp01(ec / 120);
    tf = `scale(${(0.9 + 0.1 * sp).toFixed(3)})`;
    sig = op.toFixed(2) + tf;
  }
  if (sig !== it.lastC) {
    it.lastC = sig;
    c.style.opacity = op;
    c.style.transform = tf;
  }
  drawPlace(it, e, rd, pos, now);
}

// The map fades in and settles; the pin drops onto it when the place is sung, squashes,
// bounces once and sends a ripple over the ground; the name fades in as it lands.
function drawPlace(it, e, rd, pos, now) {
  const pc = it.place;
  const m = P.mapIn(e, rd);
  let dx = 0, dy = 0;
  if (!rd && !STILL) {   // very slow drift of the map (wall clock: an idle effect)
    const t = now / 1000 + pc.phase;
    dx = 0.5 * Math.sin(t / 9); dy = 0.4 * Math.sin(t / 13 + 1);   // small: the pin sits on a feature
  }
  const mt = `translate3d(${dx.toFixed(2)}%,${dy.toFixed(2)}%,0) scale(${m.sc.toFixed(4)})`;
  const mo = m.op.toFixed(3);
  if (mt !== pc.lastMT) { pc.layer.style.transform = mt; pc.lastMT = mt; }
  if (mo !== pc.lastMO) { pc.layer.style.opacity = mo; pc.lastMO = mo; }
  if (pc.route) drawRoute(pc, pos, rd);

  const p = P.pinAt(pos - pc.dropT, rd);
  // a journey's title is there from the start of the trip; the pin only lands on arrival
  const info = pc.moment && pc.moment.kind === "journey" ? Math.max(p.name, clamp01((pos - pc.t0 + 100) / (rd ? 120 : 300))) : p.name;
  const sig = [p.y, p.sx, p.sy, p.op, p.shadow, p.ripple.k, p.ripple.op, p.name, info].map((v) => v.toFixed(3)).join();
  if (sig === pc.lastP) return;
  pc.lastP = sig;
  const lift = -p.y * pc.dropPx;
  pc.pin.style.transform = `translate3d(0,${lift.toFixed(1)}px,0) scale(${p.sx.toFixed(3)},${p.sy.toFixed(3)})`;
  pc.pin.style.opacity = p.op.toFixed(3);
  const sh = clamp01(p.shadow);
  // high up: wide and faint; landed: tight and dark
  pc.shadow.style.transform = `scale(${(1.7 - 0.7 * sh).toFixed(3)})`;
  pc.shadow.style.opacity = (0.12 + 0.68 * sh * p.op).toFixed(3);
  pc.ripple.style.transform = `scale(${(0.3 + 2.6 * p.ripple.k).toFixed(3)})`;
  pc.ripple.style.opacity = p.ripple.op.toFixed(3);
  pc.infoEl.style.opacity = info.toFixed(3);
  const landed = !rd && p.name >= 1 && p.ripple.op < 0.05;
  if (landed !== pc.pulsing) { pc.pulsing = landed; pc.pulse.classList.toggle("on", landed); }
}

// The travelling dot and the travelled part of the route (journey and road maps).
function drawRoute(pc, pos, rd) {
  const tv = P.travelAt(pos, pc.t0, pc.t1, rd);
  const sig = tv.k.toFixed(4) + "|" + tv.dot.toFixed(3) + "|" + rd;   // reduced motion changes the route's look
  if (sig === pc.lastR) return;
  pc.lastR = sig;
  const [x, y] = P.pointAlong(pc.spec.route.pts, tv.k);
  const h = pc.h, w = pc.w;
  pc.dot.style.transform = `translate3d(${(x * h + 0.04 * w).toFixed(1)}px,${(y * h + 0.04 * h).toFixed(1)}px,0)`;
  pc.dot.style.opacity = tv.dot.toFixed(3);
  // reduced motion: a road's route is shown whole; a journey keeps its dotted line
  pc.prog.style.strokeDashoffset = rd ? (pc.route.dotted ? "1" : "0") : (1 - tv.k).toFixed(4);
}

let pinUid = 0;

function makePlaceCard(item, plan, lineText) {
  const moment = plan.moment || null;
  const place = moment ? { name: lineText, kind: moment.kind, matched: moment.matched } : plan.place;
  const color = (ag.track && ag.track.color) || "#888888";
  const card = document.createElement("div");
  card.className = "card";
  const map = document.createElement("div");
  map.className = "map";
  const canvas = document.createElement("canvas");
  canvas.className = "mapc";
  const pulse = document.createElement("b"); pulse.className = "pulse";
  const ripple = document.createElement("b"); ripple.className = "ripple";
  const shadow = document.createElement("b"); shadow.className = "pshadow";
  const pin = document.createElement("b"); pin.className = "pin";
  pin.innerHTML = moment ? P.pinSvg("", ++pinUid, P.MOMENT_GLYPH[moment.kind]) : P.pinSvg(place.kind, ++pinUid);
  map.style.setProperty("--pc", P.PIN_TINT);
  const clip = document.createElement("div");
  clip.className = "mapclip";
  const layer = document.createElement("div");   // everything that moves with the map
  layer.className = "maplayer";
  layer.appendChild(canvas);
  clip.appendChild(layer);
  map.append(clip, pulse, ripple, shadow, pin);   // the pin is not clipped: it drops in from above
  const info = document.createElement("div");
  info.className = "pinfo";
  const name = document.createElement("div");
  name.className = "pname";
  const labels = moment ? momentLabels(moment) : null;
  name.textContent = moment ? labels.name : place.display || place.name;
  const kind = document.createElement("div");
  kind.className = "pkind";
  kind.textContent = moment ? labels.sub : P.labelsOf(place).sub;
  info.append(name, kind);
  card.append(map, info);
  item.el.appendChild(card);
  item.cardEl = card;
  return {
    data: place, moment, infoEl: info, el: card, map, layer, canvas, pin, shadow, ripple, pulse, color, phase: P.hashSeed(place.name) % 100,
    spec: null, size: "", dropPx: 0, dropT: 0, t0: 0, t1: 0, w: 0, h: 0, route: null, dot: null, prog: null,
    lastP: "", lastMT: "", lastMO: "", lastR: "", pulsing: false,
  };
}

// (Re)draw the map when the card's size changes; place the pin on its spot.
function layoutPlace(pc) {
  const w = pc.map.clientWidth, h = pc.map.clientHeight;
  if (!w || !h) return;
  const key = w + "x" + h;
  if (key === pc.size) return;
  pc.size = key;
  const k = Math.min(2, devicePixelRatio || 1);
  const cw = Math.round(w * 1.08 * k), ch = Math.round(h * 1.08 * k);   // a little extra for the drift
  pc.canvas.width = cw; pc.canvas.height = ch;
  pc.w = w; pc.h = h;
  // a moment map whose card changed shape is drawn again, so its route stays on its roads
  if (pc.spec && pc.moment && Math.abs(w / h - pc.spec.aspect) > 0.03 * pc.spec.aspect) {
    for (const el of pc.routeEls || []) el.remove();
    pc.spec = null; pc.route = null; pc.routeEls = [];
  }
  if (!pc.spec) {
    pc.spec = pc.moment ? P.moodSpec(pc.moment.kind, pc.data.name, w / h) : P.mapSpec(pc.data.name, pc.data.kind, w / h, P.labelsOf(pc.data).short);
    if (pc.spec.route) makeRoute(pc);
  }
  P.drawMap(pc.canvas, pc.spec, { w, h }, k, 0.04);
  pc.lastR = "";
  const x = pc.spec.pin[0];
  const y = pc.spec.pin[1];   // mapSpec keeps it low enough that the head stays on the map
  for (const el of [pc.pin, pc.shadow, pc.ripple, pc.pulse]) { el.style.left = (x * 100).toFixed(2) + "%"; el.style.top = (y * 100).toFixed(2) + "%"; }
  pc.dropPx = y * h + pc.pin.offsetHeight * 0.3;   // from the top edge of the card
  pc.lastP = "";
}

// The route over the map (SVG in map units, inside the moving layer), the start marker and
// the travelling dot.
const SVG_NS = "http://www.w3.org/2000/svg";
function makeRoute(pc) {
  const sp = pc.spec, A = sp.aspect;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "route" + (sp.route.dotted ? " dotted" : " road"));
  svg.setAttribute("viewBox", `${(-0.04 * A).toFixed(4)} -0.04 ${(1.08 * A).toFixed(4)} 1.08`);
  svg.setAttribute("preserveAspectRatio", "none");
  const d = P.routeD(sp.route.pts);
  for (const c of ["rcase", "rdots", "rprog"]) {
    if (c !== "rprog" && !sp.route.dotted) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("class", c);
    path.setAttribute("d", d);
    if (c === "rprog") path.setAttribute("pathLength", "1");
    svg.appendChild(path);
    if (c === "rprog") pc.prog = path;
  }
  pc.layer.appendChild(svg);
  pc.routeEls = [svg];
  if (sp.start) {
    const s = document.createElement("b");
    s.className = "sdot";
    s.style.left = (((sp.start[0] * A + 0.04 * A) / (1.08 * A)) * 100).toFixed(2) + "%";
    s.style.top = (((sp.start[1] + 0.04) / 1.08) * 100).toFixed(2) + "%";
    pc.layer.appendChild(s);
    pc.routeEls.push(s);
  }
  const dot = document.createElement("b");
  dot.className = "tdot";
  pc.layer.appendChild(dot);
  pc.routeEls.push(dot);
  pc.dot = dot;
  pc.route = sp.route;
}

// ---- look options (options.js): song card, bubble colour, bounce, chat details. URL parameters
// override the settings (for testing).
// bubbles.css reads the data-* attributes on <html>; the bubble colour is set here because
// it may follow the album.
const root = document.documentElement;
let bounceK = 1, meRing = "#d6ebff", duetRing = meRing, themeKey = "";
function applyTheme() {
  const theme = opts ? opts.theme : "classic";
  const { bg, tail, ink, ring, duetBg, duetTail, duetInk, duetRing: nextDuetRing } =
    themeColors(theme, accentFor(ag.track, ag.settings));
  root.dataset.theme = theme;
  const key = [bg, ink, ring, duetBg, duetInk, nextDuetRing].join("|");
  if (key === themeKey) return;
  themeKey = key;
  for (const [k, v] of [["--me-bg", bg], ["--me-tail", tail], ["--me-ink", ink],
                        ["--duet-bg", duetBg], ["--duet-tail", duetTail], ["--duet-ink", duetInk]]) {
    if (v) root.style.setProperty(k, v); else root.style.removeProperty(k);
  }
  meRing = ring;
  duetRing = nextDuetRing;
  for (const it of items.values()) setRingColor(it);
}
let chatKey = "", rebuildNow = false;   // a chat setting changed: no fade of the old thread
function applyOptions() {
  opts = readOptions(ag.settings, qs);
  root.dataset.card = opts.card;
  root.dataset.cardAlbum = opts.album ? "1" : "0";
  bounceK = bounceScale(opts.bounce);
  dimOp = fullLine(ag.settings) ? AHEAD_OPACITY : 0.78;
  applyTheme();
  // a side rule, the stamps or backing vocals changed: the thread is built again
  const key = [opts.duet, opts.backing, opts.stamp, opts.pause].join("|");
  if (chatKey && key !== chatKey) { lastTrackKey = ""; rebuildNow = true; }
  chatKey = key;
}
applyOptions();
ag.on("settings", applyOptions);

// ---- main loop ----------------------------------------------------------------
let capShown = "";
let lastNow = 0;
const gate = frameGate();
// The backdrop's drifting colour fields (shared/backdrop.js, `stepped`): posed here on this view's
// own 30 Hz clock, so they land in a frame the view draws anyway. On a loop of their own they land
// in other frames, and the page is drawn twice as often for the same picture.
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;
function frame(now) {
  if (!gate(now)) return;
  wallpaperGlow?.draw();
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }
  const dt = lastNow ? Math.min(100, now - lastNow) : 16;
  lastNow = now;
  updateHeader();
  REDUCED_CSS();
  const rd = reduced();
  const bgMode = bgOpt.get();
  if (bgMode !== bgShown) {
    bgShown = bgMode;
    body.classList.toggle("bg-art", bgMode === "art");
    body.classList.toggle("bg-color", bgMode === "color" || bgMode === "pools");
    body.classList.toggle("bg-cover", bgMode === "cover");
  }
  if (bgMode === "art") {
    const playing = !!(ag.playback && ag.playback.playing);
    background.frame(now, dt, ag.track, {
      playing, reduced: rd, level: ag.audio ? ag.audio.level || 0 : 0, beatAgo: now - beatT,
      effectScale: backgroundScale,
    });
  }
  const pos = ag.livePositionMs();
  // One timeline for the whole frame: the items are picked out of the lines the frame draws.
  const lines = sourceLines();
  const S = computeWanted(pos, lines);
  if (S.caption !== capShown) {
    capShown = S.caption;
    caption.textContent = S.caption;
    caption.classList.toggle("on", !!S.caption);
  }

  // new song or new lyrics: old bubbles fade out by wall clock (instantly with ?still=1)
  const trackKey = (ag.track ? ag.track.id : "") + "|" +
    (ag.lyrics ? ag.lyrics.track_id + ag.lyrics.status + (ag.lyrics.duet === true) : "");
  if (trackKey !== lastTrackKey) {
    lastTrackKey = trackKey;
    for (const it of items.values()) {
      if (STILL || rebuildNow) { it.el.remove(); continue; }
      it.ghostAt = now; it.op0 = parseFloat(it.lastO) || 0;
      ghosts.push(it);
    }
    items.clear();
    rebuildNow = false;
  }
  if (ghosts.length) {
    ghosts = ghosts.filter((g) => {
      const k = (now - g.ghostAt) / (rd ? FADE_MS : 220);
      if (k >= 1) { g.el.remove(); return false; }
      g.el.style.opacity = (g.op0 * (1 - k)).toFixed(3);
      return true;
    });
  }
  drawStack(S, pos, lines, now, rd);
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
placesReady.then(() => startVisibleLoop(frame));

// ---- "color" and "cover" backgrounds: the shared backdrop (album colours, or the sharp art) ----
// ("art" stays this view's own background.js: it breathes with the music.)
import { mountBackdrop } from "../../shared/backdrop.js";
const backLayer = mountBackdrop(ag, "bubbles", { reduced, modeFor: () => { const m = bgOpt.get(); return m === "color" || m === "pools" || m === "cover" ? m : "black"; }, stepped: true });
