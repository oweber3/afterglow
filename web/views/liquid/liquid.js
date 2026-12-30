// Liquid: Stanza's poured kinetic lyric, played from the Afterglow live feed.
//
// The line is set centred in up to three rows. Each word flows out of the word before it as a
// thread of goo that pools into soft, blobby letters and firms up into crisp type as it is sung;
// when the line is done it sags, drips and drains away. The goo is metaballs: shapes are drawn on a
// layer that is blurred and then cut at an alpha threshold, so anything that touches merges.
//
// Ported from Stanza @ a98885b (MIT): Sources/LiquidStyle.swift (Metrics, Salt, LiquidScene,
// goo(_:color:shapes:), flow, thread, sag, thickText, balancedRows) and Sources/OverlayView.swift
// (StyleContext, seededUnit, Layout, LyricStyle.footprint). The numbers and the maths are in
// stanza.js; the notice is web/shared/third-party/stanza-LICENSE.txt.
//
// Afterglow wiring: the live feed and transport (shared/client.js via demo.js), word timing
// (shared/timing.js), the lyric font and size (shared/prefs.js, shared/fonts.js), the hover player
// bar and quick panel, the background layer, and the frame cap.
//
// Each frame is a closed-form function of the song position, so a seek or a pause draws exactly
// what the position says. The line clears 0.8 s after its last word, as Stanza's lineLinger does.
//
// Options: options.js (liquid_highlight, liquid_melt). URL: ?demo=1, ?motion=reduced,
// ?highlight=, ?melt=, ?bg=.

import { createClient } from "../../shared/demo.js";
import { autoHideCursor } from "../../shared/cursor.js";
import { startLoop, followQuality } from "../../shared/framecap.js";
import { renderQuality } from "../../shared/quality.js";
import { accentFor, lyricsFont, textScale, fullLine, AHEAD_OPACITY } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont, lyricsCanvasFont, lyricsFamily, lyricsWeight } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { mountBackdrop } from "../../shared/backdrop.js";
import { lineIndexAt, wordTimings } from "../../shared/timing.js";
import { GAP, statusWords } from "../../shared/lyricstatus.js";
import {
  BAND_HEIGHT, BAND_TOP, FOOTPRINT, LINGER_MS, METRICS,
  buildScene, crispAt, dripsOf, flowAt, flowingAt, meltAt, rgbOf, scrollAt, smooth,
} from "./stanza.js";
import { plainLineAt, plainLineWords, plainLines } from "./lines.js";
import { createWidthCache } from "./cache.js";
import { highlightFor, readOptions } from "./options.js";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const statusBox = $("status");
const currentText = $("current-text");

// The font Liquid draws in when the lyric font setting is "view": Stanza's SF Pro semibold
// (AppSettings.LyricFont.sfPro: systemFont(ofSize:weight: .semibold)), or the closest the player's
// type stack has on Windows.
const VIEW_FAMILY = "\"SF Pro Display\", \"Segoe UI Variable Display\", \"Segoe UI\", -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
const VIEW_WEIGHT = 600;

// The goo layer's resolution budget, in pixels. The blur costs by area and the cut is read back on
// the CPU, so a large lyric block is drawn a little smaller and scaled up; the blob is soft anyway.
const GOO_PIXELS = { full: 380_000, balanced: 170_000 };

const TEXT_COLOUR = "#fff"; // ColorSlot.text's default: white
const SHADOW = `rgba(0, 0, 0, ${METRICS.shadowOpacity})`;

const ag = createClient();
followQuality(ag); // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
mountQuickPanel(ag, { title: "Liquid", groups: viewQuickOptions("liquid"), bar: mountControlBar(ag) });

const params = new URLSearchParams(location.search);
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const motionOverride = params.get("motion") === "reduced";
autoHideCursor();


let options = readOptions(undefined, location.search);
let reduced = false;
let source = { status: "idle" };
let sourceDirty = true;
let measureDirty = true;
let scene = null;        // the line on screen: stanza.js buildScene()
let sceneIndex = -1;     // which line it was built for
let sceneDirty = true;   // the source, the look, the font or the size changed: build it again
let drawnIndex = -1;     // the line the canvas holds (-1 for none)
let drawnMs = NaN;       // and the position it was drawn for, in ms
let statusKey = "";
let view = { width: 0, height: 0 };
let pixelRatio = 1;
let colours = { highlight: [255, 255, 255], text: [255, 255, 255] };

