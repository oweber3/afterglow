'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { physicalRect, matchMonitors } = require('../lib/match');
const { MONITORS, displays } = require('./fixtures');

test('physicalRect multiplies DIP bounds by the scale factor', () => {
  const d = { bounds: { x: 1707, y: 0, width: 1707, height: 960 }, scaleFactor: 1.5 };
  assert.deepEqual(physicalRect(d), { x: 2561, y: 0, width: 2561, height: 1440 });
});

test('physicalRect prefers the screen conversion when given', () => {
  const d = { bounds: { x: 1707, y: 0, width: 1707, height: 960 }, scaleFactor: 1.5 };
  const toScreen = () => ({ x: 2560, y: 0, width: 2560, height: 1440 });
  assert.deepEqual(physicalRect(d, toScreen), { x: 2560, y: 0, width: 2560, height: 1440 });
});

test('physicalRect falls back when the conversion throws', () => {
  const d = { bounds: { x: 0, y: 0, width: 1280, height: 720 }, scaleFactor: 2 };
  assert.deepEqual(physicalRect(d, () => { throw new Error('nope'); }), { x: 0, y: 0, width: 2560, height: 1440 });
});

test('every mock monitor matches the display at the same place', () => {
  const ds = displays();
  const m = matchMonitors(MONITORS, ds);
  assert.equal(m.get('ACR1202-2e552a').id, 1);
  assert.equal(m.get('GSM5CE4-863495').id, 2);
  assert.equal(m.get('AUS2489-401af5').id, 3);
});

test('matching tolerates a pixel or two of rounding (scaled display)', () => {
  const ds = displays();
  ds[0].physical = physicalRect({ bounds: { x: 0, y: 0, width: 1707, height: 960 }, scaleFactor: 1.5 });
  const m = matchMonitors(MONITORS, ds);
  assert.equal(m.get('ACR1202-2e552a').id, 1);
});

test('two same-size monitors are not swapped and no display is used twice', () => {
  const ds = displays().reverse();
  const m = matchMonitors(MONITORS, ds);
  assert.equal(m.get('ACR1202-2e552a').id, 1);
  assert.equal(m.get('GSM5CE4-863495').id, 2);
  assert.equal(new Set([...m.values()]).size, m.size);
});

test('second pass: same size at a moved position matches the nearest free display', () => {
  const ds = displays();
  ds[2].physical = { x: 2560, y: 0, width: 1080, height: 1920 }; // moved up 92 px
  const m = matchMonitors(MONITORS, ds);
  assert.equal(m.get('AUS2489-401af5').id, 3);
});

test('a monitor with no display of its size stays unmatched', () => {
  const ds = displays().slice(0, 2);
  const m = matchMonitors(MONITORS, ds);
  assert.equal(m.has('AUS2489-401af5'), false);
  assert.equal(m.size, 2);
});

test('an extra display with no monitor entry is left alone', () => {
  const ds = displays();
  ds.push({ id: 9, physical: { x: 5000, y: 0, width: 1920, height: 1080 } });
  const m = matchMonitors(MONITORS, ds);
  assert.equal([...m.values()].some((d) => d.id === 9), false);
});
