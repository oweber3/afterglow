'use strict';
// Settings window: pure main-process helpers (no Electron). IPC channel
// names and message shapes, window placement, the startup (login item)
// command line, and the monitors list the window shows.

const { LOGIN_ARG } = require('./appstate');

// IPC channels. The preload scripts (settings/preload.js, viewpreload.js,
// home/preload.js) repeat these strings because sandboxed preloads can't
// require local files; test/settings.test.js checks they match.
const CHANNELS = Object.freeze({
  // settings page <-> main
  ready: 'settings:ready',         // page -> main: send me a snapshot
  msg: 'settings:msg',             // main -> page: a message (see shapes below)
  set: 'settings:set',             // page -> main: a set_settings patch
  loginItem: 'settings:login-item', // page -> main (invoke): {openAtLogin} -> login item state
  appPrefs: 'settings:app-prefs',   // page -> main (invoke): prefs patch -> prefs (lib/appprefs.js)
  updates: 'settings:updates',      // page -> main (invoke): {action: 'check' | 'act'} -> updates message
  // view pages -> main
  openSettings: 'afterglow:open-settings',
  cycleView: 'afterglow:cycle-view',
  exitFullScreen: 'afterglow:exit-full-screen', // the exit control, or window.afterglow.exitFullScreen()
  escape: 'afterglow:escape',                   // Esc on a view: {pageOpen, defaultPrevented}
  viewReady: 'afterglow:view-ready',            // the view preload runs on a loaded page
  // home page <-> main
  homeReady: 'home:ready',   // page -> main: send me a snapshot
  homeMsg: 'home:msg',       // main -> page: a message (see home/index.js)
  homeAction: 'home:action', // page -> main: {action} (see home/index.js)
  // tray flyout page <-> main (flyout/index.js)
  flyoutReady: 'flyout:ready',
  flyoutMsg: 'flyout:msg',
  flyoutAction: 'flyout:action',
  flyoutSize: 'flyout:size', // page -> main: {height} of its content
});

// Feed message types forwarded to the settings page as they are.
const FORWARD_TYPES = ['settings', 'monitors', 'status', 'track'];

// main -> page messages:
//   { type: 'snapshot', settings, monitors, status, track, connected, loginItem, mock, appPrefs, updates, previewOrigin }
//     previewOrigin: the backend's http origin, where the page loads the views' live previews
//   { type: 'settings' | 'monitors' | 'status' | 'track', ... }  (feed messages)
//   { type: 'connection', connected }
//   { type: 'login_item', ...loginItem }
//   { type: 'app_prefs', prefs }  (lib/appprefs.js)
//   { type: 'updates', state, text }  (lib/updates.js: Updater state, updateText)
//   { type: 'open_view', view }  show that look's own options on the Screens page now
function snapshotMessage({ settings = null, monitors = null, status = null, track = null, connected = false, loginItem = null, mock = false, appPrefs = null, updates = null, previewOrigin = null } = {}) {
  return { type: 'snapshot', settings, monitors, status, track, connected: Boolean(connected), loginItem, mock: Boolean(mock), appPrefs, updates, previewOrigin: loopbackOrigin(previewOrigin) };
}

// The message that takes the page to a look's options (the home window's "More options in
// Settings"); view: a checked look (lib/views.js lookView).
function openViewMessage(view) {
  return { type: 'open_view', view };
}

// The updates message for the settings page (null without an updater).
// updateText: lib/updates.js's.
// An http origin on this computer (the backend's), else null.
function loopbackOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}

function updatesMessage(updater, updateText) {
  if (!updater) return null;
  const state = updater.getState();
  return { type: 'updates', state, text: updateText(state) };
}

function connectionMessage(connected) {
  return { type: 'connection', connected: Boolean(connected) };
}

// The `set_settings` message for the feed, or null if the patch has nothing valid.
// sanitize: model.mjs's sanitizePatch.
function setSettingsMessage(patch, sanitize) {
  const { settings } = sanitize(patch);
  return settings ? { v: 1, type: 'set_settings', settings } : null;
}

const CONTROL_COMMANDS = ['play_pause', 'previous', 'next', 'seek'];

function songTimingMessage(track, settings, direction) {
  const key = track?.song_key;
  if (typeof key !== 'string' || !key || !settings) return null;
  const current = settings.song_offsets_ms?.[key] || 0;
  const step = { earlier: 100, later: -100 };
  if (direction !== 'reset' && !Object.hasOwn(step, direction)) return null;
  const ms = direction === 'reset' ? 0 : Math.max(-5000, Math.min(5000, current + step[direction]));
  if (ms === current) return null;
  return { v: 1, type: 'set_settings', settings: { song_offsets_ms: { [key]: ms } } };
}

// The `control` message for the feed from a home-page `{ command, ms? }` action,
// or null if invalid.
function controlMessage(arg) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return null;
  const { command, ms } = arg;
  if (!CONTROL_COMMANDS.includes(command)) return null;
  if (command === 'seek') {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
    return { v: 1, type: 'control', action: 'seek', position_ms: Math.max(0, Math.round(ms)) };
  }
  return { v: 1, type: 'control', action: command };
}

