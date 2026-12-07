'use strict';
// Eclipse's roles and `suite` URL parameter (lib/suite.js): docs/agents/eclipse-contract.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assignRoles, isTvDisplay, suiteParam, SUITE_VERSION, SUITE_VIEW } = require('../lib/suite');

// A screen showing Eclipse: bounds in desktop DIP coordinates, as Electron gives them.
function screen(id, x, y, width, height, extra = {}) {
  return { id, name: `Monitor ${id}`, bounds: { x, y, width, height }, primary: false, ...extra };
}

const roles = (screens) => Object.fromEntries(assignRoles(screens));

// A landscape 2560x1440 monitor and a portrait 1080x1920 one, side by side.
const DESK = screen('desk', 0, 0, 2560, 1440, { primary: true });
const TALL = screen('tall', 2560, -240, 1080, 1920);

test('the view it belongs to is eclipse', () => {
  assert.equal(SUITE_VIEW, 'eclipse');
  assert.equal(SUITE_VERSION, 1);
});

test('one screen is the lyrics screen', () => {
  assert.deepEqual(roles([DESK]), { desk: 'lyrics' });
  assert.deepEqual(roles([screen('tall', 0, 0, 1080, 1920)]), { tall: 'lyrics' });
});

test('no screens at all: no roles (and a broken entry is ignored)', () => {
  assert.deepEqual(roles([]), {});
  assert.deepEqual(roles(null), {});
  assert.deepEqual(roles([null, { id: 'x' }, { id: 'y', bounds: { x: 0 } }, DESK]), { desk: 'lyrics' });
});

test('two screens: the primary landscape one has the lyrics, the portrait one the cover', () => {
  assert.deepEqual(roles([DESK, TALL]), { desk: 'lyrics', tall: 'cover' });
  assert.deepEqual(roles([TALL, DESK]), { desk: 'lyrics', tall: 'cover' }, 'the order they come in does not matter');
});

test('two landscape screens: the other one has the cover', () => {
  const second = screen('second', 2560, 0, 1920, 1080);
  assert.deepEqual(roles([DESK, second]), { desk: 'lyrics', second: 'cover' });
});

test('three screens: lyrics, cover on the portrait one, space for the rest', () => {
  const third = screen('third', -1920, 0, 1920, 1080);
  assert.deepEqual(roles([DESK, TALL, third]), { third: 'space', desk: 'lyrics', tall: 'cover' });
});

test('three screens, no portrait: the smallest of the rest has the cover', () => {
  const big = screen('big', 2560, 0, 3840, 2160);
  const small = screen('small', -1920, 0, 1920, 1080);
  assert.deepEqual(roles([DESK, big, small]), { small: 'cover', desk: 'lyrics', big: 'space' });
});

test('the primary display that does not show Eclipse: the largest landscape one has the lyrics', () => {
  const big = screen('big', 2560, 0, 3840, 2160);
  const small = screen('small', -1920, 0, 1920, 1080);
  assert.deepEqual(roles([small, big]), { big: 'lyrics', small: 'cover' });
});

test('a portrait primary display: a landscape screen takes the lyrics, the portrait one the cover', () => {
  const tallPrimary = screen('tall', 0, 0, 1080, 1920, { primary: true });
  const landscape = screen('wide', 1080, 0, 2560, 1440);
  assert.deepEqual(roles([tallPrimary, landscape]), { wide: 'lyrics', tall: 'cover' });
});

test('all portrait: the largest has the lyrics (ties: the leftmost), then the first portrait the cover', () => {
  const left = screen('left', -1080, 0, 1080, 1920);
  const right = screen('right', 0, 0, 1080, 1920, { primary: true });
  const giant = screen('giant', 0, 0, 1440, 2560, { primary: true });
  assert.deepEqual(roles([left, right]), { left: 'lyrics', right: 'cover' });
  assert.deepEqual(roles([left, giant]), { giant: 'lyrics', left: 'cover' });
});

test('ties for the lyrics screen go to the leftmost screen', () => {
  const left = screen('left', 0, 0, 2560, 1440);
  const right = screen('right', 2560, 0, 2560, 1440);
  assert.deepEqual(roles([right, left]), { left: 'lyrics', right: 'cover' });
});

test('ties for the cover screen go to the leftmost of the rest', () => {
  const a = screen('a', -2560, 0, 2560, 1440);
  const b = screen('b', 0, 0, 2560, 1440, { primary: true });
  const c = screen('c', 2560, 0, 2560, 1440);
  assert.deepEqual(roles([a, b, c]), { a: 'cover', b: 'lyrics', c: 'space' });
  // a portrait screen of the rest beats a smaller landscape one
  assert.deepEqual(roles([a, b, screen('p', 2560, 0, 1080, 1920)]), { a: 'space', b: 'lyrics', p: 'cover' });
});

