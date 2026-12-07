'use strict';
// The lyric view windows' options, with a fake Electron (they run on any computer).
//
// What matters here: only the default background throttling lets a window another
// window fully covers report itself hidden, which is how a covered view stops
// drawing (web/shared/visibility.js pauses the loop and the view re-syncs on
// return). That is a macOS-only choice: Windows keeps the page running whatever
// covers it. See the comment in lib/windows.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.openHandler = null;
  }

  setWindowOpenHandler(fn) {
    this.openHandler = fn;
  }
}

class FakeWin extends EventEmitter {
  static all = [];

  constructor(opts) {
    super();
    this.opts = opts;
    this.webContents = new FakeWebContents();
    this.loaded = [];
    this.destroyed = false;
    FakeWin.all.push(this);
  }

  isDestroyed() { return this.destroyed; }
  loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
  destroy() { this.destroyed = true; }
  show() {}
  showInactive() {}
  focus() {}
  setBounds() {}
  setFullScreen() {}
  isFullScreen() { return false; }
  isSimpleFullScreen() { return false; }
  setSimpleFullScreen() {}
}

// lib/windows.js requires electron at load; give it the fake window class.
const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'electron') return { BrowserWindow: FakeWin, screen: { getPrimaryDisplay: () => ({ id: 1 }) } };
  return realLoad.call(this, request, ...rest);
};
const { WindowManager } = require('../lib/windows');
const { windowOptions } = require('../overlay/manager');
Module._load = realLoad;

const DISPLAY = { id: 1, primary: true, bounds: { x: 0, y: 0, width: 1512, height: 982 } };

function openWindow(platform) {
  FakeWin.all = [];
  const wm = new WindowManager({ baseUrl: 'http://127.0.0.1:8805', platform, log: () => {} });
  wm.reconcile([{ monitorId: 'm1', name: 'Built-in', display: DISPLAY, bounds: DISPLAY.bounds, view: 'kinetic' }]);
  assert.equal(FakeWin.all.length, 1);
  return FakeWin.all[0];
}

test('a Mac lyric window stops drawing while another window covers it', () => {
  const win = openWindow('darwin');
  assert.equal(win.opts.webPreferences.backgroundThrottling, true, 'the default: visibleState follows occlusion');
  assert.equal(win.loaded.length, 1);
  assert.ok(win.loaded[0].endsWith('/views/kinetic/?monitor=m1'), win.loaded[0]);
});

test('a Windows or Linux lyric window keeps drawing, covered or not', () => {
  for (const platform of ['win32', 'linux']) {
    const win = openWindow(platform);
    assert.equal(win.opts.webPreferences.backgroundThrottling, false, platform);
  }
});

test('the page stays sandboxed on either platform', () => {
  for (const platform of ['darwin', 'win32']) {
    const win = openWindow(platform);
    assert.equal(win.opts.webPreferences.contextIsolation, true);
    assert.equal(win.opts.webPreferences.nodeIntegration, false);
    assert.equal(win.opts.webPreferences.sandbox, true);
    assert.equal(win.opts.webPreferences.preload, path.join(__dirname, '..', 'viewpreload.js'));
    assert.equal(win.opts.show, false);
  }
});

test('the glow overlay keeps running under other windows', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(windowOptions(DISPLAY.bounds, platform).webPreferences.backgroundThrottling, false, platform);
  }
});
