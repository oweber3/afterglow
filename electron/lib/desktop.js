'use strict';
// Desktop mode (Windows): the looks drawn on the desktop itself, behind the icons and every
// window, one per screen that has a look (the same screens and looks as full screen).
//
// How: each screen gets a frameless BrowserWindow that is made a child of the shell window
// the wallpaper lives in, and stacked just above the wallpaper and below the icons. Windows
// has two layouts for that (desktop-native.js sends the message that makes the shell split
// the wallpaper off from the icons):
//
//   raised  Windows 11 24H2 and later. Progman holds both: SHELLDLL_DefView (the icons) above
//           a WorkerW (the wallpaper). Ours goes between them, layered (Progman has no
//           redirection surface).
//   classic Earlier builds. The icons sit in a top-level WorkerW (or Progman), and the
//           wallpaper is the separate top-level WorkerW right behind it. Ours goes inside that.
//
// Once a second, while on: the shell window is still there (Explorer restarts take it, and our
// windows with it), each window is still its child and still under the icons, and which
// screens other windows fully cover. A covered screen's window is hidden, so its page stops
// drawing (backgroundThrottling) until the desktop shows again. A locked or sleeping computer
// hides them all.
//
// Electron must not move these windows once they are children (its bounds are screen
// coordinates, a child's are its parent's): everything after creation goes through `native`.
// Pure apart from what is passed in: tests drive it with a fake `native` and fake windows.

const { viewUrl } = require('./views');
const { suiteParam, SUITE_VIEW } = require('./suite');

const TICK_MS = 1000;
const RETRY_MS = 2000;
const SCALE_SETTLE_MS = 500;
// Windows that never hide the desktop, though they are on screen and as big as a screen.
const SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);
const WS_EX_TRANSPARENT = 0x20;
const WS_EX_LAYERED = 0x80000;
// The covered test samples this many points of a screen's work area.
const GRID_COLS = 24;
const GRID_ROWS = 16;

const NOT_READY_MESSAGE = 'Windows did not make room behind the desktop icons yet. Afterglow keeps trying.';

// Where our windows go, or null when this desktop has neither layout (yet: Explorer starting).
function findHost(native) {
  const progman = native.findWindow('Progman');
  if (!progman) return null;
  native.spawnWorkerW(progman);
  const icons = native.findWindow('SHELLDLL_DefView', progman);
  const wallpaper = native.findWindow('WorkerW', progman);
  if (icons && wallpaper) {
    return { kind: 'raised', parent: progman, icons, wallpaper, layered: true };
  }
  for (const top of native.topLevelWindows()) {
    const topIcons = native.findWindow('SHELLDLL_DefView', top);
    if (!topIcons) continue;
    // The WorkerW just behind the icons' window. Explorer keeps a few small hidden WorkerW
    // windows around too: only a shown one is the wallpaper.
    const behind = native.findWindow('WorkerW', 0n, top);
    if (behind && native.info(behind).visible) {
      return { kind: 'classic', parent: behind, icons: topIcons, wallpaper: behind, layered: false };
    }
    return null;
  }
  return null;
}

function sameHost(a, b) {
  return Boolean(a && b) && a.kind === b.kind && a.parent === b.parent && a.icons === b.icons && a.wallpaper === b.wallpaper;
}

// One target per screen with a look: wanted is Controller.getEnabledDisplays(); toPhysical(w)
// gives that screen's rectangle in physical pixels. The looks get ?wallpaper=1: no player bar,
// and the glow drawn in the page (no glow window sits on the desktop).
function desktopTargets(baseUrl, wanted, toPhysical) {
  const suite = wanted.filter((w) => w.view === SUITE_VIEW).map((w) => ({
    id: w.monitorId, name: w.name, bounds: w.bounds, primary: w.primary === true,
  }));
  const out = [];
  for (const w of wanted) {
    const extra = [w.view === SUITE_VIEW ? suiteParam(suite, w.monitorId) : null, 'wallpaper=1'].filter(Boolean).join('&');
    const url = viewUrl(baseUrl, w.view, w.monitorId, extra);
    const rect = url ? toPhysical(w) : null;
    if (!url || !validRect(rect)) continue;
    out.push({
      monitorId: w.monitorId,
      name: w.name,
      url,
      bounds: { ...w.bounds },
      rect: { ...rect },
      scaleFactor: Number(w.display && w.display.scaleFactor) || 1,
    });
  }
  return out;
}

