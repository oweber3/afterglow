'use strict';
// The desktop app's macOS-only choices, checked with fakes (they run on any
// computer): simple full screen, the glow window above the menu bar, the
// menu bar icon. See README.md "Mac".
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// lib/windows.js requires electron at load; give it a stub.
const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'electron') return { BrowserWindow: class {}, screen: { getPrimaryDisplay: () => ({ id: 1 }) } };
  return realLoad.call(this, request, ...rest);
};
const { WindowManager } = require('../lib/windows');
const { windowOptions } = require('../overlay/manager');
const { ringTemplatePixels, createMenuBarIcon } = require('../lib/trayicon');
Module._load = realLoad;

function fakeWin() {
  const calls = [];
  let simple = false;
  let full = false;
  return {
    calls,
    isSimpleFullScreen: () => simple,
    setSimpleFullScreen: (v) => { simple = v; calls.push(['simple', v]); },
    isFullScreen: () => full,
    setFullScreen: (v) => { full = v; calls.push(['full', v]); },
    setBounds: (b) => calls.push(['bounds', b]),
  };
}

const B = { x: 0, y: 0, width: 1512, height: 982 };

test('Mac lyric windows use simple full screen, never native full screen (no Spaces)', () => {
  const wm = new WindowManager({ baseUrl: 'http://127.0.0.1:8805', platform: 'darwin', log: () => {} });
  const win = fakeWin();
  wm.place(win, B);
  assert.deepEqual(win.calls, [['bounds', B], ['simple', true]]);
  wm.place(win, { ...B, x: 1512 }); // moved to another display: leave, move, enter again
  assert.deepEqual(win.calls.slice(2).map((c) => c[0]), ['simple', 'bounds', 'simple']);
  assert.ok(!win.calls.some((c) => c[0] === 'full'));
});

test('Windows lyric windows keep native full screen', () => {
  const wm = new WindowManager({ baseUrl: 'http://127.0.0.1:8805', platform: 'win32', log: () => {} });
  const win = fakeWin();
  wm.place(win, B);
  assert.deepEqual(win.calls, [['bounds', B], ['full', true]]);
});

test('the Mac glow window may cover the menu bar; Windows options unchanged', () => {
  assert.equal(windowOptions(B, 'darwin').enableLargerThanScreen, true);
  assert.equal('enableLargerThanScreen' in windowOptions(B, 'win32'), false);
  assert.equal(windowOptions(B, 'darwin').transparent, true);
});

test('menu bar icon: a black ring (alpha only) marked as a template image', () => {
  const px = ringTemplatePixels(36);
  let opaque = 0;
  for (let i = 0; i < px.length; i += 4) {
    assert.equal(px[i] + px[i + 1] + px[i + 2], 0, 'colour channels stay black');
    if (px[i + 3] > 200) opaque++;
  }
  assert.ok(opaque > 50, 'the ring is drawn');
  assert.equal(px[(18 * 36 + 18) * 4 + 3], 0, 'the middle is empty');
  let template = null;
  const img = createMenuBarIcon({
    createFromBitmap: (buf, opts) => ({ buf, opts, setTemplateImage: (v) => { template = v; } }),
  });
  assert.equal(template, true);
  assert.equal(img.opts.scaleFactor, 2);
});
