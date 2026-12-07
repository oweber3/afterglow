'use strict';
// Home window: pure main-process helpers (no Electron). The screens the
// window draws, and the messages main sends it.

const { monitorsForWindow } = require('./settingsbridge');

// What the user calls a screen: the display's own name (Electron's Display.label,
// e.g. "DELL U2720Q" or "Built-in Retina Display"), else "Screen N". The
// backend's own monitor name stays `name` (it names the device, e.g. "Display 1").
function screenName(entry) {
  const d = entry.display && entry.display.electron ? entry.display.electron : entry.display;
  const label = d && typeof d.label === 'string' ? d.label.trim() : '';
  return label || `Screen ${entry.number}`;
}

// Is this the main screen? Electron's own answer when the monitor is matched to a
// display, else the backend's (`monitors` messages carry a primary flag).
function screenPrimary(entry) {
  const d = entry.display;
  if (d && typeof d.primary === 'boolean') return d.primary;
  return Boolean(entry.primary);
}

// The monitors as the home window draws them: position and size (physical
// pixels, for the small picture), number, view, and whether it would show a
// lyric window. From the backend's `monitors` message with the app's own
// changes on top; with the built-in defaults (no `monitors` message), from
// Electron's displays.
// Returns [{ id, number, name, displayName, primary, view, active, x, y, width, height }].
function screensForHome(layout, monitorsMsg) {
  if (!layout || !Array.isArray(layout.entries)) return [];
  const rects = new Map();
  const merged = monitorsForWindow(monitorsMsg, layout);
  for (const m of (merged && merged.monitors) || []) {
    if (m && typeof m.id === 'string' && [m.x, m.y, m.width, m.height].every(Number.isFinite)) {
      rects.set(m.id, { x: m.x, y: m.y, width: m.width, height: m.height });
    }
  }
  const out = [];
  for (const e of layout.entries) {
    const r = rects.get(e.id) || (e.display && e.display.physical) || null;
    if (!r) continue;
    out.push({
      id: e.id,
      number: e.number,
      name: e.name,
      displayName: screenName(e),
      primary: screenPrimary(e),
      view: e.view,
      active: Boolean(e.active && e.display),
      x: r.x, y: r.y, width: r.width, height: r.height,
    });
  }
  return out;
}

// Backend process state for the home window: 'starting' (first start, not
// answering yet), 'running', 'restarting' (stopped unexpectedly, being
// started again) or 'failed' (gave up).
const BACKEND_STATES = ['starting', 'running', 'restarting', 'failed'];

// main -> home page messages:
//   { type: 'snapshot', app, status, track, playback, connected }
//   { type: 'app', ...app }          (app state below)
//   { type: 'status' | 'track' | 'playback', ... } (feed messages)
//   { type: 'connection', connected }
// app: { fullScreen, backend, screens, hotkeys, introOpen, setup, closeQuits,
//        mock, port, notice, platform, favourites, canOpenPlayer, update }
//        notice: null | 'no-screens'
//        screens: [{ id, number, name, displayName, primary, view, active, x, y, width, height }]
//                 (displayName: what the user calls the display, "Screen 2" when it
//                 has no name; primary: the main screen; name: the backend's own)
//        favourites: the starred looks, in the order they were starred (lib/favourites.js)
//        canOpenPlayer: this platform can open Apple Music (the page shows the button)
//        update: null | { text, button } (a new version: lib/updates.js updateText)
//        platform: process.platform ("darwin": Mac wording)
//        channel: 'stable' | 'dev' (Afterglow Dev: lib/channel.js)
//        logo: the logo's arc as a PNG data URL (lib/logo.js)
//        setup: show the first-time setup instead of the home page
//        version: the app's version (shown next to "What's new")
//        whatsNew: null | { id, mode: 'update' | 'history', versions } (lib/whatsnew.js):
//                  the page opens the What's new dialog once per id, and sends
//                  'whatsNewSeen' ({id}) when it closes
function appMessage(app) {
  return { type: 'app', ...app };
}

module.exports = { screensForHome, BACKEND_STATES, appMessage };
