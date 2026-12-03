'use strict';
// audio/index.js CaptureWindow with a stubbed Electron: a crashed capture page
// must not leave its hidden window behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { AudioFeed } = require('../lib/audiofeed');

const windows = [];
class FakeBrowserWindow extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.webContents = new EventEmitter();
    this.webContents.setWindowOpenHandler = () => {};
    windows.push(this);
  }
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  loadFile() { return new Promise(() => {}); }
}
const fakeSession = {
  setPermissionRequestHandler() {},
  setPermissionCheckHandler() {},
  setDisplayMediaRequestHandler() {},
};
const fakeElectron = {
  BrowserWindow: FakeBrowserWindow,
  session: { fromPartition: () => fakeSession },
  ipcMain: { on() {}, removeListener() {} },
};

const realLoad = Module._load;
test.before(() => {
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return realLoad.call(this, request, ...rest);
  };
});
test.after(() => { Module._load = realLoad; });

const { CaptureWindow } = require('../audio');
const alive = () => windows.filter((w) => !w.isDestroyed());

test('a crashed capture page destroys its window and reports failed', () => {
  windows.length = 0;
  const states = [];
  const cap = new CaptureWindow({ onSamples() {}, onState: (s) => states.push(s) });
  cap.start();
  assert.equal(alive().length, 1);
  windows[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(windows[0].isDestroyed(), true);
  assert.equal(cap.win, null);
  assert.deepEqual(states, ['failed']);
  cap.stop();
  assert.equal(alive().length, 0);
});

test('repeated crashes with the feed retrying leave no hidden windows behind', async (t) => {
  windows.length = 0;
  let feed = null;
  const cap = new CaptureWindow({ onSamples() {}, onState: (s) => feed && feed.state(s) });
  class FakeWS {
    constructor() { this.readyState = 0; this.bufferedAmount = 0; FakeWS.last = this; }
    send() {}
    close() { this.readyState = 3; }
  }
  feed = new AudioFeed({ url: 'ws://127.0.0.1:1/audio-in', capture: cap, WebSocketImpl: FakeWS, log: () => {}, retryMs: 5 });
  t.after(() => { feed.stop(); cap.dispose(); });
  feed.start();
  FakeWS.last.readyState = 1;
  FakeWS.last.onopen();
  FakeWS.last.onmessage({ data: JSON.stringify({ v: 1, type: 'audio_capture', on: true }) });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(alive().length, 1, `one capture window before crash ${i + 1}`);
    alive()[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.equal(alive().length, 0);
    await new Promise((r) => setTimeout(r, 30)); // the feed retries
  }
  assert.equal(alive().length, 1);
  feed.stop();
  cap.dispose();
  assert.equal(alive().length, 0);
  assert.equal(windows.length, 4);
});
