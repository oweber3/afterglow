'use strict';
// Floating lyrics window (main process): a small see-through, always-on-top
// window showing the current and next lyric line, which can be dragged,
// resized and set to click-through so you can work underneath it. It is an
// alternative to the full-screen lyric windows and runs with or without them.
//
// The page is web/views/floating/ served by the backend (like the views), so
// it reads the feed itself. Its preload (preload.js) adds the buttons' way
// back here: close, click-through, text size, drag and resize. Drag and
// resize are done here by following the cursor while the page holds the
// mouse button (a transparent window can't use the system's own resize edges
// reliably, and a drag region would hide the mouse from the page).
//
// Closing destroys the window (its page stops completely); opening makes a
// new one. Preferences (lib/floating.js) are saved through the app's
// PrefsStore under desktop_app.floating_lyrics.

const path = require('node:path');
const floating = require('../lib/floating');

const PRELOAD = path.join(__dirname, 'preload.js');
const CHANNELS = Object.freeze({
  ready: 'floating:ready',
  state: 'floating:state',
  action: 'floating:action',
});
// What the page may ask for.
const ACTIONS = Object.freeze(['close', 'clickThrough', 'fontSmaller', 'fontBigger', 'dragStart', 'dragEnd', 'resizeStart', 'resizeEnd']);
const FOLLOW_MS = 1000 / 60; // drag and resize follow the cursor at most 60 times a second
const FOLLOW_MAX_MS = 60000; // a drag the page never ended (it crashed): stop following
const SAVE_AFTER_MS = 400;
const RETRY_MS = 2000;

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

class FloatingWindow {
  // url: the page (http://127.0.0.1:<port>/views/floating/).
  // prefs: PrefsStore. screen: Electron's screen (displays, cursor).
  // hotkeys: { toggle, clickThrough } accelerators the page shows.
  // onChange(): open / click-through / settings changed (tray, home window).
  constructor({ url, prefs, screen, hotkeys = {}, log = () => {}, onChange = () => {}, BrowserWindow = null, ipcMain = null, platform = process.platform }) {
    this.url = url;
    this.origin = safeOrigin(url);
    this.prefs = prefs;
    this.screen = screen;
    this.hotkeys = hotkeys;
    this.log = log;
    this.onChange = onChange;
    this.BrowserWindow = BrowserWindow;
    this.ipcMain = ipcMain;
    this.platform = platform;
    this.win = null;
    this.follow = null; // { kind: 'drag'|'resize', timer, start, cursor, until }
    this.saveTimer = null;
    this.stopped = false;
    this.openedOnStart = false; // "Open when Afterglow starts" done this run (openOnStart)
    this.onIpc = null;
  }

  electron() {
    if (!this.BrowserWindow || !this.ipcMain) {
      const e = require('electron');
      this.BrowserWindow = this.BrowserWindow || e.BrowserWindow;
      this.ipcMain = this.ipcMain || e.ipcMain;
    }
  }

  start() {
    this.electron();
    this.onIpc = (ev, msg) => {
      if (!this.fromPage(ev)) return;
      const action = msg && typeof msg === 'object' ? msg.action : null;
      if (ACTIONS.includes(action)) this.act(action);
    };
    this.onReady = (ev) => {
      if (this.fromPage(ev)) this.sendState();
    };
    this.ipcMain.on(CHANNELS.action, this.onIpc);
    this.ipcMain.on(CHANNELS.ready, this.onReady);
  }

  stop() {
    this.stopped = true;
    this.endFollow();
    this.flushSave();
    if (this.ipcMain && this.onIpc) {
      this.ipcMain.removeListener(CHANNELS.action, this.onIpc);
      this.ipcMain.removeListener(CHANNELS.ready, this.onReady);
    }
    this.destroyWindow();
  }

  // IPC only from this window's page, served by the backend.
  fromPage(ev) {
    if (!this.win || this.win.isDestroyed() || ev.sender !== this.win.webContents) return false;
    const url = ev.senderFrame && ev.senderFrame.url;
    return Boolean(url) && safeOrigin(url) === this.origin;
  }

  get settings() {
    return floating.sanitizeFloating(this.prefs.get().floating_lyrics);
  }

  save(next) {
    const clean = floating.sanitizeFloating(next);
    this.prefs.set({ floating_lyrics: clean });
    return clean;
  }

