'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wallpaperLookURL, wallpaperCaptureGeometry, createWallpaperMode } = require('../lib/wallpaper-mode');

test('wallpaper URL with no look picked falls back to Bubbles on the primary screen, header-free and Full', () => {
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

// The lock screen shows the look picked in Home, not always Bubbles (the bug this fixes).
test('wallpaper URL shows the look Home picked for the main screen', () => {
  const displays = [{ primary: true, monitorId: 'main', view: 'neon' }];
  for (const [view, folder] of [['kinetic', 'kinetic'], ['notifications', 'notifications'], ['album_art', 'album'], ['eclipse', 'eclipse']]) {
    const url = new URL(wallpaperLookURL('http://127.0.0.1:8766', displays, view));
    assert.equal(url.pathname, `/views/${folder}/`, view);
    assert.equal(url.searchParams.get('wallpaper'), '1');
    assert.equal(url.searchParams.get('monitor'), 'main');
  }
  // No pick (or one that is not a look): the main screen's own look while it shows lyrics.
  for (const view of [undefined, null, 'off', '../x', 'nope']) {
    assert.equal(new URL(wallpaperLookURL('http://127.0.0.1:8766', displays, view)).pathname, '/views/neon/', String(view));
  }
  // Nothing at all: Bubbles, as before.
  assert.equal(new URL(wallpaperLookURL('http://127.0.0.1:8766', [], 'off')).pathname, '/views/bubbles/');
});

test('picking another look while lock screen mode is on restarts it with that look; the same look does nothing', async () => {
  let url = 'http://127.0.0.1:8766/views/bubbles/?wallpaper=1';
  const prepared = [];
  const { mode, calls } = fixture({
    getURL: () => url,
    prepare: async (address) => { calls.push('prepare'); prepared.push(address); },
  });
  await mode.start();
  await mode.update(); // the same look again: nothing
  await mode.start(); // Start while on: nothing, as before
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake']);
  url = 'http://127.0.0.1:8766/views/kinetic/?wallpaper=1';
  await mode.update();
  assert.equal(mode.state().active, true);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake',
    'restore', 'release-display', 'teardown', 'prepare', 'apply', 'keep-display-awake']);
  assert.deepEqual(prepared, ['http://127.0.0.1:8766/views/bubbles/?wallpaper=1', url]);
  // Stop still turns it off, once.
  await mode.stop();
  assert.equal(mode.state().active, false);
  assert.equal(calls.filter((call) => call === 'release-display').length, 2);
  assert.equal(calls.at(-1), 'teardown');
});

test('a look change queued behind Stop does not turn lock screen mode back on', async () => {
  let url = 'http://127.0.0.1:8766/views/bubbles/?wallpaper=1';
  const { mode, calls } = fixture({ getURL: () => url });
  await mode.start();
  url = 'http://127.0.0.1:8766/views/kinetic/?wallpaper=1';
  await Promise.all([mode.stop(), mode.update()]);
  assert.equal(mode.state().active, false);
  assert.deepEqual(calls, ['prepare', 'apply', 'keep-display-awake', 'restore', 'release-display', 'teardown']);
  await mode.update(); // off: a look change does nothing
  assert.equal(calls.length, 6);
});

test('a look change with no address yet waits, and a failed switch is tried again', async () => {
  let url = 'http://127.0.0.1:8766/views/bubbles/?wallpaper=1';
  let failTeardown = false;
  const { mode, calls } = fixture({
    getURL: () => url,
    teardown: async () => { calls.push('teardown'); if (failTeardown) { failTeardown = false; throw Error('Busy'); } },
  });
  await mode.start();
  url = null; // the feed is away
  await mode.update();
  assert.equal(calls.length, 3, 'nothing until there is an address');
  url = 'http://127.0.0.1:8766/views/kinetic/?wallpaper=1';
  failTeardown = true;
  await mode.update();
  assert.match(mode.state().error, /Busy/);
  assert.equal(mode.state().active, true, 'Stop stays available');
  await mode.update(); // the same look again: tried again, not skipped
  assert.equal(mode.state().error, '');
  assert.equal(mode.state().active, true);
  assert.deepEqual(calls.slice(-3), ['prepare', 'apply', 'keep-display-awake']);
  await mode.stop();
  assert.equal(mode.state().active, false);
});

test('the lock screen renderer accepts any look, not only Bubbles', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const worker = fs.readFileSync(path.join(__dirname, '..', 'lib', 'wallpaper-worker.js'), 'utf8');
  assert.doesNotMatch(worker, /\/views\/bubbles\//);
  assert.ok(worker.includes(String.raw`/^\/views\/[a-z0-9_]{1,40}\/$/.test(address.pathname)`), 'one safe folder under /views/');
});

test('Home sends the main screen\'s look with Start, and again when it changes while on', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const home = fs.readFileSync(path.join(__dirname, '..', 'home', 'renderer', 'home.mjs'), 'utf8');
  assert.match(home, /lockScreenLookSent = renderLookPicker\.mainScreenLook\(\);\r?\n\s*bridge\.action\("startLockScreen", lockScreenLookSent \? \{ view: lockScreenLookSent \} : undefined\);/);
  assert.match(home, /bridge\.action\("stopLockScreen"\);/, 'Stop is unchanged');
  assert.match(home, /bridge\.action\("setLockScreenLook", \{ view \}\);/, 'a look change is its own action');
  assert.match(home, /if \(!lockScreen\?\.active \|\| lockScreen\.busy\) return;/, 'only while on and settled');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /lockScreenLook = lookView\(arg && typeof arg === 'object' \? arg\.view : null\) \|\| lockScreenLook;/);
  assert.match(main, /wallpaperLookURL\(HTTP_URL, controller\.getEnabledDisplays\(\), lockScreenLook\)/);
  assert.match(main, /if \(action === 'setLockScreenLook' && !shuttingDown\) \{[^}]*return wallpaperMode\?\.update\(\);/);
  assert.match(main, /if \(wallpaperMode\?\.state\(\)\.active && !shuttingDown\) wallpaperMode\.update\(\);/, 'retried when the feed is back');
  const actions = fs.readFileSync(path.join(__dirname, '..', 'home', 'index.js'), 'utf8');
  assert.match(actions, /'setLockScreenLook'/, 'Home may send it');
});

test('after a Stop that failed part way, a look change neither turns the mode back on nor hides the error', async () => {
  let url = 'http://127.0.0.1:8766/views/bubbles/?wallpaper=1';
  let failTeardown = true;
  const { mode, calls } = fixture({
    getURL: () => url,
    teardown: async () => { calls.push('teardown'); if (failTeardown) { failTeardown = false; throw Error('Busy'); } },
  });
  await mode.start();
  await mode.stop();
  assert.match(mode.state().error, /Busy/);
  const before = calls.length;
  await mode.update(); // same look (the feed came back)
  url = 'http://127.0.0.1:8766/views/kinetic/?wallpaper=1';
  await mode.update(); // a new look
  assert.equal(calls.length, before, 'nothing reapplied');
  assert.match(mode.state().error, /Busy/, 'the Stop error still shows');
  await mode.stop(); // Stop again finishes it
  assert.equal(mode.state().active, false);
  assert.equal(mode.state().error, '');
});
