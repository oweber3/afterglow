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
    this.fullScreen = false;
    this.simpleFullScreen = false;
    this.calls = [];
    FakeWin.all.push(this);
  }

  isDestroyed() { return this.destroyed; }
  loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
  destroy() { this.destroyed = true; }
  show() {}
  showInactive() {}
  focus() {}
  setBounds(b) { this.calls.push(['bounds', b]); }
  setFullScreen(v) { this.fullScreen = Boolean(v); this.calls.push(['full', Boolean(v)]); }
  isFullScreen() { return this.fullScreen; }
  isSimpleFullScreen() { return this.simpleFullScreen; }
  setSimpleFullScreen(v) { this.simpleFullScreen = Boolean(v); this.calls.push(['simple', Boolean(v)]); }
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
  return managed(platform).win;
}

// The manager and its one window, with the callbacks main.js gives it.
function managed(platform, { onExitRequest = () => {} } = {}) {
  FakeWin.all = [];
  const wm = new WindowManager({ baseUrl: 'http://127.0.0.1:8805', platform, log: () => {}, onExitRequest });
  wm.reconcile([{ monitorId: 'm1', name: 'Built-in', display: DISPLAY, bounds: DISPLAY.bounds, view: 'kinetic' }]);
  assert.equal(FakeWin.all.length, 1);
  return { wm, win: FakeWin.all[0] };
}

// A key event on a view window, as Electron delivers it to before-input-event.
function key(win, over = {}) {
  win.webContents.emit('before-input-event', {}, {
    type: 'keyDown', key: 'Escape', alt: false, control: false, shift: false, meta: false, ...over,
  });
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

// -- main-process recovery: a view window whose page dies comes back on its own ----------

test('a view window whose page crashed is loaded again, and a failed load is retried', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win } = managed('win32');
  const url = win.loaded[0];
  assert.equal(win.loaded.length, 1);

  // The page itself died: loaded again after the retry delay (not before it, and only once).
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  t.mock.timers.tick(1999);
  assert.equal(win.loaded.length, 1, 'waits for the retry delay');
  t.mock.timers.tick(1);
  assert.deepEqual(win.loaded, [url, url], 'the view is back');

  // A load that failed: the same retry, but not for a subframe and not for a load that a newer
  // one aborted (code -3), which is what a fast view switch looks like.
  win.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', url, false);
  t.mock.timers.tick(5000);
  assert.equal(win.loaded.length, 2, 'a subframe failure is not the page');
  win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', url, true);
  t.mock.timers.tick(5000);
  assert.equal(win.loaded.length, 2, 'an aborted load was replaced by another');
  win.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', url, true);
  t.mock.timers.tick(2000);
  assert.equal(win.loaded.length, 3, 'a main-frame failure is retried');

  // A window that has gone away is not reloaded behind everyone's back.
  win.destroy();
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  t.mock.timers.tick(5000);
  assert.equal(win.loaded.length, 3);
});

// -- the Windows Escape routes: who takes an Esc on a view window ------------------------