// ---- the font: measuring the words and the baseline ------------------------------------------

const measurer = document.createElement("canvas").getContext("2d");
const widthCache = createWidthCache();   // "<direction>|<font>|<text>" -> width at 100 px
let fontSpec = "";
let spaceAt100 = 0;
let ascent = 0.95;              // of the em, from the measured font
let descent = 0.24;

function fontChoice() {
  const style = lyricsFont(ag.settings);
  const family = lyricsFamily(style) || VIEW_FAMILY;
  const weight = lyricsWeight(style, VIEW_WEIGHT);
  return { key: `${family}|${weight}`, spec: `${weight} 100px ${family}` };
}

function measureFont() {
  const { spec } = fontChoice();
  if (spec === fontSpec) return;
  fontSpec = spec;
  widthCache.clear();
  fontFor.size = 0;   // the canvas font string is stale too
  measurer.font = fontSpec;
  measurer.direction = "ltr";
  spaceAt100 = measurer.measureText(" ").width;
  const box = measurer.measureText("Hxg");
  ascent = (box.fontBoundingBoxAscent || 95) / 100;
  descent = (box.fontBoundingBoxDescent || 24) / 100;
}

// Stanza measures every word at 100 pt and scales the result to the size it needs, in the line's
// own direction (a right-to-left line shapes differently, and may be a hair wider).
function widthAt100(text, direction) {
  const key = `${direction}|${fontSpec}|${text}`;
  let value = widthCache.get(key);
  if (value === undefined) {
    measurer.font = fontSpec;
    measurer.direction = direction;
    value = widthCache.set(key, measurer.measureText(text).width);
  }
  return value;
}

const measure = {
  width: (text, size, direction = "ltr") => (widthAt100(text, direction) * size) / METRICS.measuringSize,
  space: (size) => (spaceAt100 * size) / METRICS.measuringSize,
};

// A Text view is centred on its line box: put the baseline where SwiftUI's anchor would.
function baselineFor(size) {
  return ((ascent - descent) / 2) * size;
}

// ---- look: options, colours, size ------------------------------------------------------------

// A probe resolves whatever CSS colour the option produced (a hex, or a color-mix).
const probe = document.createElement("div");
probe.setAttribute("aria-hidden", "true");
probe.style.cssText = "position:absolute;width:0;height:0;background:var(--hl);pointer-events:none;";
document.body.append(probe);

function viewScale() {
  return textScale(ag.settings, "liquid") * FOOTPRINT;
}

function updateLook() {
  options = readOptions(ag.settings, location.search);
  const { color, palette } = accentFor(ag.track, ag.settings);
  root.style.setProperty("--hl", highlightFor(options.highlight, color, palette));
  colours = {
    // The goo of the flow is the highlight colour, at Metrics.gooOpacity; the crisp text, and the
    // melt that drains out of it, are the text colour.
    highlight: rgbOf(getComputedStyle(probe).backgroundColor),
    text: rgbOf(TEXT_COLOUR),
  };
  reduced = motionOverride || motionPreference.matches || !!ag.settings?.reduced_motion;
  root.classList.toggle("reduced", reduced);
  measureDirty = true;
  sceneDirty = true;
}

// ---- the goo layer ----------------------------------------------------------------------------
// GraphicsContext.addFilter(.blur) then .alphaThreshold(min: 0.5, color:): shapes are drawn once
// into a layer, blurred as a whole, and every pixel left at half opacity or more becomes solid in
// the goo's colour. Canvas 2D has no alpha threshold of its own, so the layer is cut with a small
// SVG filter (`filter: url(#goo-cut)`, index.html): the blur and a hard cut on the alpha channel
// are one draw on the GPU, with no pixels read back on the CPU. A canvas that will not take an
// SVG filter draws the blurred layer in the goo's colour instead: soft goo, without the cut.

