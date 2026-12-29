// Notifications: every lyric line arrives the way a phone would deliver it — as a notification
// banner (quick ones collapse into a stack), an assistant panel with a rainbow rim, a "Now
// Playing" widget or, in a long silence, a small glance row. Words appear one at a time as they
// are sung.
//
// This is a browser port of Stanza's Notifications style (Sources/NotificationsStyle.swift,
// NotificationsFeed.swift, NotificationsPlan.swift), by Harvey Rayhanson (Rayhanson-Git), MIT
// licensed, revision a98885b; the full MIT notice is in
// web/shared/third-party/stanza-LICENSE.txt. The plan lives in plan.js, the per-frame placement
// in feed.js, the painting in paint.js. Everything is drawn from the shared live playback
// position alone: there is no view state, so a pause holds the frame and a seek lands where it
// should.

import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { autoHideCursor } from "../../shared/cursor.js";
import { followQuality, startLoop } from "../../shared/framecap.js";
import { renderQuality } from "../../shared/quality.js";
import { wordTimings } from "../../shared/timing.js";
import {
  GAP, plainLineWords, plainLines, STATUS, statusLine as joinStatus, statusOf,
} from "../../shared/lyricstatus.js";
import { textScale } from "../../shared/prefs.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, quickOptions, viewQuickOptions } from "../../shared/quickpanel.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { createPlanCache, itemText, KIND, lyricsSignature, TABLES } from "./plan.js";
import { buildFeed } from "./feed.js";
import { createTextMetrics, systemFamily } from "./metrics.js";
import { frameLabels, paintFeed } from "./paint.js";
import { createPaintedKey, frameKey } from "./cache.js";
import { loadWordPictures, onGlyphsChanged, preloadSymbols, wordPicture } from "./glyphs.js";
import { bandPlacement, feedUnit, HEADER, mountLockScreen } from "./lockscreen.js";
import { METRICS } from "./plan.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)

// ---- the Settings button on the player bar: this view's look, then the lyrics options ----
// Fisheye owns the app's view registration; until the view is listed in
// web/shared/data/viewoptions.json, fall back to the options every view has.
const registered = viewQuickOptions("notifications");
const groups = registered.length ? registered : quickOptions("notifications", ["background"], ["lyrics_text_scale"]);
mountQuickPanel(ag, { title: "Notifications", groups, bar: mountControlBar(ag) });

const params = new URLSearchParams(location.search);
const motionPreference = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
const reduced = () => params.get("motion") === "reduced"
  || !!(ag.settings && ag.settings.reduced_motion)
  || !!(motionPreference && motionPreference.matches);

// Notifications draws its own type and colours, as the source does; the only shared look settings
// it follows are the lyric size, Reduce Motion, Quality and the background behind it. The words it
// says when it has no line to draw come from shared/lyricstatus.js, as they do in every look.
const FOOTPRINT = 1.08;   // LyricStyle.notifications.footprint (Sources/OverlayView.swift)

const canvas = document.getElementById("feed");
const ctx = canvas.getContext("2d");
const currentText = document.getElementById("current-text");
const metrics = createTextMetrics({ family: systemFamily() });
const plans = createPlanCache();
let white = "#ffffff";
try {
  white = getComputedStyle(document.documentElement).getPropertyValue("--ag-white").trim() || white;
} catch { /* no computed style */ }

// The symbols an item's tile and the glance row use, plus the shared word-picture table.
preloadSymbols([...TABLES.apps, TABLES.glanceSymbol]);
loadWordPictures();

// ---- the canvas: one band, drawn at the screen's density ----

let width = 1;      // CSS pixels of the band
let height = 1;
let dpr = 1;
let quality = renderQuality(ag.settings);

// The picture on the canvas, by the key of the frame that drew it: a frame whose key is already
// there is not drawn again. Assigning canvas.width or canvas.height takes that picture away, so
// resize() forgets it, and the next tick draws even if its key has not changed.
const NO_FRAME = "-";     // nothing on the canvas: no lines, or the last one has faded
const painted = createPaintedKey();

// Everything the painter takes from outside the feed — the song, its colours, the font, the shared
// white — and the canvas and settings it draws into. The frame key carries this number instead of
// all of it: a long song's lyrics are tens of thousands of characters, and the loop would rebuild
// that string on every tick. It changes when a plan is rebuilt or the canvas is, not sixty times a
// second.
let revision = 0;

function capFor(level) {
  return Math.min(window.devicePixelRatio || 1, level === "balanced" ? 1.5 : 2);
}

function resize() {
  const rect = canvas.getBoundingClientRect();
  width = Math.max(1, rect.width);
  height = Math.max(1, rect.height);
  quality = renderQuality(ag.settings);
  dpr = capFor(quality);
  const backingWidth = Math.max(1, Math.round(width * dpr));
  const backingHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;
  // Setting either of those wipes the backing store and the picture with it: what was drawn there is
  // gone, so the next tick draws again even when its frame key is the one it drew last time. (A
  // round trip through another quality — Full, Balanced, Full between two ticks — used to leave a
  // paused song blank for that reason.)
  painted.forget();
  revision += 1;
}

