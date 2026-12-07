'use strict';
// Eclipse's suite: which role each screen showing it gets, and the `suite` URL
// parameter every Eclipse window is opened with (docs/agents/eclipse-contract.md).
// Pure functions, no Electron.
//
// A screen is {id, name, bounds: {x, y, width, height}, primary}. name is the
// monitor's own EDID name (the backend's `monitors` message), bounds Electron's
// display.bounds in desktop DIP coordinates. diagonalInches is optional: nothing
// sends it today (the monitors message has no panel size), so the TV size rule
// only fires for a caller that has one.

// The view that spans several screens: its windows are told about each other.
const SUITE_VIEW = 'eclipse';
const SUITE_VERSION = 1;

// A screen that is a TV by its own name (the size rule is the second half of isTvDisplay).
const TV_NAME = /\b(tv|television)\b|bravia|vizio|hisense|tcl|oled\d/i;
const TV_MIN_DIAGONAL_IN = 40;

const area = (screen) => screen.bounds.width * screen.bounds.height;
const isPortrait = (screen) => screen.bounds.height > screen.bounds.width;

// Desktop order: left to right, then top to bottom, the id breaking a tie, so the
// answer never depends on the order the displays were listed in.
function byPosition(a, b) {
  return a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function usable(screen) {
  const b = screen && screen.bounds;
  return Boolean(screen) && typeof screen.id === 'string' && Boolean(b)
    && [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n));
}

// True when a screen looks like a TV: its name says so, or its physical size is known
// and its diagonal is 40 inches or more.
function isTvDisplay(display) {
  if (!display || typeof display !== 'object') return false;
  if (typeof display.name === 'string' && TV_NAME.test(display.name)) return true;
  const inches = display.diagonalInches;
  return typeof inches === 'number' && Number.isFinite(inches) && inches >= TV_MIN_DIAGONAL_IN;
}

// The role of each screen showing Eclipse: Map(id -> 'lyrics' | 'cover' | 'space').
// displays: every screen currently showing Eclipse, this one included.
function assignRoles(displays) {
  const screens = (Array.isArray(displays) ? displays : []).filter(usable).sort(byPosition);
  const roles = new Map();
  if (!screens.length) return roles;
  if (screens.length === 1) {
    roles.set(screens[0].id, 'lyrics');
    return roles;
  }

  // lyrics: the primary display if it shows Eclipse and is landscape, otherwise the
  // largest landscape screen; if all are portrait, the largest (ties: leftmost).
  const landscape = screens.filter((s) => !isPortrait(s));
  const largest = (list) => list.reduce((best, s) => (area(s) > area(best) ? s : best));
  const lyrics = screens.find((s) => s.primary && !isPortrait(s)) || largest(landscape.length ? landscape : screens);
  roles.set(lyrics.id, 'lyrics');

  // cover: the first portrait screen that is not the lyrics screen, otherwise the
  // remaining screen with the smallest area (ties: leftmost).
  const rest = screens.filter((s) => s.id !== lyrics.id);
  const cover = rest.find(isPortrait) || rest.reduce((best, s) => (area(s) < area(best) ? s : best));
  roles.set(cover.id, 'cover');

  // every other screen: the space alone, with no text
  for (const s of screens) if (!roles.has(s.id)) roles.set(s.id, 'space');
  return roles;
}

// The `suite` query parameter for one Eclipse window: "suite=<encodeURIComponent(JSON)>".
// screens: every screen showing Eclipse, this one included ([{id, name, bounds, primary}]);
// monitorId: the screen this window is on. The same screens, bounds, roles and TV flags
// always give the same string, so a window only reloads when its suite data changes.
function suiteParam(screens, monitorId) {
  const list = (Array.isArray(screens) ? screens : []).filter(usable).sort(byPosition);
  const roles = assignRoles(list);
  const suite = {
    v: SUITE_VERSION,
    me: monitorId,
    screens: list.map((s) => ({
      id: s.id,
      role: roles.get(s.id),
      x: s.bounds.x,
      y: s.bounds.y,
      w: s.bounds.width,
      h: s.bounds.height,
      tv: isTvDisplay(s),
    })),
  };
  return `suite=${encodeURIComponent(JSON.stringify(suite))}`;
}

module.exports = { SUITE_VIEW, SUITE_VERSION, TV_NAME, TV_MIN_DIAGONAL_IN, isTvDisplay, assignRoles, suiteParam };
