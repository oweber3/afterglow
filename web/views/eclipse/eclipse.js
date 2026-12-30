import { createClient } from "../../shared/demo.js";
import { lineIndexAt } from "../../shared/timing.js";
import { GAP, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { textScale, lyricsFont, fullLine } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { dprOf, effectPixels, effectScale, renderQuality } from "../../shared/quality.js";
import { followQuality, frameGate } from "../../shared/framecap.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { autoHideCursor } from "../../shared/cursor.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, quickOptions, specOption, viewQuickOptions } from "../../shared/quickpanel.js";
import { createOptionStore } from "../../shared/optionstore.js";
import { parseSuite, eclipsePlacement } from "./suite.js";
import { hasText, linePulse, nextLyric } from "./text.js";
import { paletteFade, rgb, songPalette } from "./palette.js";
import { createSpace } from "./space.js";
import { createLyrics } from "./lyrics.js";
import { createCover } from "./cover.js";

const ag = createClient();
const root = document.documentElement;
const get = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const rawSuite = params.get("suite");
const role = parseSuite(rawSuite, innerWidth, innerHeight).screen.role;
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const still = params.get("still") === "1";
const forceReduced = still || params.get("motion") === "reduced";
const noLines = [];
const flowOption = specOption("eclipse_flow") || {
  key: "eclipse_flow",
  kind: "choice",
  label: "Flow across screens",
  help: "Let the eclipse cross between screens that sit side by side",
  default: "auto",
  values: [{ value: "auto", label: "Automatic" }, { value: "on", label: "On" }, { value: "off", label: "Off" }],
};

document.body.dataset.role = role;
get("lyrics").hidden = role !== "lyrics";
autoHideCursor();
followQuality(ag);
const gate = frameGate();
let storage = null;
try { storage = localStorage; } catch { /* unavailable */ }
const options = createOptionStore(ag, [flowOption], { view: "eclipse", params, storage });
const bar = mountControlBar(ag);
// The view also runs by folder URL with older backends and the mock.
const quickSettings = viewQuickOptions("eclipse");
if (!quickSettings.length) {
  quickSettings.push(...quickOptions("eclipse", [], ["lyrics_text_scale", "lyrics_font", "accent_color"]));
  quickSettings.splice(1, 0, { title: "Look", place: "look", options: [flowOption] });
}
{
  const ag = options.panelClient;
  mountQuickPanel(ag, { title: "Eclipse", groups: quickSettings, bar });
}

const css = getComputedStyle(root);
const tokens = {
  amber: css.getPropertyValue("--ag-eclipse-orange").trim(),
  gold: css.getPropertyValue("--ag-eclipse-gold").trim(),
  ink: css.getPropertyValue("--ag-room-ink").trim(),
};
const colours = paletteFade(songPalette(null, null, tokens).values);
const space = createSpace(get("space"), rgb(css.getPropertyValue("--ag-eclipse-disc").trim()).map((c) => c * .34), layout);
const lyrics = role === "lyrics" ? createLyrics(get("lyric-lines"), get("lyric-layer"), get("lyric-status")) : null;
const cover = role === "cover" ? createCover(document, invalidate) : null;

let width = 0, height = 0, scale = 1;
let quality, reduced = false, fontWanted = "view";
let trackId = null, trackChange = -Infinity, previousTime = 0, lastTime = 0;
let playing = false, matchingPlayback = false, lines = noLines;
let sceneDirty = true, frameDirty = true, fading = false, loop;

function invalidate() {
  frameDirty = true;
  loop?.sync();
}

function layout() {
  width = innerWidth;
  height = innerHeight;
  const resolution = Math.min(2, dprOf()) * effectScale(quality);
  const suite = parseSuite(rawSuite, width, height);
  const screen = suite.screen;
  const eclipse = eclipsePlacement(suite.screens, options.values.eclipse_flow);
  space.place(effectPixels(width, resolution), effectPixels(height, resolution), screen, eclipse);
  get("space-fallback").hidden = space.ready;
  root.style.setProperty("--eclipse-x", (eclipse.x - screen.x) / screen.w * 100 + "%");
  root.style.setProperty("--eclipse-y", (eclipse.y - screen.y) / screen.h * 100 + "%");
  root.style.setProperty("--eclipse-rx", eclipse.radius / screen.w * 100 + "%");
  root.style.setProperty("--eclipse-ry", eclipse.radius / screen.h * 100 + "%");
  lyrics?.layout(width, height, scale);
  sceneDirty = true;
  invalidate();
}

function setPalette() {
  const palette = songPalette(ag.track, ag.settings, tokens);
  colours.set(palette.values, performance.now());
  root.style.setProperty("--eclipse-accent", palette.accent);
  root.style.setProperty("--eclipse-main", palette.main);
  cover?.setAccent(palette.accent);
  invalidate();
}