resize();
if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(canvas);
window.addEventListener("resize", resize);
ag.on("settings", resize);

// ---- what there is to show -----------------------------------------------------------------

let source = { status: "idle", track: null, lines: [] };
let sourceDirty = true;
let plan = null;
let lastSpoken = "";
let spokenShown = null;   // whether the announce line is on screen too
let glanceItem = null;
let glanceTrack = null;
let glanceSpoken = "";

// Unsynced lyrics: each line gets an even share of the song (shared/lyricstatus.js plainLines: the
// whole of it, so the feed lasts as long as the song does, with the last line held to its end), and
// its words are estimated inside that share, so word-by-word delivery still works. The last word of
// a line is held to the end of the line, so a three-line lyric over 48 s does not run out of feed at
// 47 s.
function plainWordLines(texts, durationMs) {
  return plainLines(texts, durationMs, { hold: false }).map((line) => plainLineWords(line).map((word) => ({
    text: word.text,
    start: word.start_ms / 1000,
    end: word.end_ms / 1000,
  }))).filter((line) => line.length);
}

function readSource() {
  const track = ag.track;
  if (!track) return { status: "idle", track: null, lines: [] };
  const lyrics = ag.lyrics;
  if (!lyrics || lyrics.track_id !== track.id) return { status: "loading", track, lines: [] };

  if (lyrics.status === "synced") {
    const lines = ag.syncedLines.map((line) => {
      const text = line.text ? line.text.trim() : "";
      if (!text) return [];
      return wordTimings(line, { leadMs: 0 }).map((word) => ({
        text: word.text,
        start: word.start_ms / 1000,
        end: word.end_ms / 1000,
      }));
    }).filter((line) => line.length);
    return { status: lines.length ? "synced" : "not_found", track, lines };
  }

  if (lyrics.status === "plain") {
    const texts = String(lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    const lines = plainWordLines(texts, track.duration_ms);
    return { status: lines.length ? "plain" : "not_found", track, lines };
  }

  if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { status: lyrics.status, track, lines: [] };
  }
  return { status: "not_found", track, lines: [] };
}

ag.on("track", () => { sourceDirty = true; });
ag.on("lyrics", () => { sourceDirty = true; });

// ---- the frame -----------------------------------------------------------------------------

// No frame is drawn twice. The view is a pure function of the playback position, so between lines,
// while the song is paused and once the last glow has faded the picture on the canvas is the same
// one as last time: cache.js says so from the values the painter would draw (and the labels it
// prints, which change at their own boundaries), and the loop spends nothing on it.
let opacityWritten = "";  // the canvas's own style: touched only when a value really changes
let filterWritten = "";

// The little line this view has to say. It is announced, and while there is no feed on the canvas
// it is shown too: a look never goes blank, and what is on screen is what a screen reader hears.
function speak(text, shown = false) {
  if (text && text !== lastSpoken) {
    lastSpoken = text;
    currentText.textContent = text;
  }
  if (shown !== spokenShown) {
    spokenShown = shown;
    currentText.classList.toggle("shown", shown);
  }
}

// What to say about the song when there is no line to draw: the wording every look shares
// (shared/lyricstatus.js), so a missing lyric reads the same here as it does in the others.
function statusText() {
  if (source.lines.length) return "";
  const shared = statusOf({
    connected: ag.connected,
    track: source.track,
    lyrics: ag.lyrics,
    syncedLines: ag.syncedLines,
  });
  return shared.text || STATUS.unavailable;
}

function statusLine() {
  return joinStatus({
    title: source.track?.title,
    artist: source.track?.artist,
    text: source.lines.length ? "" : statusText(),
  });
}

// What the empty canvas shows: a gap between two lines is the dots (as in the other looks), and
// with no lyric to show at all it is the status line, which says why.
function nothingText() {
  return source.lines.length ? GAP : statusLine();
}

// The canvas is one composited layer (will-change: opacity in notifications.css), so writing its
// opacity every frame made the compositor put a new frame on screen every frame, even when the
// canvas itself had nothing new to show.
function setOpacity(presence) {
  const amount = (Math.round(Math.min(Math.max(presence, 0), 1) * 1000) / 1000).toFixed(3);
  if (amount === opacityWritten) return;
  opacityWritten = amount;
  canvas.style.opacity = amount;
}

// A fast push gets a light blur in place of the source's Metal motion blur. It is on for a moment
// per arrival and off the rest of the time, so there is no filter left running over the window.
function setMotionBlur(pixels) {
  const filter = pixels > 0.05 ? `blur(${pixels.toFixed(2)}px)` : "";
  if (filter === filterWritten) return;
  filterWritten = filter;
  canvas.style.filter = filter;
}

// A symbol or a word picture that arrives after the frame was drawn needs it drawn again.
onGlyphsChanged(() => { painted.forget(); });