const layers = (() => {
  const shapes = document.createElement("canvas");
  const blurred = document.createElement("canvas");
  return {
    shapes, blurred,
    shapeCtx: shapes.getContext("2d"),
    blurCtx: blurred.getContext("2d"),
    sizeKey: "0x0",
  };
})();

const GOO_CUT = "url(#goo-cut)";

// A context that does not know an SVG filter leaves its filter at "none".
const gooCut = (() => {
  try {
    const probe = document.createElement("canvas").getContext("2d");
    probe.filter = GOO_CUT;
    return String(probe.filter).includes("goo-cut");
  } catch {
    return false;
  }
})();

function gooBudget() {
  return renderQuality(ag.settings) === "balanced" ? GOO_PIXELS.balanced : GOO_PIXELS.full;
}

function composite(region, colour, blurRadius, paint, alpha) {
  const { shapes, blurred, shapeCtx, blurCtx } = layers;
  const width = Math.max(1, Math.ceil(region.width));
  const height = Math.max(1, Math.ceil(region.height));
  const scale = Math.min(1, Math.sqrt(gooBudget() / (width * height)));
  const layerWidth = Math.max(1, Math.round(width * scale));
  const layerHeight = Math.max(1, Math.round(height * scale));

  const sizeKey = `${layerWidth}x${layerHeight}`;
  if (sizeKey !== layers.sizeKey) {
    layers.sizeKey = sizeKey;
    shapes.width = blurred.width = layerWidth;
    shapes.height = blurred.height = layerHeight;
  }

  shapeCtx.setTransform(1, 0, 0, 1, 0, 0);
  shapeCtx.clearRect(0, 0, layerWidth, layerHeight);
  shapeCtx.setTransform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
  shapeCtx.fillStyle = "#fff";
  paint(shapeCtx);

  // Blur the layer as a whole, then keep only what is left at half opacity or more, in one draw.
  const blur = Math.max(0.2, blurRadius * scale).toFixed(2);
  blurCtx.setTransform(1, 0, 0, 1, 0, 0);
  blurCtx.clearRect(0, 0, layerWidth, layerHeight);
  blurCtx.filter = gooCut ? `blur(${blur}px) ${GOO_CUT}` : `blur(${blur}px)`;
  blurCtx.drawImage(shapes, 0, 0);
  blurCtx.filter = "none";
  // Into the goo's colour, keeping the cut's alpha.
  blurCtx.globalCompositeOperation = "source-in";
  blurCtx.fillStyle = `rgb(${colour[0]}, ${colour[1]}, ${colour[2]})`;
  blurCtx.fillRect(0, 0, layerWidth, layerHeight);
  blurCtx.globalCompositeOperation = "source-over";

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(blurred, 0, 0, layerWidth, layerHeight, region.x, region.y, width, height);
  ctx.restore();
}

// ---- drawing the shapes (LiquidScene's flow, thread and sag) ----------------------------------

const DILATION = [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];

function shadowed(layer, on) {
  layer.shadowColor = on ? SHADOW : "transparent";
  layer.shadowBlur = on ? METRICS.shadowRadius : 0;
  layer.shadowOffsetY = on ? METRICS.shadowY : 0;
}

// The canvas font string for one size, kept until the size or the lyric font changes.
const fontFor = { size: 0, spec: "" };
// The line's base direction, set for every scene it draws: an Arabic or Hebrew line shapes from
// the right, and the measurement that laid it out must agree (stanza.js baseDirection).
let textDirection = "ltr";

function setText(layer, size) {
  if (size !== fontFor.size) {
    fontFor.size = size;
    fontFor.spec = lyricsCanvasFont(lyricsFont(ag.settings), VIEW_WEIGHT, size, VIEW_FAMILY);
  }
  layer.font = fontFor.spec;
  layer.textAlign = "left";
  layer.textBaseline = "alphabetic";
  if (layer.direction !== textDirection) layer.direction = textDirection;
}

// The word's text, thickened by drawing it a few times around its place (`swell` of the full
// amount), so its thin strokes survive the threshold.
function thickText(layer, text, x, y, size, swell = 1) {
  const reach = size * METRICS.dilation * swell;
  for (const [dx, dy] of DILATION) layer.fillText(text, x + dx * reach, y + dy * reach);
}

