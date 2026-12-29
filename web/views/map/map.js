// Map: the song as a turn-by-turn walk across a dark city. Every lyric line is one leg of a
// walk, the lyric sits in the navigation banner with the turn arrow and the street it leads onto,
// a blue puck moves on as each word is sung, a red pin drops at the end of each leg, the trail
// behind stays on the map, and the arrival card counts down the song.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift    - MapStyle, MapTourView, MapSceneView, Metrics, Banner, Eta, Paint
//   Sources/MapTour.swift     - MapCity, MapLook, MapNode.nearest, MapRoad, MapLegPlan
//   Sources/OverlayView.swift - Layout.bandTop / bandHeight
//   docs/STYLES.md            - the Map entry ("How it plays", "How it's built", "Notes")
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// The parts, in the order one frame touches them:
//   plan.js    the song as one leg per lyric line (MapPlan)
//   tour.js    the walking route for each leg, from the fixed city (MapTour)
//   lyricstreets.js  which legs turn onto a street named after their lyric, worked out once per song
//              (Afterglow's own addition; plan.streets, then tour.js names the road, draw.js paints it)
//   scene.js   one frame worked out from the playback position (MapScene)
//   camera.js  the tilted pinhole camera MapKit's picture would have given (MapProjection)
//   city.js    the ground, drawn here instead of snapshotted (MapCity)
//   draw.js    the route, pins, puck, banner and arrival card, in map points
//   stage.js   the window or the whole display, and the keepsClear mask
//   map.js     this file: the feed, the canvas, the frame cap and the settings
//
// What is not the same as Stanza, and why. Stanza asks MapKit for walking directions and for a
// dark snapshot of the streets around each 300 m crossing; Afterglow may not (no native MapKit, no
// Apple keys or assets, no paid map service, and this style never reads your location). So the
// city is fixed and drawn by us (city.js), the routes come from a graph over that same grid
// (tour.js), and the arrows and the pin are plain geometry of our own rather than SF Symbols
// (draw.js). Everything else - the metrics, the colours, the timings, the seeded walk, the
// camera's averaging and look-ahead, the banner's type and line breaking - is the source's.
//
// The view opens in Stanza's own default framing: a rounded map window centred in the lyric band,
// 3D, as in the source's reference frame. `map_fills_display` (or ?fills=1) makes the map the whole
// display, thinned out at the top and bottom where a lock screen keeps its clock; `map_tilted` (or
// ?3d=0) looks straight down. Those two switches are the ones Stanza's Map window offers.

import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop, followQuality } from "../../shared/framecap.js";
import { textScale } from "../../shared/prefs.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { wordTimings } from "../../shared/timing.js";
import { plainLines, plainLineWords, GAP, STATUS, statusOf } from "../../shared/lyricstatus.js";
import { createPlan } from "./plan.js";
import { frameKey } from "./frame.js";
import { createTour } from "./tour.js";
import { buildScene, clockLabel } from "./scene.js";
import { font } from "./draw.js";
import { FOOTPRINT, paintStage, stageLayout } from "./stage.js";
import { distanceIsMetric, readOptions } from "./options.js";

const $ = (id) => document.getElementById(id);
const MAX_DPR = 2;        // the city is painted on every new frame; more pixels than this costs without showing

const canvas = $("stage");
const ctx = canvas.getContext("2d", { alpha: true });
const statusBox = $("status");
const currentText = $("current-text");

// ---- the feed ----------------------------------------------------------------------------------

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
autoHideCursor();

// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("map"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Map", groups: QUICK_SETTINGS, bar: mountControlBar(ag) });

const params = new URLSearchParams(location.search);
const motionPreference = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
const motionOverride = params.get("motion") === "reduced";

let options = readOptions(undefined, location.search);
let metric = distanceIsMetric(options);
let reduced = false;
let sourceDirty = true;
let state = { key: "", plan: null, tour: null, status: "idle", track: null };
let lastText = null;
let roadsBuilt = 0;      // legs of the walk whose roads have been made (the tour fills them in ahead)
let paintedKey = "";     // the frame on the canvas, by the values that decide it (frame.js)
let repaint = true;      // a resize, a new song or a fresh page: paint even if the key is the same

