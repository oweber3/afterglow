'use strict';
// Tray flyout: where it opens, the click that hid it, and its height.
const test = require('node:test');
const assert = require('node:assert/strict');
const { flyoutBounds, clickOpens, clampHeight, REOPEN_GUARD_MS } = require('../lib/flyout');

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };
const size = { width: 360, height: 420 };

test('taskbar at the bottom: above the icon, inside the work area', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const tray = { x: 1700, y: 1040, width: 24, height: 32 };
  const b = flyoutBounds({ tray, workArea, bounds: SCREEN, size });
  assert.deepEqual(b, { x: 1532, y: 600, width: 360, height: 420 });
  // An icon near the right edge: kept on screen.
  const right = flyoutBounds({ tray: { x: 1890, y: 1040, width: 24, height: 32 }, workArea, bounds: SCREEN, size });
  assert.equal(right.x, 1920 - 360 - 12);
});

test('taskbar at the top, left or right', () => {
  const top = flyoutBounds({ tray: { x: 1700, y: 4, width: 24, height: 32 }, workArea: { x: 0, y: 48, width: 1920, height: 1032 }, bounds: SCREEN, size });
  assert.equal(top.y, 48 + 12);
  const left = flyoutBounds({ tray: { x: 10, y: 900, width: 32, height: 24 }, workArea: { x: 60, y: 0, width: 1860, height: 1080 }, bounds: SCREEN, size });
  assert.equal(left.x, 60 + 12);
  assert.equal(left.y, 1080 - 420 - 12, 'kept on screen');
  const right = flyoutBounds({ tray: { x: 1880, y: 500, width: 32, height: 24 }, workArea: { x: 0, y: 0, width: 1860, height: 1080 }, bounds: SCREEN, size });
  assert.equal(right.x, 1860 - 360 - 12);
  assert.equal(right.y, 512 - 210);
});

test("Windows doesn't say where the icon is: the taskbar's corner", () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const b = flyoutBounds({ tray: { x: 0, y: 0, width: 0, height: 0 }, workArea, bounds: SCREEN, size });
  assert.deepEqual([b.x, b.y], [1920 - 360 - 12, 1032 - 420 - 12]);
  const onSecond = flyoutBounds({ tray: null, workArea: { x: 1920, y: 0, width: 1280, height: 984 }, bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, size });
  assert.deepEqual([onSecond.x, onSecond.y], [1920 + 1280 - 360 - 12, 984 - 420 - 12]);
});

test('a small screen: the flyout shrinks to fit', () => {
  const b = flyoutBounds({ tray: null, workArea: { x: 0, y: 0, width: 800, height: 400 }, bounds: { x: 0, y: 0, width: 800, height: 440 }, size });
  assert.equal(b.height, 400 - 24);
  assert.equal(b.y, 12);
});

test('the click that hid it does not open it again', () => {
  assert.equal(clickOpens({ visible: true }), false);
  assert.equal(clickOpens({ visible: false, hiddenAt: 1000, now: 1000 + 50 }), false);
  assert.equal(clickOpens({ visible: false, hiddenAt: 1000, now: 1000 + REOPEN_GUARD_MS + 1 }), true);
  assert.equal(clickOpens({ visible: false }), true, 'never hidden yet');
});

test('page height is kept sane', () => {
  assert.equal(clampHeight(431.6), 432);
  assert.equal(clampHeight(10), 220);
  assert.equal(clampHeight(5000), 760);
  assert.equal(clampHeight('x'), null);
});

// -- the flyout window itself, against a fake Electron (AG78) ----------------------------
//
// The flyout is a local page: it shows itself when it has painted, so a page that never sends
// its ready message (a renderer that failed to start, or a slow one) costs the flyout no more
// than the messages it is missing. And if that renderer dies later, the page is loaded again.

function flyoutEnv() {
  const { EventEmitter } = require('node:events');
  const Module = require('node:module');

  class FakeWebContents extends EventEmitter {
    constructor() { super(); this.sent = []; this.openHandler = null; }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    send(channel, msg) { this.sent.push({ channel, msg }); }
    isDestroyed() { return false; }
  }

  class FakeWin extends EventEmitter {
    static all = [];
    constructor(opts) {
      super();
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this.destroyed = false;
      this.shown = 0;
      this.loaded = [];
      FakeWin.all.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.shown > 0; }
    isMinimized() { return false; }
    setMenu() {}
    setBounds() {}
    show() { this.shown += 1; }
    hide() { this.shown = 0; }
    focus() {}
    destroy() { this.destroyed = true; }
    loadFile(file) { this.loaded.push(file); return Promise.resolve(); }
  }

  const listened = new Set();
  const fakeElectron = {
    BrowserWindow: FakeWin,
    ipcMain: {
      on(channel) { listened.add(channel); },
      removeListener(channel) { listened.delete(channel); },
      handle() {},
      removeHandler() {},
    },
    screen: {
      getCursorScreenPoint: () => ({ x: 10, y: 10 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
    },
    app: { isPackaged: false, getVersion: () => '0.1.0' },
  };

  // Electron is required again inside start() and show(), so the fake stays in place until the
  // test is done with the flyout.
  const realLoad = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return realLoad.call(this, request, ...rest);
  };
  delete require.cache[require.resolve('../flyout')];
  delete require.cache[require.resolve('../home')];
  const mod = require('../flyout');
  const feed = new (require('node:events').EventEmitter)();
  feed.connected = false;
  feed.send = () => true;
  FakeWin.all = [];
  const flyout = new mod.FlyoutWindow({ feed, httpOrigin: 'http://127.0.0.1:1', log: () => {} });
  flyout.start();
  const cleanup = () => {
    try {
      flyout.stop();
    } finally {
      Module._load = realLoad;
    }
  };
  return { flyout, FakeWin, listened, cleanup };
}

test('the flyout opens on its own paint when its page never sends ready', () => {
  const { flyout, FakeWin, listened, cleanup } = flyoutEnv();
  try {
    const win = flyout.show({ x: 1800, y: 1040, width: 24, height: 24 });
    assert.equal(FakeWin.all.length, 1);
    assert.equal(win.loaded.length, 1, 'the page is loaded');
    assert.equal(win.shown, 0, 'not before it has painted');
    win.emit('ready-to-show');
    assert.equal(win.shown, 1, 'and then shown, ready message or not');
    assert.equal(flyout.pageReady, false, 'nothing pretends the page is ready');
    assert.ok(!win.webContents.sent.some((m) => m.msg?.type === 'snapshot'), 'no snapshot was sent');
    assert.ok(listened.has('flyout:ready') && listened.has('flyout:size'), 'main listens for the page');
  } finally {
    cleanup();
  }
});

test('the flyout loads its page again when the renderer dies, and shows it again next time', () => {
  const { flyout, cleanup } = flyoutEnv();
  try {
    const win = flyout.show({ x: 1800, y: 1040, width: 24, height: 24 });
    win.emit('ready-to-show');
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.equal(win.loaded.length, 2, 'the page is loaded again');
    assert.equal(flyout.win, win, 'the same window is kept');
    flyout.show({ x: 1800, y: 1040, width: 24, height: 24 });
    assert.equal(win.shown, 2, 'the next tray click shows it at once');
  } finally {
    cleanup();
  }
});