function disc(layer, x, y, radius) {
  if (!(radius > 0)) return;
  layer.beginPath();
  layer.arc(x, y, radius, 0, Math.PI * 2);
  layer.fill();
}

// A string of beads from `start` to `end`; on the threshold layer they read as one stretched
// thread that sags and narrows in the middle, as a pulled strand of liquid does.
function thread(layer, start, end, radius) {
  if (!(radius > 0.5)) return;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const beads = Math.max(2, Math.floor(length / (radius * METRICS.beadSpacing * 2)));
  const sag = Math.abs(end.x - start.x) * METRICS.threadSag;
  for (let bead = 0; bead <= beads; bead += 1) {
    const t = bead / beads;
    const arch = Math.sin(Math.PI * t);
    disc(layer, start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t + sag * arch,
      radius * (1 - METRICS.threadNeck * arch));
  }
}

// A word on its way in: a thread pulled from the word before it, whose bulging front spreads along
// the new word and leaves soft letters behind.
function drawFlow(layer, drop, position, size, motion) {
  const M = METRICS;
  const rect = drop.rect;
  const flow = flowAt(drop, position);
  const baseline = rect.y + rect.height / 2 + baselineFor(size);
  setText(layer, size);

  layer.save();
  layer.globalAlpha = 1 - flow.firming;
  layer.beginPath();
  if (drop.source && motion) {
    // The front runs from the previous word's edge to the end of this one, leaving the letters
    // behind it.
    layer.rect(rect.x - size, rect.y - size, rect.width * flow.spread + size, rect.height + 2 * size);
  } else {
    // A word that begins a row (or any word, with Reduce Motion) swells up in place from its middle.
    layer.rect(rect.x + rect.width / 2 - (rect.width * flow.spread) / 2 - size, rect.y - size,
      rect.width * flow.spread + 2 * size, rect.height + 2 * size);
  }
  layer.clip();
  thickText(layer, drop.text, rect.x, baseline, size);
  layer.restore();

  if (drop.source && motion) {
    thread(layer, drop.source, {
      x: rect.x + size * M.sourceInset,
      y: rect.y + rect.height / 2 + size * M.sourceDrop,
    }, size * M.threadRadius * flow.pinch);
    disc(layer, rect.x + rect.width * flow.spread, rect.y + rect.height / 2,
      size * M.frontRadius * Math.sqrt(1 - flow.progress));
  } else if (motion) {
    disc(layer, rect.x + rect.width / 2, rect.y + rect.height / 2,
      size * M.swellRadius * Math.sin(Math.PI * flow.progress));
  }
}

// A word melting: it slumps and stretches downwards, thins until it breaks up, and lets fall a drip
// or two.
function drawSag(layer, drop, index, melt, size) {
  const M = METRICS;
  const rect = drop.rect;
  layer.save();
  layer.globalAlpha = 1 - M.thinning * smooth((melt - M.thinFrom) / (1 - M.thinFrom));
  layer.translate(rect.x, rect.y + size * M.sag * melt * melt);
  layer.scale(1, 1 + M.droop * melt);
  setText(layer, size);
  thickText(layer, drop.text, 0, rect.height / 2 + baselineFor(size), size, smooth(melt / M.swellBy));
  layer.restore();

  for (const drip of dripsOf(drop, index, melt, size)) {
    disc(layer, drip.x, drip.y, drip.radius);
    thread(layer, { x: drip.x, y: drip.top }, { x: drip.x, y: drip.y }, drip.neck);
  }
}

// ---- the regions the goo covers (blur costs by area) ------------------------------------------

function growBox(box, other) {
  if (!box) return { ...other };
  return {
    x: Math.min(box.x, other.x),
    y: Math.min(box.y, other.y),
    right: Math.max(box.right, other.right),
    bottom: Math.max(box.bottom, other.bottom),
  };
}