function updateLook() {
  options = readOptions(ag.settings, location.search);
  metric = distanceIsMetric(options);
  reduced = motionOverride || !!(motionPreference && motionPreference.matches) || !!ag.settings?.reduced_motion;
}

ag.on("track", () => { sourceDirty = true; });
ag.on("lyrics", () => { sourceDirty = true; });
// With nothing playing the note is about the connection ("Waiting for Afterglow…"), so a
// connection change re-reads the source too (AG32).
ag.on("status", () => { sourceDirty = true; });
ag.on("settings", updateLook);
if (motionPreference && motionPreference.addEventListener) motionPreference.addEventListener("change", updateLook);
updateLook();

// ---- the canvas --------------------------------------------------------------------------------

let viewport = { width: 1, height: 1, dpr: 1 };

function resize() {
  const width = Math.max(1, Math.round(document.documentElement.clientWidth || window.innerWidth || 1));
  const height = Math.max(1, Math.round(document.documentElement.clientHeight || window.innerHeight || 1));
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  viewport = { width, height, dpr };
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  // A resized canvas is cleared: draw again now rather than at the next frame, so dragging the
  // window never shows an empty page.
  repaint = true;
  render();
}

function clearStage() {
  ctx.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
  ctx.clearRect(0, 0, viewport.width, viewport.height);
}

// Banner words are measured in map points with exactly the font draw.js paints them in; the whole
// line is measured up front, so words keep their place as the rest of the line arrives.
function measure(text, size) {
  ctx.font = font(700, size);
  return ctx.measureText(text).width;
}

function layoutFor() {
  return stageLayout({
    width: viewport.width,
    height: viewport.height,
    fillsDisplay: options.fillsDisplay,
    tilted: options.tilted,
    scale: textScale(ag.settings, "map") * FOOTPRINT,
  });
}

// ---- what there is to show ---------------------------------------------------------------------

// Plain (unsynced) lyrics: each line gets an even share of the song (shared/lyricstatus.js
// plainLines: the whole song, so the walk lasts as long as the song does, and the last line held to
// its end); the words inside it are spread over that share by the shared estimate, which is
// Stanza's "interpolated" lyric tier - the map needs a word to walk to - and the last one is held to
// the end of the line too, so the walk does not stop before the song does.
function plainWords(texts, durationMs) {
  const out = [];
  for (const line of plainLines(texts, durationMs, { hold: false })) {
    const words = plainLineWords(line);
    if (words.length) out.push(words);
  }
  return out;
}

// The timed words of every line, grouped by line, in the shape plan.js wants.
function readSource() {
  const track = ag.track;
  if (!track) return { status: "idle" };
  const lyrics = ag.lyrics;
  if (!lyrics || lyrics.track_id !== track.id) return { track, status: "loading" };

  if (lyrics.status === "synced") {
    const lines = [];
    for (const line of ag.syncedLines) {
      const text = (line.text || "").trim();
      if (!text) continue;
      const words = wordTimings(line, { leadMs: 0 });
      if (words.length) lines.push(words);
    }
    if (lines.length) return { track, status: "synced", lines };
  } else if (lyrics.status === "plain") {
    const texts = (lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    const lines = texts.length ? plainWords(texts, track.duration_ms) : [];
    if (lines.length) return { track, status: "plain", lines };
  } else if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { track, status: lyrics.status };
  }
  return { track, status: "not_found" };
}

// What to say when there is no walk to draw: the wording every look shares (shared/lyricstatus.js),
// so a missing lyric reads the same here as it does in the others.
function statusText(source) {
  const shared = statusOf({
    connected: ag.connected,
    track: source.track,
    lyrics: ag.lyrics,
    syncedLines: ag.syncedLines,
  });
  return shared.text || STATUS.unavailable;
}

// The one note on the page: a message about what there is to see, the dots of a gap, or nothing.
// Shown while no walk is on the canvas (nothing playing, no lyrics, or the map faded out after the
// last word), so a look never goes blank.
let shownNote = "";
function showNote(text) {
  const next = String(text || "");
  if (next !== shownNote) {
    shownNote = next;
    statusBox.textContent = next;
  }
  const hidden = !next;
  if (statusBox.hidden !== hidden) statusBox.hidden = hidden;
}

