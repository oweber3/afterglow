// Lens: each word of the line rolls in on a 3D wheel, as if seen through a fish-eye lens.
//
// The word in front is the one being sung. It lights up in the highlight colour as it is sung,
// and keeps that colour as the wheel rolls it up and away; the word still to come waits below,
// dim and unlit. At the end of a line the wheel rolls on: the line just sung leaves at the top,
// still lit, as the next line's first word comes up from below. With the song card on, the song
// and artist sit at the top of the screen.
//
// Options: options.js (lens_* settings, URL overrides). Pure logic: geometry.js, typography.js.

import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop, followQuality } from "../../shared/framecap.js";
import { iconFor, loadIconData } from "../../shared/icons.js";
import { accentFor, lyricsFont, textScale } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { lineIndexAt, wordTimings } from "../../shared/timing.js";
import { statusWords } from "../../shared/lyricstatus.js";
import {
  LINE_ROLL_MS, fitScale, focusedLine, lineRoll, projectWord, ROLL_LEAD_MS, rollSpring, stepRoll, wheelMetrics, wordAngle, wordPose, wordWindow,
} from "./geometry.js";
import { accentWords, wordLook, wordStyle } from "./typography.js";
import { highlightFor, readOptions } from "./options.js";

const FADE_MS = 140;
const REDUCED_FADE_MS = 180;
const PLAIN_LINE_MS = 6000;
const WORD_WIDTH_LIMIT = 0.87;
const MAX_LEAVING = 3; // lines still rolling away at once (a burst of short lines)

const $ = (id) => document.getElementById(id);
const layers = $("layers");
const currentText = $("current-text");
const song = $("song");
const root = document.documentElement;
const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("lens"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Lens", groups: QUICK_SETTINGS, bar: mountControlBar(ag, { avoidTop: ["#song"] }) });
const params = new URLSearchParams(location.search);
const STILL = params.get("still") === "1";
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const motionOverride = params.get("motion") === "reduced";
autoHideCursor();


let iconsReady = false;
loadIconData().then(() => { iconsReady = true; }).catch(() => {}); // Icons are optional.

let options = readOptions(undefined, location.search);
let source = { status: "idle" };
let sourceDirty = true;
let reduced = false;
let seeked = false;
let lastBeat = -Infinity;
let scene = null;
let leaving = []; // scenes on their way out: { scene, start, mode }

let wordHeightLimit;
let wordWidthLimit;
const rowSizes = new WeakMap();
const rowObserver = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    rowSizes.set(target, { width: contentRect.width, height: contentRect.height });
    fitWord(target);
  }
});

// A word too wide or tall for the screen shrinks to fit; it is never cut off.
function fitWord(element) {
  const size = rowSizes.get(element);
  if (!size) return;
  element.style.setProperty("--word-fit", fitScale(size.width, size.height, wordHeightLimit, wordWidthLimit));
}

function refitAll() {
  for (const element of layers.querySelectorAll(".word-face")) fitWord(element);
}

function sizeWheel() {
  const { heightLimit, radius, perspective } = wheelMetrics(window.innerWidth, window.innerHeight, textScale(ag.settings, "lens"));
  wordHeightLimit = heightLimit;
  wordWidthLimit = window.innerWidth * WORD_WIDTH_LIMIT;
  root.style.setProperty("--wheel-radius", `${radius}px`);
  root.style.setProperty("--wheel-perspective", `${perspective}px`);
  refitAll();
}

window.addEventListener("resize", sizeWheel);

function updateLook() {
  options = readOptions(ag.settings, location.search);
  root.style.setProperty("--text-scale", textScale(ag.settings, "lens"));
  sizeWheel();
  const { color, palette } = accentFor(ag.track, ag.settings);
  root.style.setProperty("--accent", color || "var(--ag-white)");
  root.style.setProperty("--hl", highlightFor(options.highlight, color, palette));
  reduced = motionOverride || motionPreference.matches || !!ag.settings?.reduced_motion;
  root.classList.toggle("reduced", reduced);
  root.classList.toggle("text-plain", options.text === "plain");
  updateSong();
}

// ---- the song card at the top ------------------------------------------------------------------

let songKey = null;
let coverKey = null;