function flowBox(drops, size) {
  let box = null;
  for (const drop of drops) {
    const rect = drop.rect;
    box = growBox(box, {
      x: rect.x - size,
      y: rect.y - size,
      right: rect.x + rect.width + size,
      bottom: rect.y + rect.height + size,
    });
    if (!drop.source) continue;
    const reach = size * (METRICS.threadRadius + 0.06);
    box = growBox(box, {
      x: drop.source.x - reach,
      y: drop.source.y - reach,
      right: drop.source.x + reach,
      bottom: drop.source.y + reach,
    });
    // The thread sags below both of its ends.
    const sag = Math.abs(drop.source.x - (rect.x + size * METRICS.sourceInset)) * METRICS.threadSag;
    box = { ...box, bottom: box.bottom + sag };
  }
  return box;
}

// A rect (or a box) cut to the band: Stanza's Canvas is exactly the band, so it clips there.
function clipRegion(rect) {
  const box = {
    x: rect.x,
    y: rect.y,
    right: rect.right ?? rect.x + rect.width,
    bottom: rect.bottom ?? rect.y + rect.height,
  };
  const top = view.height * BAND_TOP;
  const bandBottom = top + view.height * BAND_HEIGHT;
  const left = Math.max(0, Math.floor(box.x));
  const upper = Math.max(top, Math.floor(box.y));
  const right = Math.min(view.width, Math.ceil(box.right));
  const lower = Math.min(bandBottom, Math.ceil(box.bottom));
  const width = right - left;
  const height = lower - upper;
  return width >= 1 && height >= 1 ? { x: left, y: upper, width, height } : null;
}

// ---- one frame ---------------------------------------------------------------------------------

function drawLiquid(position) {
  const M = METRICS;
  const width = view.width;
  const height = view.height;
  const motion = !reduced;

  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!scene) return;
  textDirection = scene.direction;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, height * BAND_TOP, width, height * BAND_HEIGHT);
  ctx.clip();

  // The row the song has reached is the one in the middle of the band: a line taller than the band
  // pours through it a window of rows at a time as it is sung (stanza.js scrollAt), rather than
  // stopping after the rows that happen to fit.
  const scroll = scrollAt(scene, position);
  if (scroll) ctx.translate(0, scroll);

  const melt = meltAt(scene, position);
  const size = scene.fontSize;

  // lyrics_full_line: the words still to come wait in gray, and each hands over to its own letters
  // as they firm up.
  if (fullLine(ag.settings)) {
    ctx.fillStyle = `rgb(${colours.text[0]}, ${colours.text[1]}, ${colours.text[2]})`;
    setText(ctx, size);
    shadowed(ctx, true);
    for (const drop of scene.words) {
      const waiting = 1 - smooth((2 * (position - drop.firmStart)) / M.firmTime);
      if (waiting <= 0.002) continue;
      ctx.globalAlpha = AHEAD_OPACITY * waiting;
      ctx.fillText(drop.text, drop.rect.x, drop.rect.y + drop.rect.height / 2 + baselineFor(size));
    }
    ctx.globalAlpha = 1;
    shadowed(ctx, false);
  }

  const flowing = flowingAt(scene, position);
  if (flowing.length) {
    const region = clipRegion(flowBox(flowing, size));
    if (region) {
      shadowed(ctx, true);
      composite(region, colours.highlight, size * M.blur, (layer) => {
        for (const drop of flowing) drawFlow(layer, drop, position, size, motion);
      }, M.gooOpacity);
      shadowed(ctx, false);
    }
  }

  if (melt > 0 && motion) {
    // Draining: the melt fades out over its last 40%.
    const alpha = 1 - smooth((melt - M.drainFrom) / (1 - M.drainFrom));
    const region = alpha > 0 ? clipRegion(scene.frame) : null;
    if (region) {
      shadowed(ctx, true);
      composite(region, colours.text, size * M.blur, (layer) => {
        scene.words.forEach((drop, index) => {
          if (position >= drop.firmStart) drawSag(layer, drop, index, melt, size);
        });
      }, alpha);
      shadowed(ctx, false);
    }
  }

  // Crisp well before the goo has drained, so the goo is seen shrinking into solid letters rather
  // than a fade.
  const crisp = crispAt(melt, motion);
  if (crisp > 0) {
    ctx.fillStyle = `rgb(${colours.text[0]}, ${colours.text[1]}, ${colours.text[2]})`;
    setText(ctx, size);
    shadowed(ctx, true);
    for (const drop of scene.words) {
      if (position < drop.firmStart) continue;
      const opacity = crisp * smooth((2 * (position - drop.firmStart)) / M.firmTime);
      if (opacity <= 0.002) continue;
      ctx.globalAlpha = opacity;
      ctx.fillText(drop.text, drop.rect.x, drop.rect.y + drop.rect.height / 2 + baselineFor(size));
    }
    ctx.globalAlpha = 1;
    shadowed(ctx, false);
  }

  ctx.restore();
}