// The plan is pure and seeded from the song itself, so it is made once per song and kept; the
// tour's roads are built from it as the walk needs them.
function syncSong() {
  const source = readSource();
  const plan = source.lines ? createPlan(source.lines) : null;
  // A song's own key, or nothing playing: what there is to say then follows the connection too.
  const key = plan ? plan.song : `none|${source.status}|${ag.connected === false ? "off" : "on"}`;
  if (key === state.key) return;
  state = {
    key,
    plan,
    tour: plan ? createTour(plan) : null,
    status: source.status,
    track: source.track || null,
  };
  const message = plan ? "" : statusText(source);
  showNote(message);
  if (!plan) {
    const name = [source.track?.title, source.track?.artist].filter(Boolean).join(". ");
    currentText.textContent = [name, message].filter(Boolean).join(". ");
    lastText = null;
  }
}

// ---- one frame ---------------------------------------------------------------------------------

function render() {
  if (!ctx) return;
  if (sourceDirty) {
    sourceDirty = false;
    repaint = true;
    syncSong();
  }
  if (!state.plan) {
    // Nothing playing, or no lyrics yet: the page is empty, and an empty page needs clearing once,
    // not sixty times a second.
    const empty = `none|${state.key}|${viewport.width}x${viewport.height}@${viewport.dpr}`;
    if (!repaint && empty === paintedKey) return;
    repaint = false;
    paintedKey = empty;
    clearStage();
    return;
  }

  const layout = layoutFor();
  const position = ag.livePositionMs() / 1000;
  roadsBuilt += state.tour.ensure(state.plan.legAt(position));
  // Paused, nothing moves but the arrival card's clock (once a minute): the city is not painted
  // again until something on screen changes (frame.js).
  // The arrival card's clock prints the hour and minute the song ends at, so that is what the
  // frame is keyed on: a paused song's clock does not move, and a wall-clock minute that changes
  // the label not at all is not a new frame (frame.js, AG35).
  const nowMs = ag.nowMs();
  const arrival = clockLabel(nowMs + Math.max(0, state.plan.end - position) * 1000);
  const key = frameKey({
    song: state.key,
    position,
    arrival,
    metric,
    reduced,
    scale: textScale(ag.settings, "map"),
    layout,
    width: viewport.width,
    height: viewport.height,
    roads: roadsBuilt,
  });
  if (!repaint && key === paintedKey) return;
  repaint = false;
  paintedKey = key;
  const scene = buildScene({
    plan: state.plan,
    roads: state.tour.roads,
    position,
    nowMs: ag.nowMs(),
    metric,
    layout,
    heading: state.tour.heading,
    textScale: textScale(ag.settings, "map"),
    reduceMotion: reduced,
    measure,
  });
  scene.pixelScale = viewport.dpr; // the pin and puck shadows are drawn in device pixels

  if (!paintStage(ctx, { scene, layout, viewport })) {
    // Faded out after the last word: the map has gone, so the dots say the song is still here
    // rather than leaving the page empty (AG33).
    showNote(GAP);
    if (currentText.textContent !== GAP) currentText.textContent = GAP;
    lastText = null;
    return;
  }
  showNote("");

  const line = scene.plan.lines[scene.leg];
  const text = line ? line.words.map((word) => word.text).join(" ") : "";
  if (text !== lastText) {
    lastText = text;
    currentText.textContent = text;
  }
}

// ---- keys and the loop -------------------------------------------------------------------------

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

if (typeof ResizeObserver === "function") {
  new ResizeObserver(() => resize()).observe(document.documentElement);
}
window.addEventListener("resize", resize);
document.addEventListener("visibilitychange", () => {
  // A hidden page draws nothing; on return the position has moved, so the map is redrawn at once.
  if (document.visibilityState === "visible") render();
});

// Background around the map window (settings.map_background: black, art, colours, pools or cover).
// Its drift is stepped from the loop below on a 30 Hz clock, never on an animation loop of its own.
const backdrop = mountBackdrop(ag, "map", { reduced: () => reduced, stepped: true });
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;

resize();
startLoop((now) => {
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backdrop.step(now); }
  render();
});
