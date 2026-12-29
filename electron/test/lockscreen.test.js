'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { defaultPrefs, readPrefs, sanitizePrefsPatch } = require('../lib/appprefs');
const { watchLockScreen, primaryLookURL } = require('../lib/lockscreen');

test('lock screen lyrics are opt-in and accept only boolean preferences', () => {
  assert.equal(defaultPrefs().lock_screen_lyrics, false);
  assert.equal(readPrefs({ desktop_app: { lock_screen_lyrics: true } }).lock_screen_lyrics, true);
  assert.equal(readPrefs({ desktop_app: { lock_screen_lyrics: 'true' } }).lock_screen_lyrics, false);
  assert.equal(sanitizePrefsPatch({ lock_screen_lyrics: 'true' }), null);
  assert.deepEqual(sanitizePrefsPatch({ lock_screen_lyrics: false }), { lock_screen_lyrics: false });
});

const origin = 'http://127.0.0.1:8974';
const url = `${origin}/views/bubbles/?monitor=built-in`;
const displays = [
  { view: 'glass', monitorId: 'other', primary: false },
  { view: 'bubbles', monitorId: 'built-in', primary: true },
];

test('the helper uses the current primary lyric window URL or stays off without a primary look', () => {
  assert.equal(primaryLookURL(origin, displays), url);
  assert.equal(primaryLookURL(origin, displays.slice(0, 1)), null);
  assert.equal(primaryLookURL(origin, [{ ...displays[1], view: 'off' }]), null);
});

test('Eclipse uses its single-window lyrics layout even when the desktop is a suite', () => {
  const eclipse = displays.map((display) => ({ ...display, view: 'eclipse', bounds: { x: 0, y: 0, width: 800, height: 600 } }));
  assert.equal(primaryLookURL(origin, eclipse), `${origin}/views/eclipse/?monitor=built-in`);
});

function fixture({ platform = 'darwin', enabled = false } = {}) {
  const powerMonitor = new EventEmitter();
  const children = [];
  const watcher = watchLockScreen({
    powerMonitor, platform, enabled, executable: '/helper', getURL: () => url,
    spawn(file, args) {
      const child = new EventEmitter();
      child.kill = () => { child.killed = true; };
      children.push({ file, args, child });
      return child;
    },
  });
  return { powerMonitor, children, watcher };
}

test('macOS only starts the helper on lock when enabled and kills it on unlock', () => {
  const { powerMonitor, children, watcher } = fixture();
  powerMonitor.emit('lock-screen');
  assert.equal(children.length, 0);
  powerMonitor.emit('unlock-screen');
  watcher.setEnabled(true);
  assert.equal(children.length, 0);
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('lock-screen');
  assert.equal(children.length, 1);
  assert.equal(children[0].file, '/helper');
  assert.deepEqual(children[0].args, [url, '--watch-parent']);
  powerMonitor.emit('unlock-screen');
  assert.equal(children[0].child.killed, true);
  watcher.stop();
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0);
});

test('system suspend kills the helper and resume restarts it only while locked', () => {
  const { powerMonitor, children, watcher } = fixture({ enabled: true });
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('suspend');
  assert.equal(children[0].child.killed, true);
  powerMonitor.emit('resume');
  assert.equal(children.length, 2);
  children[0].child.emit('exit');
  powerMonitor.emit('resume');
  assert.equal(children.length, 2);
  watcher.setEnabled(false);
  assert.equal(children[1].child.killed, true);
  watcher.stop();
});

test('non-Mac platforms never spawn a helper', () => {
  const { powerMonitor, children, watcher } = fixture({ platform: 'win32', enabled: true });
  powerMonitor.emit('lock-screen');
  assert.equal(children.length, 0);
  watcher.stop();
});
