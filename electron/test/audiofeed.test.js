'use strict';
// macOS system audio plumbing: lib/audiofeed.js (app <-> backend /audio-in)
// and lib/audiohelper.js (where the capture runs). No Electron needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { AudioFeed } = require('../lib/audiofeed');
const { captureMode, bundlePath, openArgs, helperArgs, alive, HELPER_SCRIPT } = require('../lib/audiohelper');

function fakeSocketClass() {
  const sockets = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
      if (this.onclose) this.onclose();
    }
    msg(obj) {
      this.onmessage({ data: JSON.stringify(obj) });
    }
  }
  return { FakeWS, sockets };
}

function fakeCapture() {
  return {
    calls: [],
    start() { this.calls.push('start'); },
    stop() { this.calls.push('stop'); },
  };
}

function setup(opts = {}) {
  const { FakeWS, sockets } = fakeSocketClass();
  const capture = fakeCapture();
  const logs = [];
  const feed = new AudioFeed({ url: 'ws://127.0.0.1:8931/audio-in', capture, WebSocketImpl: FakeWS,
    log: (...a) => logs.push(a.join(' ')), ...opts });
  feed.start();
  const ws = sockets[0];
  ws.open();
  return { feed, capture, ws, sockets, logs };
}

const texts = (ws) => ws.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d));

test('connects to /audio-in and follows audio_capture on/off', () => {
  const { feed, capture, ws } = setup();
  assert.equal(ws.url, 'ws://127.0.0.1:8931/audio-in');
  ws.msg({ v: 1, type: 'audio_capture', on: false });
  assert.deepEqual(capture.calls, []); // already off
  ws.msg({ v: 1, type: 'audio_capture', on: true });
  ws.msg({ v: 1, type: 'audio_capture', on: true });
  assert.deepEqual(capture.calls, ['start']);
  ws.msg({ v: 1, type: 'audio_capture', on: false });
  assert.deepEqual(capture.calls, ['start', 'stop']);
  feed.stop();
});

test('sends samples as binary frames only while wanted and connected', () => {
  const { feed, ws } = setup();
  const block = new Float32Array(512).buffer;
  assert.equal(feed.samples(block), false); // not wanted yet
  ws.msg({ type: 'audio_capture', on: true });
  assert.equal(feed.samples(block), true);
  assert.equal(ws.sent.filter((d) => d instanceof ArrayBuffer).length, 1);
  assert.equal(feed.sent, 512);
  ws.bufferedAmount = 1e6; // the socket backed up: drop, don't queue
  assert.equal(feed.samples(block), false);
  assert.equal(feed.dropped, 1024);
  feed.stop();
});

test('reports capture states to the backend', () => {
  const { feed, ws, logs } = setup();
  ws.msg({ type: 'audio_capture', on: true });
  feed.state('capturing');
  feed.state('denied');
  assert.deepEqual(texts(ws).map((m) => [m.type, m.state]),
    [['audio_capture_state', 'capturing'], ['audio_capture_state', 'denied']]);
  assert.ok(logs.some((l) => l.includes('System Audio Recording')));
  feed.stop();
});

test('a connection lost stops the capture; the backend restarts it after reconnecting', async () => {
  const { feed, capture, sockets } = setup();
  feed.client.minDelayMs = 5;
  feed.client.delay = 5;
  sockets[0].msg({ type: 'audio_capture', on: true });
  sockets[0].close();
  assert.deepEqual(capture.calls, ['start', 'stop']);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sockets.length, 2);
  sockets[1].open();
  sockets[1].msg({ type: 'audio_capture', on: true });
  assert.deepEqual(capture.calls, ['start', 'stop', 'start']);
  feed.stop();
  assert.deepEqual(capture.calls, ['start', 'stop', 'start', 'stop']);
});

