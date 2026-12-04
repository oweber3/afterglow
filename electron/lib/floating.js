'use strict';
// Floating lyrics: the rules (no Electron). A small see-through, always-on-top
// window with the current and next lyric line, which can be dragged, resized
// and set to click-through. floating/index.js applies these.
//
// Its preferences live in config.json under desktop_app.floating_lyrics
// (lib/appprefs.js stores them):
//
//   "floating_lyrics": {
//     "open_on_start": false,   // open it when Afterglow starts
//     "click_through": false,   // clicks go to the window underneath
//     "font_size": 28,          // current line, in px (14..72); the next line is smaller
//     "opacity": 0.6,           // the soft backing behind the text (0 = none .. 1 = solid)
//     "positions": { "2560x1440@0,0": { "x": 920, "y": 1180, "width": 720, "height": 150 } },
//     "last_monitor": "2560x1440@0,0"   // the monitor it was last on (a positions key)
//   }
//
// Positions are kept per monitor (keyed by the monitor's place and size), so
// it comes back where it was on that monitor.

const DEFAULTS = Object.freeze({
  open_on_start: false,
  click_through: false,
  font_size: 28,
  opacity: 0.6,
  positions: Object.freeze({}),
  last_monitor: null,
});

const FONT_MIN = 14;
const FONT_MAX = 72;
// The tray's text size choices.
const FONT_SIZES = Object.freeze([
  { label: 'Small', px: 20 },
  { label: 'Medium', px: 28 },
  { label: 'Large', px: 38 },
  { label: 'Extra large', px: 52 },
]);
// The tray's backing choices (opacity of the backing behind the text).
const OPACITIES = Object.freeze([
  { label: 'None (text only)', value: 0 },
  { label: 'Light', value: 0.35 },
  { label: 'Medium', value: 0.6 },
  { label: 'Strong', value: 0.85 },
]);
const FONT_STEP = 4; // the window's A- / A+ buttons

const MIN_SIZE = Object.freeze({ width: 260, height: 90 });
const MAX_POSITIONS = 12; // monitors remembered
const MARGIN = 8; // kept between the window and the screen edge when it is placed for you

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function cleanFontSize(v) {
  return finite(v) ? Math.round(clamp(v, FONT_MIN, FONT_MAX)) : DEFAULTS.font_size;
}

function cleanOpacity(v) {
  return finite(v) ? Math.round(clamp(v, 0, 1) * 100) / 100 : DEFAULTS.opacity;
}

