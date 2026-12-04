'use strict';
// Home window: pure main-process helpers (no Electron). The screens the
// window draws, and the messages main sends it.

const { monitorsForWindow } = require('./settingsbridge');

// The monitors as the home window draws them: position and size (physical
// pixels, for the small picture), number, view, and whether it would show a
// lyric window. From the backend's `monitors` message with the app's own
// changes on top; with the built-in defaults (no `monitors` message), from
// Electron's displays.
// Returns [{ id, number, name, view, active, x, y, width, height }].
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
//        mock, port, notice, platform, update }   notice: null | 'no-screens'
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