test('a Windows view window leaves full screen on Esc until its preload is running', () => {
  const exits = [];
  const { wm, win } = managed('win32', { onExitRequest: (reason) => exits.push(reason) });

  // Not ready: the view preload is not there to take the key (a load that failed, a backend that
  // is restarting), so main leaves full screen instead.
  key(win);
  assert.deepEqual(exits, ['escape']);
  // Only a plain Escape keyDown: no modifiers, not keyUp, not the key held down.
  for (const over of [{ alt: true }, { control: true }, { shift: true }, { meta: true },
    { type: 'keyUp' }, { key: 'Esc' }]) {
    key(win, over);
  }
  assert.deepEqual(exits, ['escape']);

  // The page is running: its preload owns Esc from here (it decides between closing a popover
  // and leaving full screen), so main must not do anything with the key twice.
  wm.markViewReady(win.webContents);
  key(win);
  assert.deepEqual(exits, ['escape']);

  // A reload of the page itself takes the preload away again, so main is back in charge.
  win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  key(win);
  assert.deepEqual(exits, ['escape', 'escape']);

  // Alt+F4 and the window's close button: never an empty screen, back to the home window.
  let prevented = false;
  win.emit('close', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(exits, ['escape', 'escape', 'close']);
});

// -- Eclipse: each of its windows is told the whole suite (lib/suite.js) -----------------

// A screen showing Eclipse: what Controller.getEnabledDisplays() hands the window manager.
function screen(id, name, bounds, primary) {
  return { monitorId: id, number: 1, name, bounds, primary, display: { id, primary, bounds }, view: 'eclipse' };
}

const DESK = screen('desk', 'XV275U F5', { x: 0, y: 0, width: 2560, height: 1440 }, true);
const TALL = screen('tall', 'VG249Q3A', { x: 2560, y: -240, width: 1080, height: 1920 }, false);

function openSuite(wanted, platform = 'win32') {
  FakeWin.all = [];
  const wm = new WindowManager({ baseUrl: 'http://127.0.0.1:8805', platform, log: () => {} });
  wm.reconcile(wanted);
  return { wm, wins: FakeWin.all };
}

// The suite one Eclipse window was opened with.
const suiteOf = (win) => JSON.parse(new URL(win.loaded.at(-1)).searchParams.get('suite'));

test('one Eclipse screen is told it is the lyrics screen, alone', () => {
  const { wins } = openSuite([DESK]);
  const url = new URL(wins[0].loaded[0]);
  assert.equal(url.pathname, '/views/eclipse/');
  assert.equal(url.searchParams.get('monitor'), 'desk');
  assert.deepEqual(suiteOf(wins[0]), {
    v: 1, me: 'desk',
    screens: [{ id: 'desk', role: 'lyrics', x: 0, y: 0, w: 2560, h: 1440, tv: false }],
  });
});

test('two Eclipse screens get their own role, and each is told both', () => {
  const { wins } = openSuite([DESK, TALL]);
  assert.equal(wins.length, 2);
  const [desk, tall] = wins;
  const deskSuite = suiteOf(desk);
  assert.deepEqual(deskSuite, { ...suiteOf(tall), me: 'desk' }, 'the same screens, only me differs');
  assert.deepEqual(deskSuite.screens.map((s) => [s.id, s.role]), [['desk', 'lyrics'], ['tall', 'cover']]);
  assert.equal(suiteOf(tall).me, 'tall');
});

test('a window not showing Eclipse gets no suite parameter', () => {
  const { wins } = openSuite([DESK, { ...TALL, view: 'kinetic' }]);
  const kinetic = wins.find((w) => w.loaded[0].includes('/views/kinetic/'));
  assert.equal(new URL(kinetic.loaded[0]).searchParams.has('suite'), false);
  assert.equal(new URL(kinetic.loaded[0]).searchParams.get('monitor'), 'tall');
});

test('AG41: display-metrics bounds changes update a Windows fullscreen window without leaving full screen', () => {
  const { wm, wins } = openSuite([{ ...DESK, view: 'kinetic' }], 'win32');
  const win = wins[0];
  win.emit('ready-to-show');
  assert.deepEqual(win.calls, [['bounds', DESK.bounds], ['full', true]]);
  assert.equal(win.isFullScreen(), true);

  // Display metrics / DPI scale change updates bounds: must not toggle setFullScreen(false).
  const scaled = { x: 0, y: 0, width: 2048, height: 1152 };
  wm.reconcile([{ ...DESK, view: 'kinetic', bounds: scaled }]);
  assert.deepEqual(win.calls.slice(2), [['bounds', scaled]]);
  assert.equal(win.isFullScreen(), true);
  assert.equal(win.calls.some(([kind, val]) => kind === 'full' && val === false), false);
});

test('AG41: bounds changes before ready-to-show wait and place once with the latest bounds', () => {
  const { wm, wins } = openSuite([{ ...DESK, view: 'kinetic' }], 'win32');
  const win = wins[0];
  const updated = { x: 0, y: 0, width: 1920, height: 1080 };
  wm.reconcile([{ ...DESK, view: 'kinetic', bounds: updated }]);
  assert.deepEqual(win.calls, [], 'not placed before ready-to-show');

  win.emit('ready-to-show');
  assert.deepEqual(win.calls, [['bounds', updated], ['full', true]]);
});

test('an Eclipse window reloads only when its suite data changes', () => {
  const { wm, wins } = openSuite([DESK, TALL]);
  const [desk, tall] = wins;
  wm.reconcile([DESK, TALL]);
  assert.equal(desk.loaded.length, 1, 'nothing changed: no reload');
  assert.equal(tall.loaded.length, 1);

  // a screen that joins the suite changes what every Eclipse window is told
  const third = screen('third', 'LG ULTRAGEAR', { x: -1920, y: 0, width: 1920, height: 1080 }, false);
  wm.reconcile([DESK, TALL, third]);
  assert.equal(desk.loaded.length, 2);
  assert.equal(tall.loaded.length, 2, 'the cover screen is told about the new space screen');
  assert.deepEqual(suiteOf(desk).screens.map((s) => [s.id, s.role]), [['third', 'space'], ['desk', 'lyrics'], ['tall', 'cover']]);

  // and a screen renamed to a TV is a different suite too
  wm.reconcile([DESK, { ...TALL, name: 'Sony BRAVIA' }, third]);
  assert.equal(desk.loaded.length, 3);
  assert.deepEqual(suiteOf(tall).screens.map((s) => s.tv), [false, false, true]);
});

test('a window not showing Eclipse keeps its URL while the suite changes around it', () => {
  const kinetic = { ...TALL, view: 'kinetic' };
  const { wm, wins } = openSuite([DESK, kinetic]);
  const [desk, window] = wins;
  wm.reconcile([DESK, kinetic, screen('third', 'LG ULTRAGEAR', { x: -1920, y: 0, width: 1920, height: 1080 }, false)]);
  assert.equal(desk.loaded.length, 2, 'the Eclipse window is told about the new screen');
  assert.equal(window.loaded.length, 1, 'the Kinetic window is not');
});
