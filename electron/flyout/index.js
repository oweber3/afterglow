'use strict';
// Tray flyout (main process): the small panel that opens above the tray icon on a
// left click (Windows). The song, the full screen button and a look per screen; a
// way into the home window, Settings, and Quit. It hides when it loses the focus.
// Right-click still opens the tray menu.
//
// It gets the same messages as the home window (status, track, playback, and the
// app state through setApp) and sends back actions, so it reuses HomeWindow for
// that and only makes its own window.

const path = require('node:path');
const { CHANNELS } = require('../lib/settingsbridge');
const { HomeWindow } = require('../home');
const { flyoutBounds, clickOpens, clampHeight } = require('../lib/flyout');

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const SIZE = { width: 360, height: 420 }; // the height follows the page (flyout:size)
const ACTIONS = ['toggleFullScreen', 'setView', 'openHome', 'openSettings', 'quit', 'close', 'toggleFloating'];
const BG = '#0d0f17'; // flyout.css --panel

class FlyoutWindow extends HomeWindow {
  constructor(opts) {
    super(opts);
    this.channels = { ready: CHANNELS.flyoutReady, msg: CHANNELS.flyoutMsg, action: CHANNELS.flyoutAction };
    this.actions = ACTIONS;
    this.name = 'flyout';
    this.size = { ...SIZE };
    this.anchor = null; // the tray icon's bounds when it was last opened
    this.hiddenAt = 0;
  }

  start() {
    super.start();
    const { ipcMain } = require('electron');
    const onSize = (ev, msg) => {
      if (!this.win || this.win.isDestroyed() || ev.sender !== this.win.webContents) return;
      const h = clampHeight(msg && msg.height);
      if (h === null || h === this.size.height) return;
      this.size.height = h;
      if (this.win.isVisible()) this.place();
    };
    ipcMain.on(CHANNELS.flyoutSize, onSize);
    this.offs.push(() => ipcMain.removeListener(CHANNELS.flyoutSize, onSize));
  }

  // A left click on the tray icon. trayBounds: tray.getBounds().
  toggle(trayBounds) {
    if (this.visible) {
      this.hide();
      return;
    }
    if (!clickOpens({ visible: false, hiddenAt: this.hiddenAt })) return; // that click is what hid it
    this.show(trayBounds);
  }

  show(trayBounds = this.anchor) {
    this.anchor = trayBounds || this.anchor;
    const fresh = !(this.win && !this.win.isDestroyed());
    const win = fresh ? this.create() : this.win;
    this.place();
    if (!fresh) {
      win.show();
      win.focus();
    } else {
      win.once('ready-to-show', () => {
        if (win.isDestroyed()) return;
        this.place();
        win.show();
        win.focus();
      });
    }
    return win;
  }

  hide() {
    if (!this.win || this.win.isDestroyed() || !this.win.isVisible()) return;
    this.hiddenAt = Date.now();
    this.win.hide();
  }

  place() {
    if (!this.win || this.win.isDestroyed()) return;
    const { screen } = require('electron');
    const a = this.anchor;
    const point = a && a.width > 0 ? { x: Math.round(a.x + a.width / 2), y: Math.round(a.y + a.height / 2) } : screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    this.win.setBounds(flyoutBounds({ tray: a, workArea: display.workArea, bounds: display.bounds, size: this.size }));
  }

  create() {
    const { BrowserWindow } = require('electron');
    const win = new BrowserWindow({
      width: this.size.width,
      height: this.size.height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Afterglow',
      backgroundColor: BG,
      roundedCorners: true,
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
      if (ev && ev.level === 'error') this.log(`flyout page error: ${ev.message}`);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`flyout page crashed (${details.reason}); reloading`);
      if (!win.isDestroyed()) win.loadFile(PAGE).catch(() => {});
    });
    win.on('blur', () => this.hide());
    // Alt+F4 hides it; it is made again only if destroyed.
    win.on('close', (ev) => {
      if (this.allowClose) return;
      ev.preventDefault();
      this.hide();
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.pageReady = false;
      }
    });
    win.loadFile(PAGE).catch((err) => this.log(`flyout page failed to load: ${err.message}`));
    return win;
  }

  stop() {
    this.allowClose = true;
    super.stop();
  }
}

module.exports = { FlyoutWindow, PAGE, PRELOAD, ACTIONS };
