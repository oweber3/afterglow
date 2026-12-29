// Glass: the lyrics on a card that drifts slowly in 3D, with the song and artist on top.
//
// The line being sung sits near the top of the card. Its words light one by one as they are
// sung, and the word being sung sits on a solid tile in the highlight colour, in dark type.
// The tile is drawn behind each word by CSS, so it never covers text. Sung lines keep their lit
// colour as they roll up and fade; waiting lines below stay plain. The card sways, leans and
// turns a few degrees, driven by Web Animations on the compositor (no per-frame script), and
// holds still while the music is paused, under reduced motion and with ?still=1.
//
// Options: options.js (glass_* settings, URL overrides). Pure logic: layout.js.

import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop, followQuality } from "../../shared/framecap.js";
import { renderQuality } from "../../shared/quality.js";
import { accentFor, lyricsFont, textScale } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { splitWords, wordTimings } from "../../shared/timing.js";
import { statusWords } from "../../shared/lyricstatus.js";
import { highlightFor, readOptions } from "./options.js";
import {
  ROLL_MS, anchorLine, driftKeyframes, driftPlan, driftPose, lineOpacity, lineRole, lineScale,
  lineWindow, plainTimeline, restingPose, trackOffset, wordsLit,
} from "./layout.js";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const card = $("card");
const sway = $("sway");
const lean = $("lean");
const song = $("song");
const lyricsArea = $("lyrics");
const track = $("track");
const statusBox = $("status");
const currentText = $("current-text");

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("glass"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Glass", groups: QUICK_SETTINGS, bar: mountControlBar(ag) });

const params = new URLSearchParams(location.search);
const STILL = params.get("still") === "1";
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const motionOverride = params.get("motion") === "reduced";
autoHideCursor();

const EASE_SINE = "cubic-bezier(0.37, 0, 0.63, 1)";
const EASE_ROLL = "cubic-bezier(0.22, 0.8, 0.24, 1)";

let options = readOptions(undefined, location.search);
let reduced = false;
let source = { status: "idle" };
let sourceDirty = true;
let seeked = false;
let remeasure = false;
let scene = null;
let lastPosition = 0;
let quality = "full";   // Quality: Balanced draws ambient motion at 30 fps (shared/quality.js)

// ---- look: options, colours, motion preference ---------------------------------------------

function updateLook() {
  options = readOptions(ag.settings, location.search);
  quality = renderQuality(ag.settings);
  root.style.setProperty("--text-scale", textScale(ag.settings, "glass"));
  const { color, palette } = accentFor(ag.track, ag.settings);
  root.style.setProperty("--accent", color || "var(--ag-white)");
  root.style.setProperty("--hl", highlightFor(options.highlight, color, palette));
  reduced = motionOverride || motionPreference.matches || !!ag.settings?.reduced_motion;
  root.classList.toggle("reduced", reduced);
  card.classList.toggle("glass", options.surface !== "clear");
  card.classList.toggle("frosted", options.surface === "frosted");
  updateSong();
  updateDrift();
  remeasure = true;
}

// ---- the drift ----------------------------------------------------------------------------

let drift = { key: "" };

function updateDrift() {
  const plan = driftPlan(options, { reduced: reduced || STILL });
  // A Web Animation runs at the screen's rate whatever the frame cap says, so under Quality:
  // Balanced the frame loop steps the same motion itself, at the cap (driftPose).
  const stepped = quality === "balanced" && plan.moving;
  const key = `${JSON.stringify(plan)}|${stepped}`;
  if (key !== drift.key) {
    drift.sway?.cancel();
    drift.lean?.cancel();
    const pose = stepped ? driftPose(plan, 0) : restingPose(plan);
    sway.style.transform = pose.sway;
    lean.style.transform = pose.lean;
    drift = { key, plan: stepped ? plan : null, ms: 0 };
    if (plan.moving && !stepped) {
      const frames = driftKeyframes(plan);
      const timing = { iterations: Infinity, direction: "alternate", easing: EASE_SINE };
      drift.sway = sway.animate(frames.sway, { ...timing, duration: plan.swayMs / 2 });
      drift.lean = lean.animate(frames.lean, { ...timing, duration: plan.nodMs / 2 });
      // Start partway through a swing, so a paused card still sits at an angle.
      drift.sway.currentTime = (plan.swayMs / 2) * 0.78;
      drift.lean.currentTime = (plan.nodMs / 2) * 0.3;
    }
  }
  syncDrift();
}

// The drift, stepped here when the frame cap owns its rate (Quality: Balanced): the loop runs at
// 30 a second then, and the card turns so slowly that half the steps look the same.
let lastStep = 0;
function stepDrift(now, playing) {
  if (!drift.plan) return;
  if (!playing) { lastStep = 0; return; }
  const dt = lastStep ? Math.min(100, now - lastStep) : 0;
  lastStep = now;
  drift.ms += dt;
  const pose = driftPose(drift.plan, drift.ms);
  sway.style.transform = pose.sway;
  lean.style.transform = pose.lean;
}

// The card moves with the music: it holds its pose while nothing plays.
function syncDrift() {
  const playing = document.visibilityState !== "hidden" && !!(ag.track && ag.playback?.playing);
  for (const animation of [drift.sway, drift.lean]) {
    if (!animation) continue;
    if (playing && animation.playState !== "running") animation.play();
    else if (!playing && animation.playState === "running") animation.pause();
  }
}

document.addEventListener("visibilitychange", () => {
  syncDrift();
  // The transform below the roll animation already holds its destination. The next
  // frame measures the current lyric directly if playback advanced while hidden.
  scene?.roll?.cancel();
  seeked = true;
});

// ---- the song card -------------------------------------------------------------------------

let songKey = null;
let coverKey = null;

function updateSong() {
  const t = ag.track;
  const show = options.songCard && !!t;
  if (song.hidden === show) {
    song.hidden = !show;
    remeasure = true;
    if (scene && !scene.source.lines) scene = null; // the message names the song when the card doesn't
  }
  if (!t) { songKey = null; return; }
  const key = [t.id, t.title, t.artist, t.art_url].join("\n");
  if (key === songKey) return;
  songKey = key;
  $("song-title").textContent = t.title || "";
  $("song-artist").textContent = t.artist || "";
  showCover(t);
}

// The old cover goes the moment the track changes (the tile shows the song's colour); the new
// one fades in once it has loaded, if it is still the current one.
function showCover(t) {
  const key = `${t.id}|${t.art_url || ""}`;
  if (key === coverKey) return;
  coverKey = key;
  const img = $("cover-img");
  img.classList.remove("on");
  img.style.backgroundImage = "none";
  if (!t.art_url) return;
  const loader = new Image();
  loader.onload = () => {
    if (coverKey !== key) return;
    img.style.backgroundImage = `url(${JSON.stringify(String(t.art_url))})`;
    img.classList.add("on");
  };
  loader.src = t.art_url;
}

// ---- feed events ---------------------------------------------------------------------------

ag.on("track", () => {
  const before = source?.track;
  const after = ag.track;
  sourceDirty ||= before?.id !== after?.id || before?.title !== after?.title || before?.artist !== after?.artist
    || (source?.status === "plain" && before?.duration_ms !== after?.duration_ms);
  updateLook();
});
ag.on("lyrics", () => { sourceDirty = true; });
// The connection changes the wording when there is no song (Waiting for Afterglow…), and the
// status line is built with the source: re-read it when the app connects or drops (AG32).
ag.on("status", () => { sourceDirty = true; });
ag.on("settings", updateLook);
ag.on("playback", (msg) => {
  seeked ||= msg.reason === "seek";
  syncDrift();
});
motionPreference.addEventListener("change", updateLook);

// lyrics_font: load the font first, then switch and measure the lines again.
let fontWanted = "view";
ag.on("settings", () => {
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    applyLyricsFontVars(f, root.style);
    remeasure = true;
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", () => { remeasure = true; });
new ResizeObserver(() => { remeasure = true; }).observe(lyricsArea);

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

updateLook();

// ---- what there is to show -----------------------------------------------------------------

function readSource() {
  const t = ag.track;
  if (!t) return { status: "idle" };
  const lyrics = ag.lyrics;
  if (!lyrics || lyrics.track_id !== t.id) return { track: t, status: "loading" };

  if (lyrics.status === "synced") {
    const lines = ag.syncedLines.map((line) => {
      const text = line.text?.trim() || "";
      const words = text ? wordTimings(line, { leadMs: 0 }) : [];
      // The tile leaves the line when its last word has been sung.
      const sungEnd = words.length ? words[words.length - 1].end_ms : line.end_ms;
      return { text, start_ms: line.start_ms, end_ms: Math.min(line.end_ms ?? Infinity, sungEnd ?? Infinity), words };
    });
    if (lines.some((line) => line.words.length)) return { track: t, status: "synced", lines };
  } else if (lyrics.status === "plain") {
    // Unsynced lyrics: each line lights as a whole when its turn comes, never word by word.
    const texts = (lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    if (texts.length) {
      const { lines } = plainTimeline(texts, t.duration_ms);
      return { track: t, status: "plain", lines: lines.map((line) => ({ ...line, words: [] })) };
    }
  } else if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { track: t, status: lyrics.status };
  }
  return { track: t, status: "not_found" };
}

function addText(parent, className, text) {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  parent.append(element);
}

// ---- the scene: the lines of one source on the card ----------------------------------------

function buildScene(src) {
  scene?.roll?.cancel();
  track.replaceChildren();
  track.style.transform = "";
  scene = { source: src, rows: new Map(), anchor: -1, y: 0, roll: null };

  statusBox.replaceChildren();
  statusBox.hidden = !!src.lines;
  if (!src.lines) {
    const { title, artist } = src.track || {};
    // The song card already names the song; without it, the message does.
    if (song.hidden && title) addText(statusBox, "status-title", title);
    if (song.hidden && artist) addText(statusBox, "status-artist", artist);
    addText(statusBox, "status-text", statusWords(src.status, ag.connected));
    currentText.textContent = [title, artist, statusWords(src.status, ag.connected)].filter(Boolean).join(". ");
  }
  if (!reduced) lyricsArea.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
}

function makeRow(index) {
  const line = scene.source.lines[index];
  const element = document.createElement("div");
  element.className = "line";
  element.dir = "auto";
  const texts = line.words.length ? line.words.map((word) => word.text) : splitWords(line.text);
  const spans = [];
  if (!texts.length) {
    element.classList.add("rest");
    element.textContent = "• • •";
  }
  texts.forEach((text, i) => {
    if (i) element.append(" ");
    const span = document.createElement("span");
    span.className = "w";
    span.textContent = text;
    element.append(span);
    spans.push(span);
  });
  return { element, spans, lit: 0, active: -1, offset: null, role: "" };
}

function currentY() {
  if (scene.roll?.playState === "running") {
    const { transform } = getComputedStyle(track);
    if (transform && transform !== "none") return new DOMMatrixReadOnly(transform).m42;
  }
  return scene.y;
}

function moveTrack(from, to) {
  scene.roll?.cancel();
  scene.roll = null;
  scene.y = to;
  track.style.transform = `translateY(${to}px)`;
  if (reduced || from === null || Math.abs(from - to) < 1) return;
  scene.roll = track.animate(
    [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
    { duration: ROLL_MS, easing: EASE_ROLL },
  );
}

function setRole(row, index, anchor) {
  const offset = index - anchor;
  if (row.offset === offset) return;
  row.offset = offset;
  const role = lineRole(index, anchor);
  row.element.classList.toggle("sung", role === "sung");
  row.element.classList.toggle("now", role === "now");
  row.element.classList.toggle("next", role === "next");
  row.element.style.opacity = lineOpacity(offset);
  row.element.style.scale = lineScale(offset);
  row.role = role;
  const { lit, active } = wordsLit(scene.source.lines[index], role, lastPosition, row.spans.length);
  setWords(row, lit, active);
}

// Show the lines around `anchor`, rolling up from where they were when `animate` is set.
function setAnchor(anchor, animate) {
  const { rows, source: src } = scene;
  const [first, last] = lineWindow(anchor, src.lines.length);
  const kept = animate ? rows.get(anchor) : null;
  const before = kept ? kept.element.offsetTop + currentY() : null;

  for (const [index, row] of rows) {
    if (index < first || index > last) {
      row.element.remove();
      rows.delete(index);
    }
  }
  let next = null;
  for (let index = last; index >= first; index--) {
    let row = rows.get(index);
    if (!row) {
      row = makeRow(index);
      rows.set(index, row);
      track.insertBefore(row.element, next);
    }
    next = row.element;
  }
  scene.anchor = anchor;
  for (const [index, row] of rows) setRole(row, index, anchor);
  currentText.textContent = src.lines[anchor].text || "Instrumental break";
  placeTrack(before);
}

// Put the anchor line at the reading point; from `before` (its old place on screen) if given.
function placeTrack(before = null) {
  const row = scene.rows.get(scene.anchor);
  if (!row) return;
  const { offsetTop, offsetHeight } = row.element;
  const to = trackOffset(offsetTop, offsetHeight, lyricsArea.clientHeight);
  if (before === null && to === scene.y) return; // nothing moved: let a roll in progress finish
  moveTrack(before === null ? null : before - offsetTop, to);
}

function setWords(row, lit, active) {
  if (lit !== row.lit) {
    row.spans.forEach((span, i) => span.classList.toggle("lit", i < lit));
    row.lit = lit;
  }
  if (active !== row.active) {
    row.spans[row.active]?.classList.remove("on");
    row.spans[active]?.classList.add("on");
    row.active = active;
  }
}

// Only the current line and the one just above it can still change with the clock.
function updateWords(position) {
  for (const index of [scene.anchor - 1, scene.anchor]) {
    const row = scene.rows.get(index);
    const line = scene.source.lines[index];
    if (!row || !line) continue;
    const { lit, active } = wordsLit(line, row.role, position, row.spans.length);
    setWords(row, lit, active);
  }
}

// ---- every frame: only cheap checks unless a line or word changes ---------------------------

// The backdrop's drifting colour fields (shared/backdrop.js, `stepped`): posed here on this view's
// own 30 Hz clock, so they land in a frame the view draws anyway. On a loop of their own they land
// in other frames, and the page is drawn twice as often for the same picture.
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;

startLoop((now) => {
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }
  stepDrift(now, document.visibilityState !== "hidden" && !!(ag.track && ag.playback?.playing));
  if (sourceDirty) {
    source = readSource();
    sourceDirty = false;
  }
  if (scene?.source !== source) buildScene(source);
  if (!source.lines) {
    seeked = false;
    remeasure = false;
    return;
  }
  const position = ag.livePositionMs();
  lastPosition = position;
  const anchor = anchorLine(source.lines, position);
  if (anchor !== scene.anchor) {
    // Roll to the next line or two; jump (no roll) after a seek or a bigger skip.
    const roll = !seeked && scene.anchor >= 0 && anchor > scene.anchor && anchor - scene.anchor <= 2;
    setAnchor(anchor, roll);
  } else if (remeasure) {
    placeTrack();
  }
  remeasure = false;
  seeked = false;
  updateWords(position);
});

// background behind the view (settings.glass_background: black, art or color)
const backLayer = mountBackdrop(ag, "glass", { reduced: () => reduced, stepped: true });