function clearCanvas() {
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
}

// ---- what there is to show ---------------------------------------------------------------------

function readSource() {
  const track = ag.track;
  if (!track) return { status: "idle" };
  const lyrics = ag.lyrics;
  if (!lyrics || lyrics.track_id !== track.id) return { track, status: "loading" };

  if (lyrics.status === "synced") {
    const lines = ag.syncedLines.map((line) => {
      const text = line.text?.trim() || "";
      return { text, start_ms: line.start_ms, end_ms: line.end_ms, words: text ? wordTimings(line) : [] };
    });
    if (lines.some((line) => line.words.length)) return { track, status: "synced", lines };
  } else if (lyrics.status === "plain") {
    // Lyrics without timing: a line at a time, shown whole, never word by word (lines.js).
    const texts = (lyrics.plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
    if (texts.length) return { track, status: "plain", lines: plainLines(texts, track.duration_ms) };
  } else if (lyrics.status === "loading" || lyrics.status === "instrumental") {
    return { track, status: lyrics.status };
  }
  return { track, status: "not_found" };
}

// Model.swift activeLine(at:): the line whose first word started most recently, until its linger
// runs out (a later line replaces it first, since the newest start wins).
function lineAt(positionMs) {
  const lines = source.lines;
  if (!lines || !lines.length) return null;
  const index = lineIndexAt(lines, positionMs);
  if (index < 0) return null;
  const line = lines[index];
  if (!line.words || !line.words.length) return null;
  if (positionMs >= line.words[line.words.length - 1].end_ms + LINGER_MS) return null;
  return { index, line };
}

// The line on screen at positionMs, or null in a gap. Unsynced lyrics are a line at a time with no
// gaps and no word timing, so they use their own timeline (lines.js).
function shownAt(positionMs) {
  if (!source.lines) return null;
  return source.status === "plain" ? plainLineAt(source.lines, positionMs) : lineAt(positionMs);
}

function buildFor(shown) {
  const plain = source.status === "plain";
  const next = source.lines[shown.index + 1];
  // A synced line's melt ends when the next line's first word starts, not when its line does.
  const nextStart = next ? (next.words?.[0] ? next.words[0].start_ms : next.start_ms) / 1000 : Infinity;
  return buildScene({
    words: plain ? plainLineWords(shown.line)
      : shown.line.words.map((word) => ({ text: word.text, start: word.start_ms / 1000, end: word.end_ms / 1000 })),
    canvas: { width: view.width, height: view.height },
    band: view.height * BAND_HEIGHT,
    scale: viewScale(),
    measure,
    nextStart,
    offsetX: 0,
    offsetY: view.height * BAND_TOP,
    lineIndex: shown.index,
    meltAllowed: options.melt,
    plain,
  });
}

function addText(className, text) {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = text;
  statusBox.append(element);
}

function showStatus() {
  const track = source.track;
  // The wording is part of the key: it follows the connection ("Waiting for Afterglow…" becomes
  // "Nothing playing"), so a page that was told the app is up says so (AG32).
  const words = statusWords(source.status, ag.connected);
  const key = [words, track?.title, track?.artist].join("\n");
  if (!statusBox.hidden && key === statusKey) return;
  statusKey = key;
  statusBox.hidden = false;
  statusBox.replaceChildren();
  if (track?.title) addText("status-title", track.title);
  if (track?.artist) addText("status-artist", track.artist);
  addText("status-text", words);
  const spoken = [track?.title, track?.artist, words].filter(Boolean).join(". ");
  if (currentText.textContent !== spoken) currentText.textContent = spoken;
}

function hideStatus() {
  if (statusBox.hidden) return;
  statusBox.hidden = true;
  statusKey = "";
}

// A gap between two lines of a song whose lyrics are known: nothing is poured (the canvas keeps the
// goo of the last line until it melts away), and the dots say the song is still going rather than
// leaving the screen empty. Before the first line it is the same picture.
function showGap() {
  const key = "gap|";
  if (!statusBox.hidden && key === statusKey) return;
  statusKey = key;
  statusBox.hidden = false;
  statusBox.replaceChildren();
  addText("status-text gap", GAP);
}

// ---- every frame -------------------------------------------------------------------------------

// Only cheap checks run unless something changed: the line on screen, or the position the frame is
// drawn for. A paused song holds the frame it has (nothing is drawn at all), and so does a long
// instrumental between two lines. The backdrop's drifting fields keep moving above it either way:
// they are posed here (shared/backdrop.js, `stepped`), on this view's own 30 Hz clock, so they land
// in a frame the view draws anyway. On a loop of their own they land in other frames, and the page
// is drawn twice as often for the same picture.
const DRIFT_STEP_MS = 1000 / 30;
let driftAt = -Infinity;
startLoop((now) => {
  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }
  if (sourceDirty) {
    source = readSource();
    sourceDirty = false;
    measureDirty = true;
    sceneDirty = true;
  }
  if (measureDirty) {
    measureFont();
    measureDirty = false;
    sceneDirty = true;
  }

  const positionMs = ag.livePositionMs();
  const shown = shownAt(positionMs);
  const index = shown ? shown.index : -1;
  const ms = Math.round(positionMs);
  if (!sceneDirty && index === drawnIndex && ms === drawnMs) return;
  drawnIndex = index;
  drawnMs = ms;
  const rebuild = sceneDirty;
  sceneDirty = false;

  if (!shown) {
    // Nothing before the first line and nothing in a gap: only a song without lyrics has a note.
    if (scene) {
      scene = null;
      sceneIndex = -1;
      clearCanvas();
    }
    if (source.lines) {
      // A gap between two lines (or the intro before the first one): the dots, never a blank page.
      showGap();
      if (currentText.textContent !== GAP) currentText.textContent = GAP;
    } else {
      showStatus();
    }
    return;
  }

  hideStatus();
  if (rebuild || index !== sceneIndex) {
    scene = buildFor(shown);
    sceneIndex = index;
    const spoken = shown.line.text || "";
    if (currentText.textContent !== spoken) currentText.textContent = spoken;
  }
  drawLiquid(positionMs / 1000);
});