// The glance row announcement: "Now playing — <title>. <artist>" plus the remaining silence once
// when the glance appears, never re-announced every second as the countdown ticks down.
function glanceText(item, position) {
  if (item !== glanceItem || ag.track !== glanceTrack) {
    glanceItem = item;
    glanceTrack = ag.track;
    const who = joinStatus({ title: ag.track?.title, artist: ag.track?.artist });
    const head = who ? `Now playing — ${who}` : "Now playing";
    const left = Math.ceil(item.end - position);
    const tail = left > 0 ? `Next lyric in ${left} ${left === 1 ? "second" : "seconds"}` : "";
    glanceSpoken = tail ? `${head}. ${tail}` : head;
  }
  return glanceSpoken;
}

// Nothing on the canvas: cleared once, then left alone.
function drawNothing() {
  setOpacity(0);
  setMotionBlur(0);
  glanceItem = null;
  speak(nothingText(), true);   // shown as well as announced: the canvas is empty here
  if (painted.holds(NO_FRAME)) return;
  painted.hold(NO_FRAME);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
}

// The backdrop's colour fields (shared/backdrop.js, `stepped`) take their pose in this view's own
// loop, on its 30 Hz clock: a frame the view draws anyway. On a loop of their own they land in
// other frames, and the page is drawn twice as often for the same picture (see backdrop.js).
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;

// ---- the lock-screen header: a clock and a now-playing card above the feed (lockscreen.js) ----
// The header is sized from the unit the feed has with its band where it starts, so it does not
// shrink or grow as the band makes room for it; the band then moves down under it when it must.
let headerUnit = 1;
function placeBand(headerBottom) {
  let bandHeight = window.innerHeight * HEADER.feedHeight;
  if (!(headerBottom > 0)) {
    canvas.style.top = "";
    canvas.style.height = "";
  } else {
    const band = bandPlacement(headerBottom, window.innerHeight, HEADER.gap * headerUnit * HEADER.scale);
    canvas.style.top = `${band.top}px`;
    canvas.style.height = `${band.height}px`;
    bandHeight = band.height;
  }
  const scale = textScale(ag.settings, "notifications") * FOOTPRINT;
  lock.cardWidth(METRICS.bannerWidth * feedUnit(bandHeight, window.innerWidth, scale));
}
const lock = mountLockScreen(document.getElementById("notifications"), {
  settings: () => ag.settings,
  track: () => ag.track,
  positionMs: () => ag.livePositionMs(),
  onLayout: placeBand,
});
function layoutHeader() {
  const scale = textScale(ag.settings, "notifications") * FOOTPRINT;
  headerUnit = feedUnit(window.innerHeight * HEADER.feedHeight, window.innerWidth, scale);
  lock.layout(headerUnit);
  lock.update();
}
layoutHeader();
window.addEventListener("resize", layoutHeader);
ag.on("settings", layoutHeader);
ag.on("track", () => lock.update());

startLoop((now) => {
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backdrop.step(now); }
  lock.update();
  // Moved to a screen of another density? The cap follows Quality, so compare against it.
  if (Math.min(window.devicePixelRatio || 1, capFor(quality)) !== dpr) resize();

  if (sourceDirty) {
    source = readSource();
    sourceDirty = false;
    plan = null;
  }

  if (!source.lines.length) {
    drawNothing();
    return;
  }

  const position = ag.livePositionMs() / 1000;
  if (!plan) {
    // A new song, and with it a new look: the painter's outside-the-feed values are in the frame key
    // as this number, so it has to move.
    plan = plans.plan(source.lines, lyricsSignature(source.lines), { measure: metrics.measure });
    revision += 1;
  }

  const scale = textScale(ag.settings, "notifications") * FOOTPRINT;
  const feed = buildFeed({
    plan,
    position,
    canvas: { width, height },
    band: height,
    scale,
    reduceMotion: reduced(),
  });

  if (!feed) {
    drawNothing();
    return;
  }

  setOpacity(feed.presence);
  setMotionBlur(feed.blur * feed.scale);

  const frame = frameKey(feed, { position, revision, labels: frameLabels(feed, position) });
  if (painted.holds(frame)) return;
  painted.hold(frame);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  paintFeed(ctx, feed, {
    position,
    motion: feed.motion,
    title: ag.track?.title || "",
    artist: ag.track?.artist || "",
    palette: ag.track?.palette,
    font: metrics.font,
    fontFor: metrics.fontFor,
    white,
    pxScale: feed.scale,
    device: { width, height, dpr },
    pictureFor: wordPicture,
    revision,
  });

  // The words the canvas has on it, for the live region. A lyric item carries its whole line, which
  // is announced once, as the line starts (Map's #current-text announces its line the same way);
  // a glance row names the song and how long until the next lyric once when it appears.
  const current = feed.plan.currentIndex(position);
  const item = current === null ? null : feed.plan.items[current];
  if (item && item.kind === KIND.glance) {
    speak(glanceText(item, position), false);
  } else {
    glanceItem = null;
    speak(
      item ? itemText(item) : joinStatus({ title: ag.track?.title, artist: ag.track?.artist }),
      false,
    );
  }
});

// ---- lyric offset, as in the other views ----------------------------------------------------

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

// Background behind the view (settings.notifications_background: black, art, colour or cover).
// Stepped from the loop above, never on an animation loop of its own.
const backdrop = mountBackdrop(ag, "notifications", { reduced: () => reduced(), stepped: true });