function settings() {
  const nextQuality = renderQuality(ag.settings);
  const nextScale = textScale(ag.settings, "eclipse");
  const nextReduced = forceReduced || motion.matches || ag.settings.reduced_motion === true;
  if (nextReduced !== reduced) {
    reduced = nextReduced;
    root.toggleAttribute("data-reduced-motion", reduced);
    if (reduced) lyrics?.reduceMotion();
    sceneDirty = true;
  }
  if (quality !== nextQuality || scale !== nextScale) {
    quality = nextQuality;
    scale = nextScale;
    layout();
  }
  root.toggleAttribute("data-full-line", fullLine(ag.settings));
  lyrics?.setWholeLine(fullLine(ag.settings));
  const font = lyricsFont(ag.settings);
  if (lyrics && font !== fontWanted) {
    fontWanted = font;
    loadLyricsFont(document.fonts, font).then(() => {
      if (fontWanted !== font) return;
      applyLyricsFontVars(font, root.style);
      lyrics.layout(width, height, scale);
    });
  }
  setPalette();
}

function playback() {
  matchingPlayback = !!ag.track && ag.playback?.track_id === trackId;
  playing = matchingPlayback && ag.playback.playing;
  sceneDirty = true;
  invalidate();
}

function lyricMessage() {
  const msg = ag.lyrics;
  // Timed lines, or plain lyrics laid out on an even share of the song: untimed lyrics are read as
  // text, as in every look.
  const timed = timedLines(ag.track, msg, ag.syncedLines);
  lines = timed || noLines;
  if (lyrics) {
    if (!timed) {
      lyrics.clear();
      // The shared wording (shared/lyricstatus.js), so every look says the same thing.
      lyrics.setStatus(statusOf({ connected: ag.connected, track: ag.track, lyrics: msg, syncedLines: ag.syncedLines }).text);
    } else if (!matchingPlayback) {
      lyrics.setStatus(GAP);
    }
  }
  sceneDirty = true;
  invalidate();
}

function trackMessage() {
  const id = ag.track?.id ?? null;
  if (id !== trackId) {
    trackId = id;
    trackChange = performance.now();
    previousTime = lastTime;
    lyrics?.clear();
    cover?.resetAudio();
  }
  cover?.setTrack(ag.track);
  setPalette();
  playback();
  lyricMessage();
}

function wanted() {
  const activePlayback = playing && (role !== "space" || (!reduced && space.ready));
  return frameDirty || activePlayback || fading || !!(cover && ag.track && !reduced);
}

function frame(now) {
  if (!gate(now)) return;
  frameDirty = false;
  const position = matchingPlayback ? ag.positionMs() : 0;
  const lyricPosition = lines.length && matchingPlayback ? ag.livePositionMs() : -Infinity;
  const index = lineIndexAt(lines, lyricPosition);
  let line = index >= 0 ? lines[index] : null;
  if (line && (lyricPosition >= line.end_ms || !hasText(line))) line = null;
  if (!lines.length || matchingPlayback) {
    lyrics?.draw(lines, index, line, lyricPosition, reduced);
    if (lines.length) {
      const drawable = Boolean(line || nextLyric(lines, index));
      lyrics?.setStatus(drawable ? "" : GAP);
    }
  }
  cover?.draw(now, position, playing, reduced);

  const wasFading = fading;
  fading = colours.active(now);
  const phase = Math.min(1, Math.max(0, (now - trackChange) / 1500));
  if (sceneDirty || fading || wasFading || (!reduced && (playing || phase < 1))) {
    // The song clock sets the pose, including after a seek or a hidden window
    // returning. Blend the old pose out when the song clock starts over.
    lastTime = previousTime * (1 - phase) + position * .001 * phase;
    const pulse = !reduced && playing ? linePulse(line, lyricPosition) : 0;
    space.draw(reduced ? 0 : lastTime, pulse, colours.step(now));
    sceneDirty = false;
    if (!reduced && phase < 1) frameDirty = true;
  }
}

options.on(layout);
ag.on("settings", settings);
ag.on("track", trackMessage);
ag.on("lyrics", lyricMessage);
// The wording follows the connection ("Waiting for Afterglow…"), so a connection change says its
// piece again (AG32).
ag.on("status", lyricMessage);
ag.on("playback", playback);
if (cover) ag.on("audio", (sample) => cover.setAudio(sample, performance.now()));
motion.addEventListener("change", settings);
addEventListener("resize", layout);
document.fonts.addEventListener("loadingdone", () => lyrics?.layout(width, height, scale));
addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
      event.target?.closest?.("input, textarea, select, [contenteditable], .ag-cb, .ag-qp")) return;
  if (event.key === "[" || event.key === "]") {
    ag.setOffset(ag.lyricsOffsetMs + (event.key === "[" ? -50 : 50));
    invalidate();
  }
});
settings();
trackMessage();
loop = startVisibleLoop(frame, { wanted });
