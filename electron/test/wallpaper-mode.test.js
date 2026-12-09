'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wallpaperLookURL, wallpaperCaptureGeometry, createWallpaperMode } = require('../lib/wallpaper-mode');

test('wallpaper URL uses the primary Bubbles configuration and a header-free Full view', () => {
  const url = new URL(wallpaperLookURL('http://127.0.0.1:8766', [
    { primary: false, monitorId: 'other' }, { primary: true, monitorId: 'left / right' },
  ]));
  assert.equal(url.pathname, '/views/bubbles/');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    monitor: 'left / right', wallpaper: '1', fps: '60', quality: 'full',
  });
});

test('wallpaper capture fits a scaled Retina desktop within the physical panel', () => {
  const display = { bounds: { width: 1920, height: 1243 }, scaleFactor: 2 };
  const { size, zoomFactor } = wallpaperCaptureGeometry(display, { width: 2880, height: 1864 });
  assert.deepEqual(size, { width: 2878, height: 1864 });
  assert.equal(zoomFactor, 1864 / 1243);
});

test('wallpaper capture keeps the backing resolution at native scale or when panel size is unknown', () => {
  const display = { bounds: { width: 1440, height: 932 }, scaleFactor: 2 };
  const expected = { size: { width: 2880, height: 1864 }, zoomFactor: 2 };
  assert.deepEqual(wallpaperCaptureGeometry(display, { width: 2880, height: 1864 }), expected);
  assert.deepEqual(wallpaperCaptureGeometry(display, null), expected);
});

function fixture(overrides = {}) {
  const calls = [];
  const mode = createWallpaperMode({
    getURL: () => 'http://127.0.0.1:8766/views/bubbles/?wallpaper=1',
    prepare: async () => { calls.push('prepare'); },
    apply: async () => { calls.push('apply'); },
    restore: async () => { calls.push('restore'); },
    teardown: async () => { calls.push('teardown'); },
    keepDisplayAwake: () => {
      calls.push('keep-display-awake');
      return () => calls.push('release-display');
    },
    ...overrides,
  });
  return { mode, calls };
}

test('Start and Stop apply and restore once, serializing overlapping clicks', async () => {
  const { mode, calls } = fixture();
  await Promise.all([mode.start(), mode.start()]);
  assert.equal(mode.state().active, true);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake']);
  await Promise.all([mode.stop(), mode.stop()]);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake', 'restore', 'release-display', 'teardown']);
  assert.equal(mode.state().active, false);
});

test('failed activation rolls back before stopping the renderer', async () => {
  const { mode, calls } = fixture({ apply: async () => { throw Error('Could not activate'); } });
  await mode.start();
  assert.deepEqual(calls, ['prepare', 'restore', 'teardown']);
  assert.equal(mode.state().active, false);
  assert.match(mode.state().error, /Could not activate/);
});

test('failed restoration keeps Stop available and the renderer running', async () => {
  let attempts = 0;
  const { mode, calls } = fixture({ restore: async () => { if (!attempts++) throw Error('Busy'); } });
  await mode.start();
  await mode.stop();
  assert.equal(mode.state().active, true);
  assert.match(mode.state().error, /Busy/);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake']);
  await mode.stop();
  assert.equal(mode.state().active, false);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake', 'release-display', 'teardown']);
});

test('Start requires the running backend', async () => {
  const { mode, calls } = fixture({ getURL: () => null });
  await mode.start();
  assert.deepEqual(calls, []);
  assert.match(mode.state().error, /connect/i);
});

test('a renderer teardown failure can be retried through Stop', async () => {
  let attempts = 0;
  const { mode, calls } = fixture({ teardown: async () => { if (!attempts++) throw Error('Busy'); } });
  await mode.start();
  await mode.stop();
  assert.equal(mode.state().active, true);
  assert.match(mode.state().error, /Busy/);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake', 'restore', 'release-display']);
  await mode.stop();
  assert.equal(mode.state().active, false);
  assert.equal(attempts, 2);
  assert.equal(calls.filter((call) => call === 'release-display').length, 1);
});
