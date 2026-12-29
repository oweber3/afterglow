'use strict';
// One transparent, click-through, always-on-top glow window per enabled
// display. reconcile() opens, moves and closes windows to match the list from
// displays.getEnabledDisplays(). BrowserWindow is injectable for tests.

const path = require('node:path');

const PAGE = path.join(__dirname, '..', '..', 'web', 'shared', 'overlay', 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const RETRY_MS = 2000;

// platform 'darwin': enableLargerThanScreen stops macOS from moving the window
// below the menu bar (measured: 38 pt down, hanging off the bottom edge).
function windowOptions(bounds, platform = process.platform) {
  return {
    ...bounds,
    ...(platform === 'darwin' ? { enableLargerThanScreen: true } : {}),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,      // never takes focus (WS_EX_NOACTIVATE on Windows)
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Afterglow glow',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  };
}

const sameBounds = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const fmt = (b) => `${b.width}x${b.height} @${b.x},${b.y}`;

class OverlayWindows {
  constructor({ BrowserWindow, query = {}, log = () => {} } = {}) {
    this.BrowserWindow = BrowserWindow || require('electron').BrowserWindow;
    this.query = query;
    this.audioEnabled = query.motion !== 'reduced';
    this.lastLevelAt = -Infinity;
    this.log = log;
    this.wins = new Map(); // monitorId -> {win, bounds, ready, name}
    this.onReady = null;   // (entry) => void, set by index.js
  }

  // wanted: [{monitorId, name, bounds}]
  reconcile(wanted) {
    const keep = new Set();
    for (const w of wanted) {
      if (!w || !w.monitorId || !w.bounds) continue;
      keep.add(w.monitorId);
      const cur = this.wins.get(w.monitorId);
      if (!cur || cur.win.isDestroyed()) {
        this.open(w);
      } else if (!sameBounds(cur.bounds, w.bounds)) {
        cur.bounds = { ...w.bounds };
        this.place(cur);
        this.log(`glow: moved ${w.name || w.monitorId} to ${fmt(cur.bounds)}`);
      }
    }
    for (const [id, cur] of this.wins) {
      if (keep.has(id)) continue;
      this.wins.delete(id);
      if (!cur.win.isDestroyed()) cur.win.destroy();
      this.log(`glow: closed ${cur.name || id}`);
    }
  }

  open(w) {
    const bounds = { ...w.bounds };
    const win = new this.BrowserWindow(windowOptions(bounds));
    const entry = { win, bounds, ready: false, name: w.name || w.monitorId, monitorId: w.monitorId };
    this.wins.set(w.monitorId, entry);
    const alive = () => !win.isDestroyed() && this.wins.get(w.monitorId) === entry;

    // no { forward: true }: the glow never uses the mouse, and forwarding mouse moves to a window on
    // top makes Windows flip the pointer between its arrow and the hand of the view underneath
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');

    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev) => ev.preventDefault());
    wc.on('did-start-loading', () => { entry.ready = false; });
    wc.on('console-message', (ev) => {
      if (ev && ev.level === 'error') this.log(`glow: ${entry.name}: page error: ${ev.message}`);
    });
    wc.on('did-fail-load', (_ev, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.log(`glow: ${entry.name}: page failed to load (${desc}); retrying`);
      setTimeout(() => alive() && this.load(entry), RETRY_MS);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`glow: ${entry.name}: page crashed (${details.reason}); reloading`);
      entry.ready = false;
      setTimeout(() => alive() && this.load(entry), RETRY_MS);
    });
    win.once('ready-to-show', () => {
      if (!alive()) return;
      this.place(entry);
      win.showInactive();
      win.setAlwaysOnTop(true, 'screen-saver'); // re-assert once shown
    });
    win.on('closed', () => {
      if (this.wins.get(w.monitorId) === entry) this.wins.delete(w.monitorId);
    });
    this.load(entry);
    this.log(`glow: opened ${entry.name} at ${fmt(bounds)}`);
    return entry;
  }

  load(entry) {
    entry.ready = false;
    Promise.resolve(entry.win.loadFile(PAGE, { query: this.query })).catch(() => {}); // did-fail-load retries
  }

  // Windows can come out a pixel off on mixed-DPI desks; set twice if needed.
  place(entry) {
    const { win, bounds } = entry;
    win.setBounds(bounds);
    const got = win.getBounds();
    if (!sameBounds(got, bounds)) {
      win.setBounds(bounds);
      const again = win.getBounds();
      if (!sameBounds(again, bounds)) this.log(`glow: ${entry.name}: wanted ${fmt(bounds)}, got ${fmt(again)}`);
    }
  }

  // The entry whose page sent `overlay:ready` (by its webContents).
  markReady(webContents) {
    for (const entry of this.wins.values()) {
      if (!entry.win.isDestroyed() && entry.win.webContents === webContents) {
        entry.ready = true;
        this.lastLevelAt = -Infinity; // the snapshot carries no audio
        return entry;
      }
    }
    return null;
  }

  send(entry, msg) {
    if (!entry.ready || entry.win.isDestroyed()) return;
    try {
      entry.win.webContents.send('overlay:msg', msg);
    } catch {
      // window going away
    }
  }

  broadcast(msg, now = performance.now()) {
    if (msg.type === 'settings') {
      this.audioEnabled = this.query.motion !== 'reduced' && !msg.reduced_motion && msg.glow_enabled !== false;
      this.lastLevelAt = -Infinity;
    } else if (msg.type === 'audio') {
      // Glow reads only level and beat. A heartbeat every 250 ms keeps an
      // unchanged level fresh (the renderer goes stale at 750 ms). Always
      // forward beats and level changes, even on consecutive samples.
      if (!this.audioEnabled) return;
      if (!msg.beat && msg.level === this.lastLevel && now - this.lastLevelAt < 250) return;
      this.lastLevel = msg.level;
      this.lastLevelAt = now;
    }
    for (const entry of this.wins.values()) this.send(entry, msg);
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

module.exports = { OverlayWindows, windowOptions, PAGE, PRELOAD };