function validRect(r) {
  return Boolean(r) && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
}

function nearly(a, b, px) {
  return Boolean(a && b) && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px
    && Math.abs(a.width - b.width) <= px && Math.abs(a.height - b.height) <= px;
}

function sameRect(a, b) {
  return Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

// The windows that hide whatever is behind them: shown top-level windows minus the shell's
// own, click-through overlays (WS_EX_TRANSPARENT) and layered ones (they may be see-through).
// Staying on for a window that is in fact covered costs some drawing; hiding one that shows
// would leave a hole in the desktop, so anything doubtful counts as see-through.
function occluderRects(shown) {
  const out = [];
  for (const w of shown) {
    if (!w || !w.visible || w.minimized || w.cloaked) continue;
    if (SHELL_CLASSES.has(w.className)) continue;
    if (w.exStyle & (WS_EX_TRANSPARENT | WS_EX_LAYERED)) continue;
    if (validRect(w.rect)) out.push(w.rect);
  }
  return out;
}

const inside = (r, x, y) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

// Is all of `area` under some window? The middle of every cell of a grid over it is tested,
// so two windows side by side (snapped) cover a screen as well as one maximized window does.
function isCovered(area, rects) {
  if (!validRect(area) || !rects.length) return false;
  for (let row = 0; row < GRID_ROWS; row += 1) {
    const y = area.y + ((row + 0.5) * area.height) / GRID_ROWS;
    for (let col = 0; col < GRID_COLS; col += 1) {
      const x = area.x + ((col + 0.5) * area.width) / GRID_COLS;
      if (!rects.some((r) => inside(r, x, y))) return false;
    }
  }
  return true;
}

// The BrowserWindow options for one screen's window (bounds: Electron's, in DIP). Hidden and
// frameless with no resize frame (a thick frame would leave a border once it is a child), never
// focused, no taskbar button. Its pages stop drawing while it is hidden (backgroundThrottling),
// and its session is its own (partition): zoom set to fix a page's scale stays in these windows.
function windowOptions(bounds, { preload, partition }) {
  return {
    ...bounds,
    show: false,
    frame: false,
    thickFrame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    backgroundColor: '#000000',
    title: 'Afterglow desktop',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      preload,
      partition,
    },
  };
}

// Electron's HWND buffer as a BigInt.
function handleOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
}

class DesktopMode {
  // native: lib/desktop-native.js's bindings. createWindow(bounds): a hidden, frameless
  // BrowserWindow for one screen (main.js owns the options). getTargets(): desktopTargets(...)
  // now, or null while there is nothing to show yet (the feed not connected): the windows then
  // stay as they are. onChange(state): the on/off and error state changed.
  constructor({
    native, createWindow, getTargets, powerMonitor = null, log = () => {}, onChange = () => {},
    timers = { setInterval, clearInterval, setTimeout, clearTimeout },
  }) {
    this.native = native;
    this.createWindow = createWindow;
    this.getTargets = getTargets;
    this.powerMonitor = powerMonitor;
    this.log = log;
    this.onChange = onChange;
    this.timers = timers;
    this.on = false;
    this.error = '';
    this.host = null;
    this.entries = new Map(); // monitorId -> entry
    this.ticker = null;
    this.retry = null;
    this.locked = false;
    this.suspended = false;
    this.powerListeners = {
      'lock-screen': () => this.setSystemPause('locked', true),
      'unlock-screen': () => this.setSystemPause('locked', false),
      suspend: () => this.setSystemPause('suspended', true),
      resume: () => this.setSystemPause('suspended', false),
    };
  }