function cleanRect(r) {
  if (!isObj(r) || ![r.x, r.y, r.width, r.height].every(finite)) return null;
  if (r.width < 1 || r.height < 1) return null;
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

const KEY_RE = /^-?\d+x-?\d+@-?\d+,-?\d+$/;

// A full, valid preferences object from anything (bad values: the default).
function sanitizeFloating(v) {
  const src = isObj(v) ? v : {};
  const positions = {};
  if (isObj(src.positions)) {
    for (const [k, r] of Object.entries(src.positions).slice(-MAX_POSITIONS)) {
      const c = cleanRect(r);
      if (c && KEY_RE.test(k)) positions[k] = c;
    }
  }
  const last = typeof src.last_monitor === 'string' && positions[src.last_monitor] ? src.last_monitor : null;
  return {
    open_on_start: typeof src.open_on_start === 'boolean' ? src.open_on_start : DEFAULTS.open_on_start,
    click_through: typeof src.click_through === 'boolean' ? src.click_through : DEFAULTS.click_through,
    font_size: cleanFontSize(src.font_size),
    opacity: cleanOpacity(src.opacity),
    positions,
    last_monitor: last,
  };
}

// A monitor's key: its place and size (Electron display bounds, in DIPs).
function displayKey(display) {
  const b = display && display.bounds;
  if (!b) return null;
  return `${Math.round(b.width)}x${Math.round(b.height)}@${Math.round(b.x)},${Math.round(b.y)}`;
}

function areaOf(display) {
  return display.workArea || display.bounds;
}

function centre(r) {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

function contains(r, p) {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

// The display a window is on: the one holding its centre, else the nearest.
function displayForBounds(displays, bounds) {
  if (!Array.isArray(displays) || !displays.length || !bounds) return null;
  const c = centre(bounds);
  const inside = displays.find((d) => d.bounds && contains(d.bounds, c));
  if (inside) return inside;
  let best = null;
  let bestD = Infinity;
  for (const d of displays) {
    if (!d.bounds) continue;
    const dc = centre(d.bounds);
    const dist = (dc.x - c.x) ** 2 + (dc.y - c.y) ** 2;
    if (dist < bestD) { bestD = dist; best = d; }
  }
  return best;
}

// The height that fits two lines of text at this font size (plus padding).
function heightFor(fontSize) {
  return Math.round(fontSize * 1.25 + fontSize * 0.62 * 1.3 + fontSize * 1.4 + 24);
}

// Where it opens on a display it has no saved place for: bottom centre of the
// work area, 60% wide (at most 760 px).
function defaultBounds(display, fontSize = DEFAULTS.font_size) {
  const a = areaOf(display);
  const width = Math.round(Math.max(MIN_SIZE.width, Math.min(760, a.width * 0.6)));
  const height = Math.max(MIN_SIZE.height, Math.min(heightFor(fontSize), a.height - 2 * MARGIN));
  return {
    x: Math.round(a.x + (a.width - width) / 2),
    y: Math.round(a.y + a.height - height - Math.min(80, a.height * 0.08)),
    width,
    height,
  };
}

// Keeps a window on its area: no bigger than the area, and fully inside it.
function clampToArea(bounds, area, min = MIN_SIZE) {
  const width = Math.round(clamp(bounds.width, Math.min(min.width, area.width), area.width));
  const height = Math.round(clamp(bounds.height, Math.min(min.height, area.height), area.height));
  return {
    x: Math.round(clamp(bounds.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(bounds.y, area.y, area.y + area.height - height)),
    width,
    height,
  };
}

// Where to open: the monitor it was last on (if still connected) at its saved
// place there; else the primary monitor (its saved place there, or the default).
function placeOnOpen(displays, prefs) {
  const p = sanitizeFloating(prefs);
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.bounds) : [];
  if (!list.length) return null;
  const byKey = (k) => list.find((d) => displayKey(d) === k) || null;
  const last = p.last_monitor ? byKey(p.last_monitor) : null;
  const display = last || list.find((d) => d.primary) || list[0];
  const saved = p.positions[displayKey(display)];
  const area = areaOf(display);
  return clampToArea(saved || defaultBounds(display, p.font_size), area);
}

// The preferences after the window moved or resized: its place on the
// monitor it is now on, which becomes the last monitor.
function rememberBounds(prefs, displays, bounds) {
  const p = sanitizeFloating(prefs);
  const rect = cleanRect(bounds);
  const display = rect ? displayForBounds(displays, rect) : null;
  const key = display ? displayKey(display) : null;
  if (!key) return p;
  const positions = { ...p.positions };
  delete positions[key]; // re-added last: the most recently used are kept
  positions[key] = rect;
  const keys = Object.keys(positions);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_POSITIONS))) delete positions[k];
  return { ...p, positions, last_monitor: key };
}

// Dragging (main.js polls the cursor while a button is held in the window).
function movedBounds(start, cursorStart, cursorNow) {
  return {
    x: Math.round(start.x + cursorNow.x - cursorStart.x),
    y: Math.round(start.y + cursorNow.y - cursorStart.y),
    width: start.width,
    height: start.height,
  };
}

// Resizing from the bottom-right grip.
function resizedBounds(start, cursorStart, cursorNow, min = MIN_SIZE) {
  return {
    x: start.x,
    y: start.y,
    width: Math.round(Math.max(min.width, start.width + cursorNow.x - cursorStart.x)),
    height: Math.round(Math.max(min.height, start.height + cursorNow.y - cursorStart.y)),
  };
}

// The A- / A+ buttons: one step, kept in range.
function stepFont(px, dir) {
  return cleanFontSize(cleanFontSize(px) + (dir < 0 ? -FONT_STEP : FONT_STEP));
}

// What the page needs (sent over IPC).
function pageState(prefs, hotkeys = {}) {
  const p = sanitizeFloating(prefs);
  return {
    fontSize: p.font_size,
    opacity: p.opacity,
    clickThrough: p.click_through,
    keys: { toggle: hotkeys.toggle || null, clickThrough: hotkeys.clickThrough || null },
  };
}

module.exports = {
  DEFAULTS,
  FONT_MIN,
  FONT_MAX,
  FONT_SIZES,
  OPACITIES,
  MIN_SIZE,
  MAX_POSITIONS,
  sanitizeFloating,
  displayKey,
  displayForBounds,
  defaultBounds,
  clampToArea,
  placeOnOpen,
  rememberBounds,
  movedBounds,
  resizedBounds,
  stepFont,
  pageState,
};