test('the lyrics screen and the cover screen are each one screen, and the cover is never a space', () => {
  for (const list of [[DESK, TALL], [DESK, screen('x', 2560, 0, 1920, 1080)], [DESK, TALL, screen('y', -1920, 0, 1920, 1080)]]) {
    const r = assignRoles(list);
    assert.equal(r.size, list.length);
    assert.equal([...r.values()].filter((v) => v === 'lyrics').length, 1);
    assert.equal([...r.values()].filter((v) => v === 'cover').length, 1);
  }
});

test('a TV by name', () => {
  for (const name of ['Living room TV', 'television in the den', 'Sony BRAVIA XR', 'Vizio V505', 'Hisense 55U8G', 'TCL 55R635', 'OLED55C1', 'Samsung OLED65']) {
    assert.equal(isTvDisplay({ name }), true, name);
  }
  for (const name of ['XV275U F5', 'LG ULTRAGEAR', 'VG249Q3A', 'Dell U2720Q', 'Display 2']) {
    assert.equal(isTvDisplay({ name }), false, name);
  }
  assert.equal(isTvDisplay({}), false);
  assert.equal(isTvDisplay({ name: 7 }), false);
  assert.equal(isTvDisplay(null), false);
  assert.equal(isTvDisplay(undefined), false);
});

test('a TV by size: 40 inches or more', () => {
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: 40 }), true);
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: 55 }), true);
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: 39.9 }), false);
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: 24 }), false);
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: '55' }), false, 'a string is not a size');
  assert.equal(isTvDisplay({ name: 'VG249Q3A', diagonalInches: Number.NaN }), false);
  // the name rule wins whatever the size says
  assert.equal(isTvDisplay({ name: 'Sony BRAVIA', diagonalInches: 24 }), true);
});

test('the suite parameter: every screen, its role, its bounds and whether it is a TV', () => {
  const param = suiteParam([TALL, DESK], 'tall');
  assert.ok(param.startsWith('suite='), param);
  assert.equal(param.includes('&'), false, 'the caller adds the separator');
  const suite = JSON.parse(decodeURIComponent(param.slice('suite='.length)));
  assert.deepEqual(suite, {
    v: 1,
    me: 'tall',
    screens: [
      { id: 'desk', role: 'lyrics', x: 0, y: 0, w: 2560, h: 1440, tv: false },
      { id: 'tall', role: 'cover', x: 2560, y: -240, w: 1080, h: 1920, tv: false },
    ],
  });
});

test('the suite parameter marks the TV screens', () => {
  const tv = screen('tv', 2560, 0, 3840, 2160, { name: 'Sony BRAVIA' });
  const suite = JSON.parse(decodeURIComponent(suiteParam([DESK, tv], 'desk').slice('suite='.length)));
  assert.deepEqual(suite.screens.map((s) => [s.id, s.role, s.tv]), [['desk', 'lyrics', false], ['tv', 'cover', true]]);
});

test('the same screens always give the same parameter, whatever order they come in', () => {
  const third = screen('third', -1920, 0, 1920, 1080);
  assert.equal(suiteParam([DESK, TALL, third], 'desk'), suiteParam([third, DESK, TALL], 'desk'));
  assert.equal(suiteParam([DESK], 'desk'), suiteParam([{ ...DESK }], 'desk'));
});

test('the parameter changes when the screens, their bounds, their roles or a TV change', () => {
  const base = suiteParam([DESK, TALL], 'desk');
  const moved = { ...TALL, bounds: { ...TALL.bounds, y: 0 } };
  assert.notEqual(suiteParam([moved, DESK], 'desk'), base, 'a screen moved');
  assert.notEqual(suiteParam([TALL, DESK, screen('third', -1920, 0, 1920, 1080)], 'desk'), base, 'a screen was added');
  assert.notEqual(suiteParam([{ ...TALL, name: 'Sony BRAVIA' }, DESK], 'desk'), base, 'a screen became a TV');
  const other = screen('other', 2560, 0, 3840, 2160);
  const before = suiteParam([DESK, other], 'desk');
  assert.notEqual(suiteParam([{ ...DESK, primary: false }, { ...other, primary: true }], 'desk'), before, 'the roles changed');
});

test('the parameter needs a screen for the window it is given to: an empty suite still parses', () => {
  const suite = JSON.parse(decodeURIComponent(suiteParam([], 'gone').slice('suite='.length)));
  assert.deepEqual(suite, { v: 1, me: 'gone', screens: [] });
});