  state() {
    return { on: this.on, error: this.error, screens: this.entries.size };
  }

  setOn(on) {
    const next = on === true;
    if (next === this.on) return;
    this.on = next;
    this.log(`desktop mode ${next ? 'on' : 'off'}`);
    if (next) this.start();
    else this.stop();
    this.emit();
  }

  // The layout, the feed or the displays changed.
  refresh() {
    if (this.on) this.reconcile();
  }

  // The screen a page's webContents draws for (IPC from view pages), or null.
  monitorIdFor(webContents) {
    for (const [id, e] of this.entries) {
      if (!e.win.isDestroyed() && e.win.webContents === webContents) return id;
    }
    return null;
  }

  broadcast(channel, payload) {
    for (const e of this.entries.values()) {
      if (!e.win.isDestroyed()) e.win.webContents.send(channel, payload);
    }
  }

  // -- lifecycle ------------------------------------------------------------------------

  start() {
    if (this.powerMonitor) {
      for (const [event, fn] of Object.entries(this.powerListeners)) this.powerMonitor.on(event, fn);
    }
    this.ticker = this.timers.setInterval(() => this.tick(), TICK_MS);
    if (this.ticker && this.ticker.unref) this.ticker.unref();
    this.reconcile();
  }

  stop() {
    if (this.powerMonitor) {
      for (const [event, fn] of Object.entries(this.powerListeners)) this.powerMonitor.removeListener(event, fn);
    }
    if (this.ticker) this.timers.clearInterval(this.ticker);
    this.ticker = null;
    this.clearRetry();
    const host = this.host;
    this.closeAll();
    this.host = null;
    this.locked = false;
    this.suspended = false;
    this.setError('');
    // The classic layout's wallpaper WorkerW can keep our last frame until it repaints.
    if (host && host.kind === 'classic') {
      try {
        this.native.redrawWallpaper(host.wallpaper);
      } catch (err) {
        this.log(`desktop mode: wallpaper not redrawn (${err.message})`);
      }
    }
  }

  closeAll() {
    for (const e of this.entries.values()) this.close(e);
    this.entries.clear();
  }

  close(entry) {
    entry.closing = true;
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }

  // -- windows --------------------------------------------------------------------------

  // Runs from the main process's event handlers: a failing Windows call is logged, never thrown.
  reconcile() {
    if (!this.on) return;
    try {
      this.reconcileNow();
    } catch (err) {
      this.log(`desktop: ${err.message}`);
      this.scheduleRetry();
    }
  }

  reconcileNow() {
    const targets = this.getTargets();
    if (targets === null) return;
    const host = this.ensureHost();
    if (!host) {
      this.closeAll();
      this.setError(NOT_READY_MESSAGE);
      this.scheduleRetry();
      return;
    }
    this.setError('');
    const keep = new Set();
    for (const t of targets) {
      keep.add(t.monitorId);
      const cur = this.entries.get(t.monitorId);
      if (!cur || cur.win.isDestroyed()) {
        this.open(t);
        continue;
      }
      if (!sameRect(cur.rect, t.rect) || cur.scaleFactor !== t.scaleFactor) {
        cur.rect = { ...t.rect };
        cur.scaleFactor = t.scaleFactor;
        this.place(cur);
        this.fixScaleSoon(cur);
      }
      if (cur.url !== t.url) {
        cur.url = t.url;
        cur.win.loadURL(t.url).catch(() => {}); // did-fail-load retries
        this.log(`desktop ${t.name}: ${t.url}`);
      }
    }
    for (const [id, e] of this.entries) {
      if (keep.has(id)) continue;
      this.entries.delete(id);
      this.close(e);
      this.log(`desktop: closed ${id}`);
    }
    this.syncAll();
    this.emit();
  }

