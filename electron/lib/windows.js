'use strict';
// One borderless full-screen BrowserWindow per enabled display, loading the
// view over HTTP from the backend. reconcile() opens, moves, reloads and
// closes windows to match the wanted list.

const path = require('node:path');
const { BrowserWindow } = require('electron');
const { viewUrl } = require('./views');
const { suiteParam, SUITE_VIEW } = require('./suite');

// Gives view pages window.afterglow (openSettings, cycleView, exitFullScreen,
// isDesktopApp), Esc to leave full screen and the "Exit full screen" control.
const PRELOAD = path.join(__dirname, '..', 'viewpreload.js');

const RETRY_MS = 2000;

function sameBounds(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

class WindowManager {
  // onShown(): called after a window is shown or moved (it is then on top of
  // other windows; main.js puts the settings window back in front).
  // onExitRequest(reason): Alt+F4 on a lyric window, or Esc on one whose page
  // never loaded (so the view preload can't handle it): leave full screen.
  constructor({ baseUrl, log = console.log, onShown = () => {}, onExitRequest = () => {}, platform = process.platform }) {
    this.baseUrl = baseUrl;
    this.platform = platform;
    this.onShown = onShown;
    this.onExitRequest = onExitRequest;
    this.origin = new URL(baseUrl).origin;
    this.log = log;
    this.wins = new Map(); // monitor id -> {win, url, bounds, ready}
    this.focusPending = false;
  }

  // The next window that appears (the primary display's, if it is among
  // them) gets keyboard focus, so Esc works at once. Used when the user
  // starts full screen; at sign-in and on display changes windows open
  // without taking focus.
  focusNextShown() {
    this.focusPending = true;
    const t = setTimeout(() => (this.focusPending = false), 5000);
    if (t.unref) t.unref();
  }

  // The view preload runs on this window's page (it handles Esc itself).
  markViewReady(webContents) {
    for (const e of this.wins.values()) {
      if (!e.win.isDestroyed() && e.win.webContents === webContents) e.ready = true;
    }
  }

  // wanted: [{monitorId, name, bounds, view, primary}] (Controller.getEnabledDisplays()).
  reconcile(wanted) {
    const keep = new Set();
    // Every screen showing Eclipse, so each of its windows knows the others (lib/suite.js).
    const suite = wanted.filter((w) => w.view === SUITE_VIEW).map((w) => ({
      id: w.monitorId,
      name: w.name,
      bounds: w.bounds,
      primary: w.primary === true,
    }));
    for (const w of wanted) {
      const url = viewUrl(this.baseUrl, w.view, w.monitorId, w.view === SUITE_VIEW ? suiteParam(suite, w.monitorId) : null);
      if (!url) continue;
      keep.add(w.monitorId);
      const cur = this.wins.get(w.monitorId);
      if (!cur || cur.win.isDestroyed()) {
        this.open(w, url);
        continue;
      }
      if (!sameBounds(cur.bounds, w.bounds)) {
        cur.bounds = { ...w.bounds };
        if (cur.shown) {
          this.place(cur.win, cur.bounds);
          this.log(`moved ${w.name} window to ${fmt(cur.bounds)}`);
          this.onShown();
        }
      }
      if (cur.url !== url) {
        cur.url = url;
        cur.win.loadURL(url).catch(() => {}); // did-fail-load retries
        this.log(`${w.name}: ${w.view}`);
      }
    }
    for (const [id, cur] of this.wins) {
      if (!keep.has(id)) {
        this.wins.delete(id);
        if (!cur.win.isDestroyed()) cur.win.destroy();
        this.log(`closed window ${id}`);
      }
    }
  }

  open(w, url) {
    const bounds = { ...w.bounds };
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      // Must stay resizable (and keep the default thick frame): on Windows a
      // non-resizable frameless window comes out 14x7 px too big in full
      // screen, spilling onto the next monitor, and without the thick frame
      // setFullScreen() does nothing. Full-screen windows can't be resized anyway.
      resizable: true,
      // macOS uses simple full screen (place()); native full screen stays off
      // so the window can't be sent into a Space of its own.
      fullscreenable: this.platform !== 'darwin',
      skipTaskbar: true,
      autoHideMenuBar: true,
      backgroundColor: '#000000',
      title: `Afterglow - ${w.name}`,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // macOS: a lyric window that another window fully covers reports itself
        // hidden, and the page stops drawing (web/shared/visibility.js pauses the
        // loop, and the view re-syncs the lyrics when it comes back). Only the
        // default throttling lets that happen: with it off the page stays
        // "visible" while it is covered (Electron's Page Visibility notes).
        // Windows keeps it off on purpose: there the occlusion state comes from
        // Chromium's own heuristic over native windows (transparent and
        // click-through windows are meant to be ignored, but that has gone wrong
        // before), and a lyric display that stops while it is plainly on screen
        // is worse than one that keeps drawing behind a window.
        backgroundThrottling: this.platform === 'darwin',
        preload: PRELOAD,
      },
    });
    const entry = { win, url, bounds, ready: false, shown: false, primary: isPrimary(w.display) };
    this.wins.set(w.monitorId, entry);

    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev, target) => {
      if (safeOrigin(target) !== this.origin) ev.preventDefault();
    });
    wc.on('did-start-navigation', (details) => {
      if (details && details.isMainFrame && !details.isSameDocument) entry.ready = false;
    });
    // Esc while the page isn't running (failed to load, backend restarting):
    // the view preload can't take it, so leave full screen from here.
    wc.on('before-input-event', (_ev, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && !entry.ready
          && !input.alt && !input.control && !input.shift && !input.meta) {
        this.onExitRequest('escape');
      }
    });
    wc.on('did-fail-load', (_ev, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: aborted by a newer load
      this.log(`${w.name}: could not load ${failedUrl} (${desc}); retrying`);
      setTimeout(() => {
        if (!win.isDestroyed() && this.wins.get(w.monitorId) === entry) win.loadURL(entry.url).catch(() => {});
      }, RETRY_MS);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`${w.name}: page crashed (${details.reason}); reloading`);
      setTimeout(() => {
        if (!win.isDestroyed()) win.loadURL(entry.url).catch(() => {});
      }, RETRY_MS);
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      entry.shown = true;
      this.place(win, entry.bounds);
      // Focus goes to the primary display's window, or the first one if none is there.
      const primaryHasOne = [...this.wins.values()].some((e) => e.primary);
      if (this.focusPending && (entry.primary || !primaryHasOne)) {
        // The user just asked for full screen: take focus so Esc works at once.
        this.focusPending = false;
        win.show();
        win.focus();
      } else {
        win.showInactive(); // don't steal focus from what you're doing
      }
      this.onShown();
    });
    // Alt+F4 would leave a screen empty: it leaves full screen instead (back
    // to the home window). We remove windows with destroy(), which skips this event.
    win.on('close', (ev) => {
      ev.preventDefault();
      this.onExitRequest('close');
    });
    win.on('closed', () => {
      if (this.wins.get(w.monitorId) === entry) this.wins.delete(w.monitorId);
    });
    win.loadURL(url).catch(() => {});
    this.log(`opened ${w.name} window: ${w.view} at ${fmt(bounds)}`);
  }

  // Put the window on its display, then make it full screen there.
  // On Windows, an existing full-screen window keeps its full-screen state when
  // its bounds change (display metrics / DPI / arrangement): exiting and
  // re-entering full screen causes visible flicker and races with the OS
  // transition.
  // macOS: "simple" full screen (the window covers its display, menu bar and
  // Dock hide while Afterglow is in front), not native full screen, which
  // would move every window into a Space of its own with a slide animation.
  place(win, bounds) {
    if (this.platform === 'darwin') {
      if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
      win.setBounds(bounds);
      win.setSimpleFullScreen(true);
      return;
    }
    win.setBounds(bounds);
    if (!win.isFullScreen()) win.setFullScreen(true);
  }

  // The monitor id whose window this is (for IPC from view pages), or null.
  monitorIdFor(webContents) {
    for (const [id, { win }] of this.wins) {
      if (!win.isDestroyed() && win.webContents === webContents) return id;
    }
    return null;
  }

  // Tell every open view page something (the power state: lib/power.js).
  broadcast(channel, payload) {
    for (const { win } of this.wins.values()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  closeAll() {
    for (const { win } of this.wins.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.wins.clear();
  }

  get count() {
    return this.wins.size;
  }
}

function isPrimary(display) {
  try {
    const { screen } = require('electron');
    return Boolean(display && display.id === screen.getPrimaryDisplay().id);
  } catch {
    return false;
  }
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function fmt(b) {
  return `${b.width}x${b.height} @${b.x},${b.y}`;
}

module.exports = { WindowManager };