function updateSong() {
  const t = ag.track;
  const show = options.songCard && !!t;
  if (song.hidden === show) {
    song.hidden = !show;
    if (scene && scene.lineIndex === -1) scene = replaceCard(scene); // the card names the song when the header doesn't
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

// ---- feed events -------------------------------------------------------------------------------

ag.on("track", () => {
  const before = source?.track;
  const after = ag.track;
  const changedTrack = before?.id !== after?.id;
  // Same-track artwork and palette updates don't change the lyric timeline.
  sourceDirty ||= changedTrack || before?.title !== after?.title || before?.artist !== after?.artist
    || (source?.status === "plain" && before?.duration_ms !== after?.duration_ms);
  if (changedTrack) lastBeat = -Infinity;
  updateLook();
});
ag.on("lyrics", () => { sourceDirty = true; });
// A connection change changes what there is to say when no song is playing (Waiting for
// Afterglow…), and the card is built with the source (AG32).
ag.on("status", () => { sourceDirty = true; });
ag.on("settings", updateLook);
// lyrics_font: load the font first, then switch and fit the words again (alignment does not
// apply: every word is centred on the wheel).
let fontWanted = "view";
ag.on("settings", () => {
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    applyLyricsFontVars(f, root.style);
    refitAll();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", refitAll);
ag.on("playback", (msg) => { seeked ||= msg.reason === "seek"; });
ag.on("audio", (msg) => {
  if (msg.beat && ag.playback?.playing && !reduced && !STILL) lastBeat = performance.now();
});
motionPreference.addEventListener("change", updateLook);
updateLook();

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// ---- what there is to show ---------------------------------------------------------------------

function readSource() {
  const track = ag.track;
  if (!track) return { status: "idle" };
  const lyrics = ag.lyrics;
  if (!lyrics || lyrics.track_id !== track.id) return { track, status: "loading" };

  if (lyrics.status === "synced") {
    const lines = ag.syncedLines.map((line) => ({
      ...line, text: line.text?.trim() || "", timings: wordTimings(line, { leadMs: 0 }),
    }));
    if (lines.some((line) => line.timings.length)) return { track, status: "synced", lines };
  } else if (lyrics.status === "plain") {
    // Lyrics without timing: the wheel rolls line by line (each face a whole line), an even
    // share of the song each, never pretending to know when each word is sung.
    const texts = (lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    if (texts.length) {
      const interval = Math.min(PLAIN_LINE_MS, (track.duration_ms || Infinity) / texts.length);
      const timings = texts.map((text, index) => ({ text, start_ms: index * interval, end_ms: (index + 1) * interval }));
      const line = { text: texts.join(" "), start_ms: 0, end_ms: texts.length * interval, timings };
      return { track, status: "plain", lines: [line] };
    }
  } else if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { track, status: lyrics.status };
  }
  return { track, status: "not_found" };
}

function addText(parent, className, text) {
  const element = document.createElement("div");
  element.className = className;
  element.dir = "auto";
  element.textContent = text;
  parent.append(element);
}

// ---- scenes: one line on its wheel, or a card --------------------------------------------------

function removeScene(old) {
  if (!old) return;
  for (const row of old.rows.values()) rowObserver.unobserve(row.element);
  old.element.remove();
}

function fillCard(element, src) {
  const status = statusWords(src.status, ag.connected);
  const { title, artist } = src.track || {};
  // The song card at the top already names the song; without it, the card in the middle does.
  const named = !song.hidden;
  if (!named && title) addText(element, "card-title", title);
  if (!named && artist) addText(element, "card-artist", artist);
  if (status) addText(element, title && !named ? "card-status" : "card-title", status);
  else if (named) addText(element, "card-rest", "• • •"); // a break between lines
  currentText.textContent = [title, artist, status].filter(Boolean).join(". ") || "Instrumental break";
}

// The same card again, drawn for the header shown or hidden.
function replaceCard(old) {
  old.element.replaceChildren();
  fillCard(old.element, old.source);
  return old;
}

// mode: how the old scene leaves. "roll": the next line, rolling on the wheel. "overlap": reduced
// motion, a word blending into the next in place. "fade": anything else (a seek, a card).
function showScene(src, lineIndex, wordIndex, now, mode) {
  if (scene) {
    scene.leaving = mode === "roll";
    leaving.push({ scene, start: now, mode, from: scene.opacity });
    while (leaving.length > MAX_LEAVING) removeScene(leaving.shift().scene);
  }
  const element = document.createElement("div");
  const card = lineIndex === -1;
  element.className = card ? "layer card" : reduced ? "layer" : "layer drum";
  const wheel = element.classList.contains("drum") ? document.createElement("div") : null;
  if (wheel) {
    wheel.className = "wheel";
    element.append(wheel);
  }
  scene = {
    source: src, lineIndex, wordIndex, reduced, element, wheel, rows: new Map(),
    plain: src.status === "plain", center: null, roll: null, rolledAt: now, enter: scene ? { start: now, mode } : null, opacity: 1,
  };
  if (scene.enter && mode !== "roll") setOpacity(scene, 0);
  if (card) fillCard(element, src);
  else {
    const line = src.lines[lineIndex];
    currentText.textContent = scene.plain ? line.timings[wordIndex].text : line.text;
  }
  layers.append(element);
}

function setOpacity(target, value) {
  if (target.opacity === value) return;
  target.opacity = value;
  target.element.style.opacity = value;
}

function makeWord(target, text, index) {
  const element = document.createElement("div");
  element.className = target.plain ? "word-face phrase next" : "word-face next";
  element.dir = "auto";
  const { size } = wordStyle(text, target.lineIndex, index);
  element.style.setProperty("--word-size", target.plain ? 1 : size);
  element.style.setProperty("--face-angle", `${wordAngle(index)}rad`);
  if (!target.plain) element.style.setProperty("--word-width-limit", `${130 / Math.max(1, Array.from(text).length)}vw`);
  const content = document.createElement("div");
  content.className = "word-content";
  addText(content, "word-text", text);
  element.append(content);
  (target.wheel ?? target.element).append(element);
  rowObserver.observe(element);
  return { element, content, look: "next", iconChecked: target.plain };
}

function attachIcon(row, text) {
  if (!iconsReady || row.iconChecked) return;
  row.iconChecked = true;
  const path = iconFor(text);
  if (!path) return;
  const icon = document.createElement("span");
  icon.className = "word-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.style.setProperty("--icon", `url("../../shared/${path}")`);
  row.content.prepend(icon);
}

// Draw a line's words around `center` (a fractional word index: the wheel mid-roll).
function renderWords(target, words, center, preview, pulse, started) {
  const { wheel, wordIndex, rows } = target;
  const [first, last] = target.reduced ? [wordIndex, wordIndex] : wordWindow(center, wordIndex, words.length, preview > 0);

  for (const [index, row] of rows) {
    if (index < first || index > last) {
      rowObserver.unobserve(row.element);
      row.element.remove();
      rows.delete(index);
    }
  }
  if (wheel && center !== target.center) {
    wheel.style.setProperty("--wheel-angle", `${-wordAngle(center)}rad`);
    target.center = center;
  }
  for (let index = first; index <= last; index++) {
    let row = rows.get(index);
    if (!row) {
      row = makeWord(target, words[index].text, index);
      rows.set(index, row);
    }
    attachIcon(row, words[index].text);
    target.accents ??= target.plain ? [] : accentWords(target.source.track?.id, target.lineIndex, words.map((word) => word.text));
    const accent = options.accentWords && !!target.accents[index];
    if (row.accent !== accent) {
      row.element.classList.toggle("accented", accent);
      row.accent = accent;
    }
    const look = wordLook(index, wordIndex, started, target.leaving);
    if (row.look !== look) {
      row.element.classList.replace(row.look, look);
      row.look = look;
    }
    if (target.reduced) continue;

    // A word's first frame is drawn at full size, unseen: its layer (lens.css) keeps the scale it
    // was first drawn at, so a word that enters small and grows into the centre stays sharp.
    if (row.fresh === undefined) {
      row.fresh = true;
      row.element.style.setProperty("--word-scale", "1");
      row.element.style.opacity = "0";
      row.size = "1"; row.opacity = "0";
      continue;
    }
    const { scale, opacity } = projectWord(index - center);
    const size = (scale * (1 + pulse * opacity ** 4)).toFixed(5);
    const alpha = (wordIndex === 0 && index === 1 ? opacity * preview : opacity).toFixed(4);
    if (row.size !== size) {
      row.element.style.setProperty("--word-scale", size);
      row.size = size;
    }
    if (row.opacity !== alpha) { row.element.style.opacity = alpha; row.opacity = alpha; }
  }
}

// The scenes on their way out: a line rolling up and away, or a fade.
function animateLeaving(now) {
  leaving = leaving.filter((item) => {
    const { scene: old, start, mode, from } = item;
    const progress = Math.min(1, (now - start) / (mode === "roll" ? LINE_ROLL_MS : mode === "overlap" ? REDUCED_FADE_MS : FADE_MS));
    if (mode === "roll") {
      const words = old.source.lines[old.lineIndex].timings;
      item.base ??= old.center ?? old.wordIndex;
      const roll = lineRoll(progress);
      renderWords(old, words, item.base + roll.outgoing, 1, 0, true);
      setOpacity(old, from * roll.outgoingOpacity);
    } else {
      // Clear the previous lyric before revealing the next, so two lines never share the screen;
      // reduced motion blends single words in place.
      setOpacity(old, from * (mode === "overlap" ? 1 - progress : Math.max(0, 1 - progress / 0.28)));
    }
    if (progress < 1) return true;
    removeScene(old);
    return false;
  });
}

// How far the new scene has come in: a wheel offset (in faces) and its opacity.
function entering(now) {
  const enter = scene.enter;
  if (!enter) return 0;
  const { mode, start } = enter;
  const progress = Math.min(1, (now - start) / (mode === "roll" ? LINE_ROLL_MS : mode === "overlap" ? REDUCED_FADE_MS : FADE_MS));
  if (progress === 1) scene.enter = null;
  if (mode === "roll") return lineRoll(progress).incoming;
  setOpacity(scene, mode === "overlap" ? progress : Math.max(0, (progress - 0.58) / 0.42));
  return 0;
}

// The wheel's turn for this frame: a spring chasing `aimed`, starting where the wheel first appears.
function smoothCenter(target, aimed, now) {
  target.roll ??= rollSpring(aimed);
  const dt = now - target.rolledAt;
  target.rolledAt = now;
  return stepRoll(target.roll, aimed, dt);
}

// ---- every frame ---------------------------------------------------------------------------------

// The backdrop's drifting colour fields (shared/backdrop.js, `stepped`): posed here on this view's
// own 30 Hz clock, so they land in a frame the view draws anyway. On a loop of their own they land
// in other frames, and the page is drawn twice as often for the same picture.
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;

startLoop((now) => {
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }
  if (sourceDirty) {
    source = readSource();
    sourceDirty = false;
  }
  const position = ag.livePositionMs();
  const lineIndex = source.lines ? focusedLine(source.lines, position) : -1;
  const words = source.lines?.[lineIndex]?.timings;
  const wordIndex = words ? Math.max(0, lineIndexAt(words, position)) : -1;
  const sameSource = scene?.source === source;
  const sameLine = sameSource && scene.lineIndex === lineIndex;
  const changed = wordIndex !== scene?.wordIndex;

  if (!scene || !sameLine || scene.reduced !== reduced || seeked
    || (changed && (reduced || Math.abs(wordIndex - scene.wordIndex) > 1))) {
    const nextLine = sameSource && !seeked && !reduced && !scene.reduced && scene.lineIndex >= 0
      && lineIndex === scene.lineIndex + 1 && wordIndex === 0;
    const mode = nextLine ? "roll" : reduced && sameLine && scene?.reduced && !seeked ? "overlap" : "fade";
    showScene(source, lineIndex, wordIndex, now, mode);
  } else if (changed) {
    scene.wordIndex = wordIndex;
    if (scene.plain) currentText.textContent = words[wordIndex].text;
  }

  animateLeaving(now);
  const offset = entering(now);
  if (words) {
    const { center: aimed, preview } = wordPose(words, wordIndex, position);
    // The wheel eases toward the word being sung instead of jumping there. It aims a moment
    // ahead (the spring's own lag), so a lit word is on the wheel's front, not still arriving.
    const lead = reduced ? null : wordPose(words, wordIndex, position + ROLL_LEAD_MS);
    const ahead = lead ? lead.center : aimed;
    const center = reduced ? aimed : smoothCenter(scene, ahead, now);
    // The next word shows as soon as the wheel starts turning toward it (a very short first word).
    const shown = lead ? Math.max(preview, lead.preview) : preview;
    const beatAge = Math.max(0, now - lastBeat);
    const pulse = !reduced && !Number.isInteger(center) && ag.playback?.playing && beatAge < 240
      ? 0.016 * (1 - beatAge / 240) ** 2 : 0;
    renderWords(scene, words, center + offset, shown, pulse, position >= words[wordIndex].start_ms);
  }
  seeked = false;
});

// background behind the view (settings.lens_background: black, art or color)
const backLayer = mountBackdrop(ag, "lens", { reduced: () => reduced, stepped: true });
