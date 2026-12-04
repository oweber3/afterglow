import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop } from "../../shared/framecap.js";
import { iconFor, loadIconData } from "../../shared/icons.js";
import { accentFor, lyricsFont, textScale } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { lineIndexAt, wordTimings } from "../../shared/timing.js";
import { projectWord, wheelMetrics, wordAngle, wordPose, wordWindow } from "./geometry.js";
import { highlightColor, wordStyle } from "./typography.js";

const FADE_MS = 140;
const REDUCED_FADE_MS = 180;
const PLAIN_LINE_MS = 6000;
const WORD_WIDTH_LIMIT = 0.87;

const layers = document.getElementById("layers");
const currentText = document.getElementById("current-text");
const root = document.documentElement;
const ag = createClient();
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("lens"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Lens", groups: QUICK_SETTINGS, bar: mountControlBar(ag) });
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const motionOverride = new URLSearchParams(location.search).get("motion") === "reduced";
autoHideCursor();

let iconsReady = false;
loadIconData().then(() => { iconsReady = true; }).catch(() => {}); // Icons are optional.

let source;
let sourceDirty = true;
let reduced;
let seeked = false;
let lastBeat = -Infinity;
let scene;
let outgoing;
let fadeStart;
let overlapFade;

let wordHeightLimit;
let wordWidthLimit;
const rowSizes = new WeakMap();
const rowObserver = new ResizeObserver((entries) => {
  for (const { target, contentRect } of entries) {
    const { width, height } = contentRect;
    rowSizes.set(target, { width, height });
    fitWord(target);
  }
});

function fitWord(element) {
  const size = rowSizes.get(element);
  if (!size) return;
  const fit = Math.min(1, wordHeightLimit / size.height, wordWidthLimit / size.width);
  element.style.setProperty("--word-fit", fit);
}

function sizeWheel() {
  const { heightLimit, radius, perspective } = wheelMetrics(window.innerWidth, window.innerHeight, textScale(ag.settings));
  wordHeightLimit = heightLimit;
  wordWidthLimit = window.innerWidth * WORD_WIDTH_LIMIT;
  root.style.setProperty("--wheel-radius", `${radius}px`);
  root.style.setProperty("--wheel-perspective", `${perspective}px`);
  for (const element of layers.querySelectorAll(".word-face")) fitWord(element);
}

window.addEventListener("resize", sizeWheel);

function updateLook() {
  root.style.setProperty("--text-scale", textScale(ag.settings));
  sizeWheel();
  const { color, palette } = accentFor(ag.track, ag.settings);
  root.style.setProperty("--accent", color || "#fff");
  root.style.setProperty("--highlight", highlightColor(color, palette));
  reduced = motionOverride || motionPreference.matches || !!ag.settings.reduced_motion;
}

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
    for (const element of layers.querySelectorAll(".word-face")) fitWord(element);
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", () => {
  for (const element of layers.querySelectorAll(".word-face")) fitWord(element);
});
ag.on("playback", (msg) => { seeked ||= msg.reason === "seek"; });
ag.on("audio", (msg) => {
  if (msg.beat && ag.playback?.playing && !reduced) lastBeat = performance.now();
});
motionPreference.addEventListener("change", updateLook);
updateLook();

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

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
    const textLines = (lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    if (textLines.length) {
      const interval = Math.min(PLAIN_LINE_MS, (track.duration_ms || Infinity) / textLines.length);
      const lines = textLines.map((text, index) => {
        const start_ms = index * interval;
        const end_ms = start_ms + interval;
        const timings = wordTimings({ text, start_ms, end_ms, sung_end_ms: end_ms }, { leadMs: 0 });
        return { text, timings };
      });
      return { track, status: "plain", lines, interval };
    }
  } else if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { track, status: lyrics.status };
  }
  return { track, status: "not_found" };
}

function focusedLine(source, position) {
  if (source.status === "plain") {
    return Math.min(source.lines.length - 1, Math.max(0, Math.floor(position / source.interval)));
  }
  if (source.status !== "synced") return -1;
  const index = lineIndexAt(source.lines, position);
  const line = source.lines[index];
  return line?.timings.length && position < line.end_ms ? index : -1;
}

function addText(parent, className, text) {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  parent.append(element);
}

function removeScene(scene) {
  if (!scene) return;
  for (const row of scene.rows.values()) rowObserver.unobserve(row.element);
  scene.element.remove();
}

function showScene(source, lineIndex, wordIndex, now, overlap) {
  removeScene(outgoing);
  outgoing = scene;
  if (outgoing) outgoing.fadeFrom = outgoing.opacity;
  fadeStart = now;
  overlapFade = overlap;

  const element = document.createElement("div");
  const card = lineIndex === -1;
  element.className = card ? "layer card" : reduced ? "layer" : "layer drum";
  const wheel = element.classList.contains("drum") ? document.createElement("div") : null;
  if (wheel) {
    wheel.className = "wheel";
    element.append(wheel);
  }
  scene = {
    source, lineIndex, wordIndex, reduced, element, wheel, rows: new Map(), opacity: outgoing ? 0 : 1,
  };
  element.style.opacity = scene.opacity;

  if (card) {
    const status = {
      idle: "Nothing playing",
      loading: "Loading lyrics…",
      instrumental: "Instrumental",
      not_found: "Lyrics unavailable",
    }[source.status];
    const { title, artist } = source.track || {};
    if (title) addText(element, "card-title", title);
    if (artist) addText(element, "card-artist", artist);
    if (status) addText(element, title ? "card-status" : "card-title", status);
    currentText.textContent = [title, artist, status].filter(Boolean).join(". ");
  } else {
    currentText.textContent = source.lines[lineIndex].text;
  }
  layers.append(element);
}

