'use strict';
// Window bookkeeping with a fake BrowserWindow (no Electron needed), plus a
// parse check of the files that need Electron to run.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { OverlayWindows, windowOptions, PAGE } = require('../manager');

class FakeWindow extends EventEmitter {
  static all = [];
  constructor(opts) {
    super();
    this.opts = opts;
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
    this.destroyed = false;
    this.calls = [];
    this.sent = [];
    this.webContents = new EventEmitter();
    this.webContents.setWindowOpenHandler = () => {};
    this.webContents.send = (ch, msg) => this.sent.push([ch, msg]);
    FakeWindow.all.push(this);
  }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
  setIgnoreMouseEvents(...a) { this.calls.push(['setIgnoreMouseEvents', ...a]); }
  setAlwaysOnTop(...a) { this.calls.push(['setAlwaysOnTop', ...a]); }
  showInactive() { this.calls.push(['showInactive']); }
  setBounds(b) { this.bounds = { ...b }; this.calls.push(['setBounds', b]); }
  getBounds() { return { ...this.bounds }; }
  loadFile(file, opts) { this.calls.push(['loadFile', file, opts]); return Promise.resolve(); }
}

const D1 = { monitorId: 'MON-1', name: 'Left', bounds: { x: 0, y: 0, width: 2560, height: 1440 } };
const D2 = { monitorId: 'MON-2', name: 'Right', bounds: { x: 2560, y: 0, width: 1080, height: 1920 } };

function make() {
  FakeWindow.all = [];
  return new OverlayWindows({ BrowserWindow: FakeWindow, query: { border: '6' } });
}

test('window options: transparent, click-through-ready, never focused, no taskbar, on top', () => {
  const o = windowOptions(D1.bounds);
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.focusable, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.alwaysOnTop, true);
  assert.equal(o.show, false);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.deepEqual({ x: o.x, y: o.y, width: o.width, height: o.height }, D1.bounds);
});

test('one window per enabled display; ignores the mouse and shows without focus', () => {
  const m = make();
  m.reconcile([D1, D2]);
  assert.equal(m.count, 2);
  const [w1] = FakeWindow.all;
  assert.deepEqual(w1.calls.find((c) => c[0] === 'setIgnoreMouseEvents'), ['setIgnoreMouseEvents', true], 'no mouse forwarding: it made the pointer flicker over the view');
  assert.deepEqual(w1.calls.find((c) => c[0] === 'setAlwaysOnTop'), ['setAlwaysOnTop', true, 'screen-saver']);
  assert.deepEqual(w1.calls.find((c) => c[0] === 'loadFile'), ['loadFile', PAGE, { query: { border: '6' } }]);
  w1.emit('ready-to-show');
  assert.ok(w1.calls.some((c) => c[0] === 'showInactive'));
  assert.ok(!w1.calls.some((c) => c[0] === 'show' || c[0] === 'focus'));
});

test('reconcile moves, keeps and closes windows', () => {
  const m = make();
  m.reconcile([D1, D2]);
  const [w1, w2] = FakeWindow.all;
  const moved = { ...D2, bounds: { x: -1080, y: 0, width: 1080, height: 1920 } };
  m.reconcile([D1, moved]);
  assert.equal(FakeWindow.all.length, 2, 'no new windows for a move');
  assert.deepEqual(w2.getBounds(), moved.bounds);
  m.reconcile([moved]);
  assert.equal(w1.isDestroyed(), true);
  assert.equal(m.count, 1);
  m.reconcile([]);
  assert.equal(w2.isDestroyed(), true);
  assert.equal(m.count, 0);
});

test('messages go only to windows whose page said ready', () => {
  const m = make();
  m.reconcile([D1, D2]);
  const [w1, w2] = FakeWindow.all;
  m.broadcast({ type: 'audio', level: 0.5 });
  assert.equal(w1.sent.length + w2.sent.length, 0);
  assert.equal(m.markReady(w1.webContents).monitorId, 'MON-1');
  m.broadcast({ type: 'audio', level: 0.5 });
  assert.deepEqual(w1.sent, [['overlay:msg', { type: 'audio', level: 0.5 }]]);
  assert.equal(w2.sent.length, 0);
  w1.webContents.emit('did-start-loading'); // reload: wait for ready again
  m.broadcast({ type: 'audio', level: 0.6 });
  assert.equal(w1.sent.length, 1);
  assert.equal(m.markReady({}), null);
});

test('closeAll destroys everything', () => {
  const m = make();
  m.reconcile([D1, D2]);
  m.closeAll();
  assert.ok(FakeWindow.all.every((w) => w.isDestroyed()));
  assert.equal(m.count, 0);
});

const sources = ['index.js', 'manager.js', 'preload.js', 'launch.js'].map((file) => path.join(__dirname, '..', file));
sources.push(path.join(path.dirname(PAGE), 'overlay.mjs'));
for (const file of sources) {
  test(`${path.basename(file)} parses`, () => {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}

test('two screens share one check for unchanged levels without losing a beat or a heartbeat', () => {
  let time = 0;
  const m = make();
  m.reconcile([D1, D2]);
  for (const win of FakeWindow.all) m.markReady(win.webContents);
  for (let frame = 0; frame < 30; frame++) {
    time = frame * 1000 / 30;
    m.broadcast({ type: 'audio', level: 0.4, beat: frame === 2 }, time);
  }
  for (const win of FakeWindow.all) {
    assert.equal(win.sent.filter(([, msg]) => msg.beat).length, 1);
    assert.ok(win.sent.length >= 4 && win.sent.length <= 6, win.sent.length + ' updates per screen');
    win.sent = [];
  }
  m.broadcast({ type: 'audio', level: 0.5 }, 1000);
  m.broadcast({ type: 'settings', glow_enabled: false });
  m.broadcast({ type: 'audio', level: 0.7, beat: true }, 1100);
  m.broadcast({ type: 'settings', glow_enabled: true, reduced_motion: true });
  m.broadcast({ type: 'audio', level: 0.8 }, 1200);
  m.broadcast({ type: 'settings', glow_enabled: true, reduced_motion: false });
  m.broadcast({ type: 'audio', level: 0.6 }, 1300);
  for (const win of FakeWindow.all) {
    assert.deepEqual(win.sent.map(([, msg]) => msg.level).filter(Number.isFinite), [0.5, 0.6]);
  }
});