test('a capture that fails while wanted is retried once after a pause', async () => {
  const { feed, capture, ws } = setup({ retryMs: 10 });
  ws.msg({ type: 'audio_capture', on: true });
  feed.state('failed');
  feed.state('failed'); // a second report does not schedule a second retry
  assert.deepEqual(capture.calls, ['start', 'stop']);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(capture.calls, ['start', 'stop', 'start']);
  feed.stop();
});

test('no retry once audio is no longer wanted', async () => {
  const { feed, capture, ws } = setup({ retryMs: 10 });
  ws.msg({ type: 'audio_capture', on: true });
  feed.state('failed');
  ws.msg({ type: 'audio_capture', on: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(capture.calls, ['start', 'stop']);
  feed.stop();
});

test('a capture that throws on start is reported as failed', () => {
  const { FakeWS, sockets } = fakeSocketClass();
  const capture = { start() { throw new Error('no'); }, stop() {} };
  const feed = new AudioFeed({ url: 'ws://x/audio-in', capture, WebSocketImpl: FakeWS, retryMs: 1e6 });
  feed.start();
  sockets[0].open();
  sockets[0].msg({ type: 'audio_capture', on: true });
  assert.deepEqual(texts(sockets[0]).map((m) => m.state), ['failed']);
  feed.stop();
});

// -- where the capture runs ----------------------------------------------------------
test('capture mode: in the backend on Windows, in-process when the app is its own, else a helper', () => {
  assert.equal(captureMode({ platform: 'win32', packaged: true, ppid: 1 }), 'off');
  assert.equal(captureMode({ platform: 'darwin', packaged: true, ppid: 4242 }), 'in-process');
  assert.equal(captureMode({ platform: 'darwin', packaged: false, ppid: 1 }), 'in-process'); // started by open/Finder
  assert.equal(captureMode({ platform: 'darwin', packaged: false, ppid: 4242 }), 'helper'); // npm start in a terminal
  assert.equal(captureMode({ platform: 'darwin', packaged: false, ppid: 4242, env: { AFTERGLOW_AUDIO_CAPTURE: 'off' } }), 'off');
  assert.equal(captureMode({ platform: 'darwin', packaged: true, ppid: 1, env: { AFTERGLOW_AUDIO_CAPTURE: 'helper' } }), 'helper');
  assert.equal(captureMode({ platform: 'darwin', packaged: false, ppid: 9, env: { AFTERGLOW_AUDIO_CAPTURE: 'x' } }), 'helper');
});

test('the helper is started through Launch Services with its arguments', () => {
  const exe = '/r/electron/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
  assert.equal(bundlePath(exe), '/r/electron/node_modules/electron/dist/Electron.app');
  assert.equal(bundlePath('/usr/local/bin/electron'), null);
  const args = openArgs({ bundle: '/E.app', url: 'ws://127.0.0.1:8931/audio-in', parentPid: 77, logPipe: '/tmp/p.fifo' });
  assert.deepEqual(args, ['-n', '-g', '-a', '/E.app', '--stdout', '/tmp/p.fifo', '--stderr', '/tmp/p.fifo',
    '--args', HELPER_SCRIPT, '--url=ws://127.0.0.1:8931/audio-in', '--parent-pid=77']);
  assert.ok(HELPER_SCRIPT.replace(/\\/g, '/').endsWith('audio/helper.js')); // Windows paths use backslashes
  assert.deepEqual(openArgs({ bundle: '/E.app', url: 'u', parentPid: 5 }).slice(0, 5), ['-n', '-g', '-a', '/E.app', '--args']);
});

test('the helper reads its arguments and checks its parent', () => {
  assert.deepEqual(helperArgs([HELPER_SCRIPT, '--url=ws://h/audio-in', '--parent-pid=123', '-psn_0_1']),
    { url: 'ws://h/audio-in', parentPid: 123 });
  assert.deepEqual(helperArgs(['--parent-pid=1', '--parent-pid=abc']), { url: null, parentPid: null });
  assert.equal(alive(process.pid), true);
  assert.equal(alive(2 ** 22 + 12345), false);
});
