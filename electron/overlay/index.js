'use strict';
// Glow overlay: entry point for the main process.
//
//   const overlay = require('./overlay');   // from electron/main.js
//   overlay.start();                        // any time; waits for app ready + backend
//   overlay.stop();                         // idempotent; also runs on before-quit
//
// Runs the feed with web/shared/client.js in the main process (one connection
// for all screens) and forwards the messages to one glow window per enabled
// display (see manager.js). See README.md in this folder.

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const displays = require('../displays');
const { OverlayWindows } = require('./manager');

const CLIENT_URL = pathToFileURL(path.join(__dirname, '..', '..', 'web', 'shared', 'client.js')).href;
const FORWARD = ['track', 'playback', 'settings', 'audio'];

let current = null;

// options: borderPx (4-8, default 6 or AFTERGLOW_GLOW_BORDER_PX),
//          style ("orbit" | "pulse" | "drift", or AFTERGLOW_GLOW_STYLE; default orbit),
//          reducedMotion (or AFTERGLOW_GLOW_MOTION=reduced), wsUrl, log.
// The settings message (glow_style, glow_border_px, ...) overrides these.
function start(options = {}) {
  if (current) return current.ready;
  const { app, ipcMain } = require('electron');
  const log = options.log || ((...a) => console.log('[afterglow]', ...a));
  const s = { stopped: false, offs: [], client: null, windows: null };
  current = s;

  s.ready = (async () => {
    await app.whenReady();
    const wsUrl = options.wsUrl || (await waitForBackend(s));
    if (s.stopped || !wsUrl) return;

    const query = {};
    const border = options.borderPx ?? process.env.AFTERGLOW_GLOW_BORDER_PX;
    if (border !== undefined && border !== '') query.border = String(border);
    if (options.reducedMotion || process.env.AFTERGLOW_GLOW_MOTION === 'reduced') query.motion = 'reduced';
    // Default style until the settings message carries glow_style.
    const style = options.style || process.env.AFTERGLOW_GLOW_STYLE;
    if (style) query.style = String(style);
    if (process.env.AFTERGLOW_GLOW_TRACE === '1') query.trace = '1'; // dev: keep per-frame values
    s.windows = new OverlayWindows({ query, log });

    const { AfterglowClient } = await import(CLIENT_URL);
    if (s.stopped) return;
    const c = new AfterglowClient({ url: wsUrl });
    s.client = c;
    const snapshot = () => ({
      type: 'snapshot',
      track: c.track,
      playback: c.playback,
      settings: c.settings,
      connected: c.connected,
    });
    for (const type of FORWARD) s.offs.push(c.on(type, (msg) => s.windows.broadcast(msg)));
    s.offs.push(c.on('status', ({ connected }) => s.windows.broadcast({ type: 'status', connected })));

    const onReady = (ev) => {
      const entry = s.windows.markReady(ev.sender);
      if (entry) s.windows.send(entry, snapshot());
    };
    ipcMain.on('overlay:ready', onReady);
    s.offs.push(() => ipcMain.removeListener('overlay:ready', onReady));

    s.offs.push(displays.onEnabledDisplaysChanged((list) => s.windows && !s.quitting && s.windows.reconcile(list)));
    s.windows.reconcile(displays.getEnabledDisplays());

    // On quit: glow off at once, but keep the feed connection until the app
    // is really going, so it isn't closed while main.js is stopping the backend
    // (that made the backend log errors while shutting down).
    const onBeforeQuit = () => {
      s.quitting = true;
      if (s.windows) s.windows.closeAll();
    };
    const onWillQuit = () => stop();
    app.on('before-quit', onBeforeQuit);
    app.on('will-quit', onWillQuit);
    s.offs.push(() => app.removeListener('before-quit', onBeforeQuit));
    s.offs.push(() => app.removeListener('will-quit', onWillQuit));
    log(`glow overlay started (${wsUrl})`);
  })().catch((err) => log(`glow overlay failed to start: ${err.message}`));
  return s.ready;
}

// displays.getBackendInfo() is null until main.js has started the backend.
async function waitForBackend(s) {
  for (;;) {
    if (s.stopped) return null;
    const info = displays.getBackendInfo();
    if (info && info.wsUrl) return info.wsUrl;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function stop() {
  const s = current;
  if (!s) return;
  current = null;
  s.stopped = true;
  for (const off of s.offs.splice(0)) {
    try {
      off();
    } catch {
      // ignore
    }
  }
  if (s.client) s.client.close();
  if (s.windows) s.windows.closeAll();
}

// For the dev launcher's diagnostics only.
function _windows() {
  return current && current.windows ? [...current.windows.wins.values()] : [];
}

module.exports = { start, stop, _windows };