function fadeScenes(now) {
  if (!outgoing) return;
  const progress = Math.min(1, (now - fadeStart) / (overlapFade ? REDUCED_FADE_MS : FADE_MS));
  // Clear the previous lyric before revealing the next line, so the two
  // lines never share the screen. Reduced motion blends single words in place.
  const fadeOut = overlapFade ? 1 - progress : Math.max(0, 1 - progress / 0.28);
  const fadeIn = overlapFade ? progress : Math.max(0, (progress - 0.58) / 0.42);
  scene.opacity = fadeIn;
  scene.element.style.opacity = fadeIn;
  outgoing.opacity = outgoing.fadeFrom * fadeOut;
  outgoing.element.style.opacity = outgoing.opacity;
  if (progress === 1) {
    removeScene(outgoing);
    outgoing = null;
  }
}

function makeWord(layer, text, lineIndex, wordIndex) {
  const element = document.createElement("div");
  element.className = "word-face";
  element.dir = "auto";
  const { size } = wordStyle(text, lineIndex, wordIndex);
  element.style.setProperty("--word-size", size);
  element.style.setProperty("--face-angle", `${wordAngle(wordIndex)}rad`);
  element.style.setProperty("--word-width-limit", `${130 / Array.from(text).length}vw`);
  const content = document.createElement("div");
  content.className = "word-content";
  addText(content, "word-text", text);
  element.append(content);
  layer.append(element);
  rowObserver.observe(element);
  return { element, content, accented: false, current: false, iconChecked: false };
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

function renderWords(words, center, preview, pulse) {
  const { element, wheel, wordIndex, lineIndex, reduced, rows } = scene;
  const [first, last] = reduced ? [wordIndex, wordIndex] : wordWindow(center, wordIndex, words.length, preview > 0);

  for (const [index, row] of rows) {
    if (index < first || index > last) {
      rowObserver.unobserve(row.element);
      row.element.remove();
      rows.delete(index);
    }
  }
  if (wheel && center !== scene.center) {
    wheel.style.setProperty("--wheel-angle", `${-wordAngle(center)}rad`);
    scene.center = center;
  }
  for (let index = first; index <= last; index++) {
    let row = rows.get(index);
    if (!row) {
      row = makeWord(wheel ?? element, words[index].text, lineIndex, index);
      rows.set(index, row);
    }
    attachIcon(row, words[index].text);
    const current = index === wordIndex;
    if (row.current !== current) {
      row.element.classList.toggle("current", current);
      row.current = current;
    }
    if (reduced) continue;

    const slot = index - center;
    const { scale, opacity } = projectWord(slot);
    const size = (scale * (1 + pulse * opacity ** 4)).toFixed(5);
    const alpha = (wordIndex === 0 && index === 1 ? opacity * preview : opacity).toFixed(4);
    const accented = slot > 0.48;
    if (row.accented !== accented) {
      row.element.classList.toggle("accented", accented);
      row.accented = accented;
    }
    if (row.size !== size) {
      row.element.style.setProperty("--word-scale", size);
      row.size = size;
    }
    if (row.opacity !== alpha) { row.element.style.opacity = alpha; row.opacity = alpha; }
  }
}

startLoop((now) => {
  if (sourceDirty) {
    source = readSource();
    sourceDirty = false;
  }
  const position = ag.livePositionMs();
  const lineIndex = focusedLine(source, position);
  const words = source.lines?.[lineIndex]?.timings;
  const wordIndex = words ? Math.max(0, lineIndexAt(words, position)) : -1;
  const sameLine = scene?.source === source && scene.lineIndex === lineIndex;
  const changed = wordIndex !== scene?.wordIndex;
  const crossFade = !sameLine || scene.reduced !== reduced || seeked
    || (changed && (reduced || Math.abs(wordIndex - scene.wordIndex) > 1));

  if (crossFade) {
    const overlap = reduced && sameLine && scene.reduced && !seeked;
    showScene(source, lineIndex, wordIndex, now, overlap);
  } else {
    scene.wordIndex = wordIndex;
  }

  if (words) {
    const { center, preview } = wordPose(words, wordIndex, position);
    const beatAge = Math.max(0, now - lastBeat);
    const pulse = !reduced && !Number.isInteger(center) && ag.playback?.playing && beatAge < 240
      ? 0.016 * (1 - beatAge / 240) ** 2 : 0;
    renderWords(words, center, preview, pulse);
  }
  fadeScenes(now);
  seeked = false;
});

// background behind the view (settings.lens_background: black, art or color)
mountBackdrop(ag, "lens", { reduced: () => reduced });