// The parts of a sent patch the app's own layout tracks (Controller.noteSent):
// the master switch and per-monitor views. They replace any earlier hotkey
// change for the same thing until the backend confirms them.
function layoutChanges(settings) {
  const out = { views: [] };
  if (!settings) return out;
  if ('all_monitors_enabled' in settings) out.allEnabled = settings.all_monitors_enabled;
  for (const [id, m] of Object.entries(settings.monitors || {})) {
    if ('view' in m) out.views.push([id, m.view]);
    if ('enabled' in m) (out.enabled ??= []).push([id, m.enabled]);
  }
  return out;
}

// The `monitors` message as the settings window should show it: the
// backend's message with the app's own layout on top (in mock mode the hotkeys
// change views in memory only, and with the real backend a hotkey change shows
// before config.json is re-read).
function monitorsForWindow(monitorsMsg, layout) {
  if (!monitorsMsg || !Array.isArray(monitorsMsg.monitors)) return null;
  if (!layout || layout.source !== 'backend') return monitorsMsg;
  const byId = new Map(layout.entries.map((e) => [e.id, e]));
  return {
    ...monitorsMsg,
    all_enabled: layout.allEnabled,
    monitors: monitorsMsg.monitors.map((m) => {
      const e = m && byId.get(m.id);
      return e ? { ...m, view: e.view, enabled: e.enabled, active: e.active } : m;
    }),
  };
}

// The Settings window's opening size for a display's work area: about two
// thirds of the screen's width and 80% of its height, never smaller than
// 1120x820 (the hero preview and the Monitors row above the fold on a 1080p
// screen) nor larger than 1680x1120 (past that the rows only get emptier).
// centredBounds then clamps it to the work area.
function settingsSize(workArea) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const w = Number(workArea && workArea.width) || 0;
  const h = Number(workArea && workArea.height) || 0;
  return { width: clamp(w * 0.64, 1120, 1680), height: clamp(h * 0.8, 820, 1120) };
}

// The Home window's opening size: 1200x880 fits three columns of looks, the
// big preview and the Customize panel without feeling tall. centredBounds
// clamps it to smaller work areas.
function homeSize() {
  return { width: 1200, height: 880 };
}

// Window bounds: size (clamped to the work area) centred on the work area.
function centredBounds(workArea, { width = 920, height = 680 } = {}) {
  const w = Math.min(width, workArea.width);
  const h = Math.min(height, workArea.height);
  return {
    x: Math.round(workArea.x + (workArea.width - w) / 2),
    y: Math.round(workArea.y + (workArea.height - h) / 2),
    width: w,
    height: h,
  };
}

// What "launch at Windows startup" registers. Packaged: the app's own exe.
// Development: electron.exe plus this app's folder (that is what `npm start`
// runs). Both add --launched-at-login so the app starts quietly in the tray.
// Never the mock flag. legacyArgs: what earlier versions registered (no
// flag), so an existing entry is still recognised and replaced.
// Returns { supported, path, args, legacyArgs, note }.
// macOS: login items take no arguments (the app asks wasOpenedAtLogin instead),
// so only a packaged app can be one; a development copy would start bare Electron.
// `label`: what the settings window calls the switch on this platform.
function loginItemSpec({ platform, isPackaged, execPath, appPath, mock }) {
  if (platform === 'darwin') {
    const label = 'Open at login';
    if (mock) return { supported: false, path: null, args: [], legacyArgs: null, note: 'Not available with the mock feed.', label };
    if (!isPackaged) return { supported: false, path: null, args: [], legacyArgs: null, note: 'Only the installed app can open at login on a Mac.', label };
    return { supported: true, path: execPath, args: [], legacyArgs: null, note: 'Starts quietly in the menu bar.', label };
  }
  if (platform !== 'win32') return { supported: false, path: null, args: [], legacyArgs: null, note: 'Only on Windows.' };
  if (mock) return { supported: false, path: null, args: [], legacyArgs: null, note: 'Not available with the mock feed.' };
  if (isPackaged) return { supported: true, path: execPath, args: [LOGIN_ARG], legacyArgs: [], note: 'Starts quietly in the tray.' };
  return {
    supported: true,
    path: execPath,
    args: [appPath, LOGIN_ARG],
    legacyArgs: [appPath],
    note: 'Starts quietly in the tray. Development copy: starts Electron with this folder.',
  };
}

// Is this IPC sender allowed? senderUrl: the sending frame's URL;
// allowedOrigins: origins we serve (backend http origin), allowedFiles: file URLs.
function senderAllowed(senderUrl, { origins = [], files = [] } = {}) {
  if (typeof senderUrl !== 'string') return false;
  if (files.includes(senderUrl.split(/[?#]/)[0])) return true;
  try {
    return origins.includes(new URL(senderUrl).origin);
  } catch {
    return false;
  }
}

module.exports = {
  CHANNELS,
  FORWARD_TYPES,
  snapshotMessage,
  openViewMessage,
  loopbackOrigin,
  updatesMessage,
  connectionMessage,
  setSettingsMessage,
  controlMessage,
  songTimingMessage,
  CONTROL_COMMANDS,
  layoutChanges,
  monitorsForWindow,
  centredBounds,
  settingsSize,
  homeSize,
  loginItemSpec,
  senderAllowed,
};
