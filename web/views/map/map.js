// Map: the song as a turn-by-turn walk across a dark city. Every lyric line is one leg of a
// walk, the lyric sits in the navigation banner with the turn arrow and the street it leads onto,
// a glowing puck moves on as each word is sung, a beacon drops at the end of each leg, the trail
// behind stays on the map, and the arrival card counts down the song. The city, the route, the
// puck, the pins and the cards take their colour from the current album cover (look.js).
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
//   look.js    the cover's colours and the shared tokens, worked out once per song (MapLook)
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
// camera's averaging and look-ahead, the banner's line breaking - is the source's. The colours and
// the type are Afterglow's: Stanza's are MapKit's and Apple's, which is not what this app looks like.
//
// The view opens in Stanza's own default framing: a rounded map window centred in the lyric band,
// 3D, as in the source's reference frame. `map_fills_display` (or ?fills=1) makes the map the whole
// display, thinned out at the top and bottom where a lock screen keeps its clock; `map_tilted` (or
// ?3d=0) looks straight down. Those two switches are the ones Stanza's Map window offers.

import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop, followQuality } from "../../shared/framecap.js";
import { lyricsFont, textScale } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { wordTimings } from "../../shared/timing.js";
import { createPlan } from "./plan.js";
import { createTour } from "./tour.js";
import { buildScene } from "./scene.js";
import { font } from "./draw.js";
import { createLookTracker, makeLook, readTheme, setTypeface } from "./look.js";
import { FOOTPRINT, paintStage, stageLayout } from "./stage.js";
import { distanceIsMetric, readOptions } from "./options.js";

const $ = (id) => document.getElementById(id);
const SIX_SECONDS = 6000; // the shared plain-lyrics slot, as glass/layout.js plainTimeline uses
const MAX_DPR = 2;        // the city is drawn every frame; more pixels than this costs without showing

const canvas = $("stage");
const ctx = canvas.getContext("2d", { alpha: true });
const statusBox = $("status");
const currentText = $("current-text");

const STATUS_TEXT = {
  idle: "Nothing playing",
  loading: "Loading lyrics…",
  instrumental: "Instrumental",
  not_found: "Lyrics unavailable",
};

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

function updateLook() {
  options = readOptions(ag.settings, location.search);
  metric = distanceIsMetric(options);
  reduced = motionOverride || !!(motionPreference && motionPreference.matches) || !!ag.settings?.reduced_motion;
}

// ---- the look: the cover's colours and the shared type, once per song ----

// A canvas cannot read CSS variables: the tokens it needs are read once, here.
const computed = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement) : null;
const theme = readTheme((name) => (computed ? computed.getPropertyValue(name) : ""));
const tracker = createLookTracker();
let fontWanted = "";

// The cover's palette (or the fixed accent) as a look; a new one fades in from the old.
function updateColours() {
  tracker.set(makeLook(ag.track, ag.settings, theme), performance.now(), reduced);
}

// lyrics_font: the family to paint with now, and the bundled font loaded for the frames after it.
function updateFont() {
  const wanted = lyricsFont(ag.settings);
  if (wanted === fontWanted) return;
  fontWanted = wanted;
  setTypeface(wanted, theme.font);
  loadLyricsFont(document.fonts, wanted).then(() => {
    if (fontWanted === wanted) applyLyricsFontVars(wanted, document.documentElement.style); // the status line
  });
}

ag.on("track", () => { sourceDirty = true; updateColours(); });
ag.on("lyrics", () => { sourceDirty = true; });
ag.on("settings", () => { updateLook(); updateColours(); updateFont(); });
if (motionPreference && motionPreference.addEventListener) motionPreference.addEventListener("change", updateLook);
updateLook();
updateColours();
updateFont();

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

// Plain (unsynced) lyrics: each line gets an even share of the song, at most six seconds; the
// words inside it are spread over that share by the shared estimate, which is Stanza's
// "interpolated" lyric tier - the map needs a word to walk to.
function plainWords(texts, durationMs) {
  const interval = Math.min(SIX_SECONDS, Number(durationMs) > 0 ? Number(durationMs) / texts.length : Infinity);
  const lines = [];
  texts.forEach((text, index) => {
    const start = index * interval;
    const words = wordTimings({ text, start_ms: start, end_ms: start + interval });
    if (words.length) lines.push(words);
  });
  return lines;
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

// The plan is pure and seeded from the song itself, so it is made once per song and kept; the
// tour's roads are built from it as the walk needs them.
function syncSong() {
  const source = readSource();
  const plan = source.lines ? createPlan(source.lines) : null;
  const key = plan ? plan.song : `none|${source.status}`;
  if (key === state.key) return;
  state = {
    key,
    plan,
    tour: plan ? createTour(plan) : null,
    status: source.status,
    track: source.track || null,
  };
  const message = plan ? "" : STATUS_TEXT[source.status] || STATUS_TEXT.not_found;
  statusBox.textContent = message;
  statusBox.hidden = !!plan;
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
    syncSong();
  }
  if (!state.plan) {
    clearStage();
    return;
  }

  const layout = layoutFor();
  const position = ag.livePositionMs() / 1000;
  state.tour.ensure(state.plan.legAt(position));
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
    radii: theme.radii,
  });
  scene.look = tracker.at(performance.now());
  scene.pixelScale = viewport.dpr; // the pin and puck shadows are drawn in device pixels

  if (!paintStage(ctx, { scene, layout, viewport })) return; // faded out after the last word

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

resize();
startLoop(render);