  // The current host, found again when it went away (Explorer restarted). Windows that are
  // still alive move to a new host.
  ensureHost() {
    const n = this.native;
    const h = this.host;
    if (h && n.isWindow(h.parent) && n.isWindow(h.icons) && n.isWindow(h.wallpaper)) return h;
    const found = findHost(n);
    if (!found) {
      this.host = null;
      return null;
    }
    if (!sameHost(found, h)) {
      this.log(`desktop: drawing behind the icons (${found.kind} layout)`);
      this.host = found;
      for (const e of this.entries.values()) {
        if (!e.win.isDestroyed() && n.isWindow(e.hwnd)) this.attach(e);
      }
    }
    return this.host;
  }

  open(t) {
    const win = this.createWindow({ ...t.bounds });
    const entry = {
      win, hwnd: handleOf(win), url: t.url, name: t.name, rect: { ...t.rect }, scaleFactor: t.scaleFactor,
      ready: false, shown: false, covered: false, closing: false,
    };
    this.entries.set(t.monitorId, entry);
    // A child from the start: it is never a window of its own on top of everything.
    this.attach(entry);
    const wc = win.webContents;
    wc.on('did-fail-load', (_ev, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: aborted by a newer load
      this.log(`desktop ${t.name}: could not load ${failedUrl} (${desc}); retrying`);
      this.timers.setTimeout(() => {
        if (!win.isDestroyed() && this.entries.get(t.monitorId) === entry) win.loadURL(entry.url).catch(() => {});
      }, RETRY_MS);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`desktop ${t.name}: page crashed (${details && details.reason}); reloading`);
      this.timers.setTimeout(() => {
        if (!win.isDestroyed()) win.loadURL(entry.url).catch(() => {});
      }, RETRY_MS);
    });
    wc.on('did-finish-load', () => this.fixScaleSoon(entry));
    win.once('ready-to-show', () => {
      entry.ready = true;
      this.sync(entry);
    });
    // Explorer restarting destroys its windows and their children, ours included.
    win.on('closed', () => {
      if (this.entries.get(t.monitorId) === entry) this.entries.delete(t.monitorId);
      if (entry.closing || !this.on) return;
      this.log(`desktop ${t.name}: window closed by Windows (Explorer restarted?); opening it again`);
      this.host = null;
      this.scheduleRetry();
    });
    win.loadURL(t.url).catch(() => {});
    this.log(`desktop: opened ${t.name} at ${fmt(t.rect)}`);
  }

  attach(entry) {
    const host = this.host;
    if (!host) return;
    this.native.makeChild(entry.hwnd, { layered: host.layered });
    this.native.setParent(entry.hwnd, host.parent);
    this.place(entry);
  }

  // Position (physical pixels, relative to the host) and stacking: just under the icons on
  // the raised layout, the top of the wallpaper WorkerW on the classic one. Electron's DIP to
  // pixel rounding can be a pixel out (1707 DIP at x1.5 is 2561 px on a 2560 px screen): the
  // monitor's own edges win when they are that close.
  place(entry) {
    const host = this.host;
    if (!host) return;
    const monitor = this.native.monitorOf(entry.hwnd);
    const r = monitor && nearly(monitor.bounds, entry.rect, 2) ? monitor.bounds : entry.rect;
    const at = this.native.toClient(host.parent, r.x, r.y);
    this.native.place(entry.hwnd, { x: at.x, y: at.y, width: r.width, height: r.height },
      host.kind === 'raised' ? host.icons : 0n);
  }

  inPlace(entry) {
    const n = this.native;
    const host = this.host;
    if (n.parentOf(entry.hwnd) !== host.parent) return false;
    if (host.kind !== 'raised') return true;
    return n.isAbove(host.icons, entry.hwnd) && n.isAbove(entry.hwnd, host.wallpaper);
  }

  // Shown only when its page has drawn, nothing covers its screen and the computer is in use.
  // Electron shows and hides it (Chromium then knows whether to draw); showing can restack a
  // window, so it is placed again right after.
  sync(entry) {
    if (entry.win.isDestroyed()) return;
    const want = entry.ready && !entry.covered && !this.locked && !this.suspended;
    if (want === entry.shown) return;
    entry.shown = want;
    if (want) {
      entry.win.showInactive();
      this.place(entry);
    } else {
      entry.win.hide();
    }
  }

  syncAll() {
    for (const e of this.entries.values()) this.sync(e);
  }

  setSystemPause(kind, on) {
    this[kind] = on;
    this.syncAll();
  }

  // Chromium takes the scale from the shell window our window now belongs to, which spans
  // every screen: with screens at different scales a page can come out too big or too small.
  // Measure what the page got and zoom it to its own screen's scale. The desktop windows have
  // a session of their own, so the zoom stays theirs (Chromium keeps zoom per site and session).
  fixScaleSoon(entry) {
    this.timers.setTimeout(() => this.fixScale(entry), SCALE_SETTLE_MS);
  }

  async fixScale(entry) {
    const wc = entry.win.isDestroyed() ? null : entry.win.webContents;
    if (!wc) return;
    try {
      const dpr = Number(await wc.executeJavaScript('window.devicePixelRatio', false));
      if (entry.win.isDestroyed() || !(dpr > 0)) return;
      const want = entry.scaleFactor;
      if (Math.abs(dpr - want) < 0.01) return;
      const zoom = wc.getZoomFactor() * (want / dpr);
      wc.setZoomFactor(zoom);
      this.log(`desktop ${entry.name}: page scale ${dpr} on a x${want} screen; zoom ${zoom.toFixed(3)}`);
    } catch (err) {
      this.log(`desktop ${entry.name}: scale not checked (${err.message})`);
    }
  }

  // -- the once-a-second check ---------------------------------------------------------

  tick() {
    if (!this.on) return;
    let host;
    try {
      host = this.ensureHost();
    } catch (err) {
      this.log(`desktop: ${err.message}`);
      return;
    }
    if (!host) {
      if (this.entries.size) this.closeAll();
      this.setError(NOT_READY_MESSAGE);
      return;
    }
    if (this.error === NOT_READY_MESSAGE || !this.entries.size) {
      this.reconcile();
      return;
    }
    const n = this.native;
    let rects = [];
    try {
      rects = occluderRects(n.shownTopLevel());
    } catch (err) {
      this.log(`desktop: window list unavailable (${err.message})`);
    }
    for (const e of this.entries.values()) {
      if (e.win.isDestroyed() || !n.isWindow(e.hwnd)) continue;
      if (n.parentOf(e.hwnd) !== host.parent) this.attach(e);
      else if (e.shown && !this.inPlace(e)) this.place(e);
      const monitor = n.monitorOf(e.hwnd);
      const covered = isCovered(monitor ? monitor.workArea : e.rect, rects);
      if (covered !== e.covered) {
        e.covered = covered;
        this.log(`desktop ${e.name}: ${covered ? 'covered by other windows; paused' : 'in view again'}`);
        this.sync(e);
      }
    }
  }

  scheduleRetry() {
    if (this.retry) return;
    this.retry = this.timers.setTimeout(() => {
      this.retry = null;
      this.reconcile();
    }, RETRY_MS);
  }

  clearRetry() {
    if (this.retry) this.timers.clearTimeout(this.retry);
    this.retry = null;
  }

  setError(message) {
    if (this.error === message) return;
    this.error = message;
    if (message) this.log(`desktop: ${message}`);
    this.emit();
  }

  emit() {
    try {
      this.onChange(this.state());
    } catch (err) {
      this.log(`desktop: ${err.message}`);
    }
  }
}

function fmt(r) {
  return `${r.width}x${r.height} @${r.x},${r.y}`;
}

module.exports = {
  DesktopMode, findHost, desktopTargets, occluderRects, isCovered, handleOf, windowOptions, NOT_READY_MESSAGE,
};