  isOpen() {
    return Boolean(this.win && !this.win.isDestroyed());
  }

  // For the tray and the home window.
  state() {
    const s = this.settings;
    return { open: this.isOpen(), clickThrough: s.click_through, fontSize: s.font_size, opacity: s.opacity, openOnStart: s.open_on_start };
  }

  act(action) {
    if (action === 'close') return this.close();
    if (action === 'clickThrough') return this.setClickThrough(true);
    if (action === 'fontSmaller') return this.setFontSize(floating.stepFont(this.settings.font_size, -1));
    if (action === 'fontBigger') return this.setFontSize(floating.stepFont(this.settings.font_size, 1));
    if (action === 'dragStart') return this.beginFollow('drag');
    if (action === 'resizeStart') return this.beginFollow('resize');
    if (action === 'dragEnd' || action === 'resizeEnd') return this.endFollow();
    return undefined;
  }

  toggle() {
    if (this.isOpen()) this.close();
    else this.open();
  }

  open() {
    if (this.stopped) return;
    if (this.isOpen()) {
      this.win.showInactive();
      return;
    }
    const s = this.settings;
    const bounds = floating.placeOnOpen(this.displays(), s) || { x: 100, y: 100, ...floating.MIN_SIZE };
    const win = new this.BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      // Resized from the page's grip (see the top of this file).
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: !s.click_through,
      title: 'Afterglow - Floating lyrics',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Hidden or covered: the page's animation pauses (the default throttling).
        backgroundThrottling: true,
        preload: PRELOAD,
      },
    });
    this.win = win;
    // Above full-screen windows too (the lyric windows on other monitors, games, video).
    win.setAlwaysOnTop(true, 'screen-saver');
    if (this.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.applyClickThrough(s.click_through);

    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev, target) => {
      if (safeOrigin(target) !== this.origin) ev.preventDefault();
    });
    wc.on('did-fail-load', (_ev, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.log(`floating lyrics: could not load the page (${desc}); retrying`);
      setTimeout(() => {
        if (this.win === win && !win.isDestroyed()) win.loadURL(this.url).catch(() => {});
      }, RETRY_MS);
    });
    wc.on('render-process-gone', () => {
      setTimeout(() => {
        if (this.win === win && !win.isDestroyed()) win.loadURL(this.url).catch(() => {});
      }, RETRY_MS);
    });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive(); // never takes focus from what you're doing
    });
    // A first load that failed (backend not up yet) and then worked on a retry.
    wc.on('did-finish-load', () => {
      if (!win.isDestroyed() && !win.isVisible()) win.showInactive();
    });
    const onMoved = () => this.scheduleSave();
    win.on('moved', onMoved);
    win.on('resized', onMoved);
    // Closed by Windows (Alt+F4, shutting down) rather than close(): save a pending move while
    // the window can still say where it is ('closed' comes after it is gone).
    win.on('close', () => { if (this.win === win) { this.endFollow(); this.flushSave(); } });
    win.on('closed', () => {
      if (this.win !== win) return;
      this.endFollow();
      this.flushSave();
      this.win = null;
      this.log('floating lyrics closed');
      this.onChange();
    });
    win.loadURL(this.url).catch(() => {});
    this.log(`floating lyrics opened at ${bounds.width}x${bounds.height} @${bounds.x},${bounds.y}${s.click_through ? ' (click-through)' : ''}`);
    this.onChange();
  }

  close() {
    if (!this.isOpen()) return;
    this.endFollow(); // a drag still held: keep where it got to
    this.flushSave();
    this.destroyWindow();
  }

  destroyWindow() {
    const win = this.win;
    if (win && !win.isDestroyed()) win.destroy(); // 'closed' clears this.win and tells onChange
    else this.win = null;
  }

  // -- settings -----------------------------------------------------------------------

  setClickThrough(on) {
    const s = this.settings;
    const want = Boolean(on);
    if (want !== s.click_through) this.save({ ...s, click_through: want });
    this.applyClickThrough(want);
    if (want) this.endFollow();
    this.log(`floating lyrics: click-through ${want ? 'on' : 'off'}`);
    this.sendState();
    this.onChange();
  }

  // Ctrl+Alt+T and the tray. Turning it on while the window is closed opens the window,
  // so a setting you can't see never waits for the next open.
  toggleClickThrough() {
    const on = !this.settings.click_through;
    this.setClickThrough(on);
    if (on && !this.isOpen()) this.open();
  }

  applyClickThrough(on) {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    win.setIgnoreMouseEvents(Boolean(on));
    win.setFocusable(!on);
    if (on && win.isFocused()) win.blur();
  }

  setFontSize(px) {
    const s = this.settings;
    const font_size = floating.sanitizeFloating({ font_size: px }).font_size;
    if (font_size === s.font_size) return;
    this.save({ ...s, font_size });
    this.sendState();
    this.onChange();
  }

  setOpacity(value) {
    const s = this.settings;
    const opacity = floating.sanitizeFloating({ opacity: value }).opacity;
    if (opacity === s.opacity) return;
    this.save({ ...s, opacity });
    this.sendState();
    this.onChange();
  }

  // "Open when Afterglow starts": at start-up, or when the first-time setup ends (start-up skips
  // it while the setup shows). Once a run, so a window closed since stays closed.
  openOnStart() {
    if (this.openedOnStart || this.stopped) return;
    if (!this.settings.open_on_start) return;
    this.openedOnStart = true;
    this.open();
  }

  setOpenOnStart(on) {
    const s = this.settings;
    this.save({ ...s, open_on_start: Boolean(on) });
    this.onChange();
  }

  // Back to the default place on the primary monitor (and forget the saved places).
  resetPosition() {
    const s = this.save({ ...this.settings, positions: {}, last_monitor: null });
    if (!this.isOpen()) return;
    const b = floating.placeOnOpen(this.displays(), s);
    if (b) this.win.setBounds(b);
  }

  sendState() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(CHANNELS.state, floating.pageState(this.settings, this.hotkeys));
    } catch (err) {
      this.log(`floating lyrics: could not update the page (${err.message})`);
    }
  }

  // -- place --------------------------------------------------------------------------

  displays() {
    try {
      const primaryId = this.screen.getPrimaryDisplay().id;
      return this.screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, primary: d.id === primaryId }));
    } catch {
      return [];
    }
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), SAVE_AFTER_MS);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  flushSave() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const s = this.settings;
    const next = floating.rememberBounds(s, this.displays(), win.getBounds());
    if (JSON.stringify(next) !== JSON.stringify(s)) this.save(next);
  }

  // The monitors changed (one unplugged): keep the window on a screen.
  onDisplaysChanged() {
    if (!this.isOpen() || this.follow) return;
    const b = this.win.getBounds();
    const list = this.displays();
    const d = floating.displayForBounds(list, b);
    if (!d) return;
    const fixed = floating.clampToArea(b, d.workArea || d.bounds);
    if (fixed.x !== b.x || fixed.y !== b.y || fixed.width !== b.width || fixed.height !== b.height) this.win.setBounds(fixed);
  }

  // -- drag and resize ---------------------------------------------------------------

  beginFollow(kind) {
    if (!this.isOpen() || this.settings.click_through) return;
    this.endFollow();
    const start = this.win.getBounds();
    const cursor = this.screen.getCursorScreenPoint();
    const until = Date.now() + FOLLOW_MAX_MS;
    const tick = () => {
      if (!this.isOpen() || Date.now() > until) return this.endFollow();
      const now = this.screen.getCursorScreenPoint();
      const b = kind === 'drag' ? floating.movedBounds(start, cursor, now) : floating.resizedBounds(start, cursor, now);
      const cur = this.win.getBounds();
      if (kind === 'drag') {
        // setBounds with the starting size: crossing monitors with different scaling
        // must not change the size on the way (setPosition can, on Windows).
        if (b.x !== cur.x || b.y !== cur.y || b.width !== cur.width || b.height !== cur.height) this.win.setBounds(b);
      } else if (b.width !== cur.width || b.height !== cur.height) {
        this.win.setBounds(b);
      }
      return undefined;
    };
    this.follow = { kind, timer: setInterval(tick, FOLLOW_MS) };
  }

  endFollow() {
    if (!this.follow) return;
    clearInterval(this.follow.timer);
    this.follow = null;
    this.sendState(); // the page drops its dragging look (it may never see the button go up)
    // The place after a drag on another monitor: keep it whole on that screen.
    if (this.isOpen()) {
      this.onDisplaysChanged();
      this.scheduleSave();
    }
  }
}

module.exports = { FloatingWindow, CHANNELS, ACTIONS };
