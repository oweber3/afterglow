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