// ---- feed events ------------------------------------------------------------------------------

ag.on("track", () => {
  sourceDirty = true;
  updateLook();
});
ag.on("lyrics", () => { sourceDirty = true; });
// A connection change changes what there is to say when no song is playing (Waiting for
// Afterglow…), and the note is built with the source (AG32).
ag.on("status", () => { sourceDirty = true; });
ag.on("settings", () => {
  sourceDirty = true;
  updateLook();
});
motionPreference.addEventListener("change", updateLook);

// lyrics_font: load the font first, then measure the words again.
let fontWanted = "view";
ag.on("settings", () => {
  const wanted = lyricsFont(ag.settings);
  if (wanted === fontWanted) return;
  fontWanted = wanted;
  loadLyricsFont(document.fonts, wanted).then(() => {
    if (fontWanted !== wanted) return;
    applyLyricsFontVars(wanted, root.style);
    fontSpec = "";      // the family may have only just arrived: measure it again
    measureDirty = true;
    sceneDirty = true;
  });
});
if (document.fonts) {
  document.fonts.addEventListener("loadingdone", () => {
    fontSpec = "";
    measureDirty = true;
    sceneDirty = true;
  });
}

function resize() {
  view = { width: window.innerWidth, height: window.innerHeight };
  pixelRatio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const width = Math.round(view.width * pixelRatio);
  const height = Math.round(view.height * pixelRatio);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  measureDirty = true;
  sceneDirty = true;
}
window.addEventListener("resize", resize);
new ResizeObserver(resize).observe(document.documentElement);

window.addEventListener("keydown", (event) => {
  if (event.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  if (event.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

resize();
updateLook();

// background behind the view (settings.liquid_background: black, art, color or cover)
const backLayer = mountBackdrop(ag, "liquid", { reduced: () => reduced, stepped: true });
