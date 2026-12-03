'use strict';
// Home window (main process): what opens when Afterglow starts. Shows what is
// playing and whether Apple Music is connected, the monitors and the view each
// will show, and the "Start full screen" button. One window at most.
//
// The page (renderer/) is a local file; like the settings window it gets the
// feed's `status` and `track` messages relayed over IPC, plus the app's own
// state (full screen or not, backend process state, screens, hotkeys) from
// main.js through setApp(). Its buttons come back as actions that main.js
// carries out (onAction). The close button calls onClose (main.js decides
// whether that hides the window or quits).

const path = require('node:path');
const { CHANNELS, centredBounds } = require('../lib/settingsbridge');
const { appMessage } = require('../lib/homebridge');

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const SIZE = { width: 780, height: 720 };
const FORWARD = ['status', 'track'];
const ACTIONS = ['toggleFullScreen', 'openSettings', 'quit', 'setView', 'finishSetup', 'runSetup', 'update'];

class HomeWindow {
  // feed: FeedClient. onAction(action, arg): a button in the page.
  // onClose(): the window's close button (return true to let it close for real).
  constructor({ feed, icon = null, httpOrigin = null, log = () => {}, onAction = () => {}, onClose = () => false }) {
    this.feed = feed;
    this.icon = icon;
    this.httpOrigin = httpOrigin;
    this.log = log;
    this.onAction = onAction;
    this.onClose = onClose;
    this.win = null;
    this.pageReady = false;
    this.last = { status: null, track: null };
    this.app = {};
    this.offs = [];
    this.allowClose = false;
  }

  start() {
    const { ipcMain } = require('electron');
    const onMessage = (msg) => {
      if (!FORWARD.includes(msg.type)) return;
      if (msg.type === 'track') this.last.track = msg.track || null;
      else this.last.status = msg;
      this.send(msg);
    };
    const onOpen = () => this.send({ type: 'connection', connected: true });
    const onClose = () => {
      // A new connection starts over: the old status may be stale.
      this.last.status = null;
      this.send({ type: 'connection', connected: false });
    };
    this.feed.on('message', onMessage);
    this.feed.on('open', onOpen);
    this.feed.on('close', onClose);
    this.offs.push(() => this.feed.removeListener('message', onMessage));
    this.offs.push(() => this.feed.removeListener('open', onOpen));
    this.offs.push(() => this.feed.removeListener('close', onClose));

    const fromPage = (ev) => this.win && !this.win.isDestroyed() && ev.sender === this.win.webContents;
    const on = (channel, fn) => {
      ipcMain.on(channel, fn);
      this.offs.push(() => ipcMain.removeListener(channel, fn));
    };
    on(CHANNELS.homeReady, (ev) => {
      if (!fromPage(ev)) return;
      this.pageReady = true;
      this.send({
        type: 'snapshot',
        app: { ...this.app, httpOrigin: this.httpOrigin },
        status: this.last.status,
        track: this.last.track,
        connected: this.feed.connected,
      });
    });
    on(CHANNELS.homeAction, (ev, msg) => {
      if (!fromPage(ev) || !msg || !ACTIONS.includes(msg.action)) return;
      Promise.resolve(this.onAction(msg.action, msg.arg)).catch((err) => this.log(`home: ${msg.action} failed: ${err.message}`));
    });
  }

  // App state for the page (merged into what it has). See lib/homebridge.js.
  setApp(partial) {
    this.app = { ...this.app, ...partial };
    this.send(appMessage(partial));
  }

  get visible() {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized());
  }

  // Show the window (create it if needed), in front, with focus.
  show() {
    const { BrowserWindow, screen } = require('electron');
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return this.win;
    }
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const bounds = centredBounds(display.workArea, SIZE);
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 560,
      minHeight: 520,
      show: false,
      title: 'Afterglow',
      backgroundColor: '#0b0b0f',
      autoHideMenuBar: true,
      ...(this.icon ? { icon: this.icon } : {}),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.win = win;
    this.pageReady = false;
    win.setMenu(null);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev) => ev.preventDefault());
    wc.on('did-start-loading', () => { this.pageReady = false; });
    wc.on('console-message', (ev) => {
      if (ev && ev.level === 'error') this.log(`home page error: ${ev.message}`);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`home page crashed (${details.reason}); reloading`);
      if (!win.isDestroyed()) win.loadFile(PAGE).catch(() => {});
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds(bounds);
      win.show();
      win.focus();
    });
    win.on('close', (ev) => {
      if (this.allowClose) return;
      ev.preventDefault();
      if (this.onClose()) {
        this.allowClose = true;
        win.close();
      }
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.pageReady = false;
      }
    });
    win.loadFile(PAGE).catch((err) => this.log(`home page failed to load: ${err.message}`));
    this.log('home window opened');
    return win;
  }

  // Out of the way (full screen started, or closed to the tray). The window
  // is kept, so it comes back instantly as it was.
  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  send(msg) {
    if (!this.pageReady || !this.win || this.win.isDestroyed()) return;
    try {
      this.win.webContents.send(CHANNELS.homeMsg, msg);
    } catch {
      // window going away
    }
  }

  stop() {
    for (const off of this.offs.splice(0)) {
      try {
        off();
      } catch {
        // ignore
      }
    }
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { HomeWindow, PAGE, PRELOAD, ACTIONS };
