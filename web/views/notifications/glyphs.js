// The symbols Notifications draws: Stanza uses Apple's SF Symbols for an item's app glyph and for
// the picture a lyric word brings (Sources/WordVisuals.swift). Those symbol images may not be
// copied, so this port draws Afterglow's own platform-neutral symbol set instead: the Lucide
// icons the shared icon table (web/shared/icons.js) already gives every view, turned into canvas
// paths. Same names, same idea, no Apple asset.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b; the full MIT notice is in web/shared/third-party/stanza-LICENSE.txt. Lucide's ISC
// notice ships with the icons in web/shared/icons/LICENSE.

import { iconFor, loadIconData, cleanWord } from "../../shared/icons.js";

const ICON_DIR = new URL("../../shared/icons/", import.meta.url);
const UNITS = 24;             // every Lucide icon is drawn in a 24-unit box of its own
const STROKE = 2.05;          // Lucide's own 2 units, a touch heavier to hold up on a small tile
const WOBBLE_DECAY = 0.17;    // NotificationsStyle.swift: NotifyReveal.glyphDecay
const WOBBLE_OMEGA = 12.0;    // NotifyReveal.glyphOmega
const WOBBLE_DEGREES = 14.0;  // NotifyReveal.glyphDegrees
const MIN_SCALE = 0.05;

const paths = new Map();      // name -> Path2D[] | null (loading or unavailable)
const wordCache = new Map();  // lyric word -> symbol name | null
let iconData = null;
let picturesRequested = false;

// MARK: Loading

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function attributes(source) {
  const out = {};
  const re = /([a-zA-Z-]+)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = re.exec(source))) out[match[1]] = match[2];
  return out;
}

// The Lucide files are plain SVG: paths, circles, lines, rects and polygons. Their `d` strings
// are valid canvas path data, so turning one into a Path2D needs no SVG parser.
export function parseSymbol(svgText) {
  const out = [];
  const body = String(svgText).replace(/<!--[\s\S]*?-->/g, "");
  const elements = /<(path|circle|ellipse|line|rect|polyline|polygon)\b([^>]*)>/g;
  let match;
  while ((match = elements.exec(body))) {
    const kind = match[1];
    const a = attributes(match[2]);
    if (kind === "path") {
      if (a.d) out.push(new Path2D(a.d));
      continue;
    }
    const path = new Path2D();
    if (kind === "circle") {
      path.arc(number(a.cx), number(a.cy), number(a.r), 0, Math.PI * 2);
    } else if (kind === "ellipse") {
      path.ellipse(number(a.cx), number(a.cy), number(a.rx), number(a.ry), 0, 0, Math.PI * 2);
    } else if (kind === "line") {
      path.moveTo(number(a.x1), number(a.y1));
      path.lineTo(number(a.x2), number(a.y2));
    } else if (kind === "rect") {
      const x = number(a.x);
      const y = number(a.y);
      const width = number(a.width);
      const height = number(a.height);
      const r = Math.min(number(a.rx, 0), width / 2, height / 2);
      if (r > 0) path.roundRect(x, y, width, height, r);
      else path.rect(x, y, width, height);
    } else {
      // polyline / polygon
      const points = String(a.points || "").trim().split(/[\s,]+/).map(Number);
      for (let index = 0; index + 1 < points.length; index += 2) {
        if (index === 0) path.moveTo(points[index], points[index + 1]);
        else path.lineTo(points[index], points[index + 1]);
      }
      if (kind === "polygon") path.closePath();
    }
    out.push(path);
  }
  return out;
}

// A tiny built-in music note, used when the shared icon files cannot be fetched (a page opened
// from disk, for one): every item still gets the glance row's own symbol rather than a blank tile.
function fallbackSymbol() {
  const head = new Path2D();
  head.ellipse(9.2, 17.4, 3.7, 2.9, -0.38, 0, Math.PI * 2);
  const stem = new Path2D();
  stem.moveTo(12.6, 17.2);
  stem.lineTo(12.6, 5.4);
  stem.quadraticCurveTo(16.2, 6.2, 17.4, 9.4);
  return [head, stem];
}

// Built on the first miss, not at import: Path2D lives in a page, not in Node, and the painter
// module has to import in both (tests/test_notifications.mjs parses it).
const FALLBACK_NAMES = new Set(["music"]);
let fallbacks = null;

function fallbackPaths(name) {
  if (!FALLBACK_NAMES.has(name)) return null;
  if (fallbacks === null) fallbacks = new Map([["music", fallbackSymbol()]]);
  return fallbacks.get(name) || null;
}

export function symbolPaths(name) {
  return paths.get(name) || fallbackPaths(name);
}

// A symbol or a word picture arrives after the first frames are drawn. The view skips frames that
// would draw exactly what the last one drew (notifications.js), so it has to be told when what it
// can draw has changed.
const listeners = new Set();

// How many times what this module can draw has changed: a symbol that finished loading, the word
// table that arrived. A view that keeps a picture of a card keeps this number in its key, so a
// glyph that turns up after the picture was drawn is drawn into a new one.
let revision = 0;

export function glyphsRevision() {
  return revision;
}

export function onGlyphsChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function announce() {
  revision += 1;
  for (const fn of listeners) {
    try {
      fn();
    } catch { /* a view that is closing */ }
  }
}

export async function loadSymbol(name) {
  if (paths.has(name)) return paths.get(name);
  paths.set(name, null);
  try {
    const response = await fetch(new URL(`${name}.svg`, ICON_DIR));
    if (!response.ok) return null;
    const symbol = parseSymbol(await response.text());
    if (symbol.length) {
      paths.set(name, symbol);
      announce();
    }
    return paths.get(name);
  } catch {
    return null;
  }
}

export function preloadSymbols(names) {
  return Promise.all(names.map((name) => loadSymbol(name)));
}

// MARK: Word pictures (NotificationsPlan.swift resolves these once per plan; here the painter asks
// a small cache, so a picture that arrives late appears without rebuilding the song's plan)

// Start loading the shared word -> icon table. Words shorter than three letters never get one.
export function loadWordPictures() {
  if (picturesRequested) return;
  picturesRequested = true;
  loadIconData()
    .then((data) => {
      iconData = data;
      wordCache.clear();
      announce();
    })
    .catch(() => { /* no pictures: the app glyphs remain */ });
}

export function wordPicture(text) {
  if (!iconData) return null;
  if (wordCache.has(text)) return wordCache.get(text);
  const cleaned = cleanWord(text);
  let name = null;
  if (cleaned.length >= 3) {
    const file = iconFor(text, iconData);
    if (file) name = file.replace(/^icons\//, "").replace(/\.svg$/, "");
  }
  wordCache.set(text, name);
  return name;
}

// MARK: Drawing

// The box a symbol is drawn in: its own 24-unit outline, scaled to `size`, and centred on the
// `centre` the caller asked for. Every glyph in this look is placed by its middle - the widget's
// header glyph, a banner's tile glyph, the glance's note - so the box, not its top-left corner, is
// what has to land on that middle, or the icon sits down and right of the text beside it.
export function symbolBox(centre, size) {
  return { x: centre.x - size / 2, y: centre.y - size / 2, width: size, height: size };
}

// An SF Symbol in the source is a font glyph; here a symbol is its 24-unit outline drawn as a
// stroke, scaled into the same box. `age` (seconds since it appeared) gives the landing wobble.
export function drawSymbol(ctx, name, size, opacity, age, centre, motion, colour = "#fff") {
  const symbol = symbolPaths(name);
  if (!symbol) {
    if (!paths.has(name)) loadSymbol(name);
    return false;
  }
  const swing = Number.isFinite(age) && age >= 0
    ? motion * Math.exp(-age / WOBBLE_DECAY) * Math.cos(WOBBLE_OMEGA * age)
    : 0;
  const scale = Math.max(MIN_SCALE, 1 - 0.5 * swing);
  const box = symbolBox(centre, size);
  ctx.save();
  ctx.globalAlpha *= Math.min(Math.max(opacity, 0), 1);
  ctx.translate(centre.x, centre.y);
  ctx.rotate((WOBBLE_DEGREES * swing * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.scale(box.width / UNITS, box.height / UNITS);
  // The outline starts at its own top-left corner, so the corner goes half a box up and left of the
  // centre: the symbol's middle is then the centre, whatever size it is drawn at.
  ctx.translate(-UNITS / 2, -UNITS / 2);
  ctx.strokeStyle = colour;
  ctx.lineWidth = STROKE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const path of symbol) ctx.stroke(path);
  ctx.restore();
  return true;
}
