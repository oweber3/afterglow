'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VIEWS, viewFolder, viewUrl, nextView, defaultViewForDisplay, isSafeViewName } = require('../lib/views');

test('album_art maps to the album folder; others use their own name', () => {
  assert.equal(viewFolder('album_art'), 'album');
  assert.equal(viewFolder('kinetic'), 'kinetic');
  assert.equal(viewFolder('bubbles'), 'bubbles');
  assert.equal(viewFolder('constellation'), 'constellation');
  assert.equal(viewFolder('ribbon'), 'ribbon');
  assert.equal(viewFolder('neon'), 'neon');
});

// A view's page lives in web/views/<folder>/. Eclipse's page is built by its own task at the
// same time as this one (docs/agents/eclipse-view.md), so this checkout has no folder for it
// until the two branches merge. Take it out of here once they have.
const PAGE_BUILT_ELSEWHERE = new Set(['eclipse']);

test('every view except off has a folder under web/views/', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const v of VIEWS.filter((x) => x !== 'off')) {
    if (PAGE_BUILT_ELSEWHERE.has(v)) continue;
    const index = path.join(__dirname, '..', '..', 'web', 'views', viewFolder(v), 'index.html');
    assert.ok(fs.existsSync(index), `${v}: ${index}`);
  }
  assert.deepEqual([...PAGE_BUILT_ELSEWHERE].filter((v) => !VIEWS.includes(v)), [],
    'a page built elsewhere is still a view');
});

test('the cycle matches the backend (afterglow/protocol.py VIEWS)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'afterglow', 'protocol.py'), 'utf8');
  const m = src.match(/^VIEWS = \(([^)]*)\)/m);
  assert.ok(m, 'VIEWS tuple in protocol.py');
  const backend = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  assert.deepEqual(VIEWS, backend);
});

test('viewUrl builds the HTTP view URL and refuses off and unsafe names', () => {
  assert.equal(viewUrl('http://127.0.0.1:8805', 'album_art'), 'http://127.0.0.1:8805/views/album/');
  assert.equal(viewUrl('http://127.0.0.1:8805/', 'kinetic'), 'http://127.0.0.1:8805/views/kinetic/');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'off'), null);
  assert.equal(viewUrl('http://127.0.0.1:8805', '../../etc'), null);
  assert.equal(viewUrl('http://127.0.0.1:8805', undefined), null);
  // the monitor goes in the address, so the view's player bar knows which monitor it switches
  assert.equal(viewUrl('http://127.0.0.1:8805', 'neon', 'AUS2489-401af5'), 'http://127.0.0.1:8805/views/neon/?monitor=AUS2489-401af5');
  assert.equal(viewUrl('http://127.0.0.1:8805/', 'album_art', 'a b&c'), 'http://127.0.0.1:8805/views/album/?monitor=a%20b%26c');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'neon', ''), 'http://127.0.0.1:8805/views/neon/');
  // another parameter, as suite.js builds it for Eclipse's windows, goes after the monitor
  assert.equal(viewUrl('http://127.0.0.1:8805', 'kinetic', 'm1', 'suite=x'),
    'http://127.0.0.1:8805/views/kinetic/?monitor=m1&suite=x');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'kinetic', null, 'suite=x'),
    'http://127.0.0.1:8805/views/kinetic/?suite=x');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'kinetic', 'm1', null), 'http://127.0.0.1:8805/views/kinetic/?monitor=m1');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'off', 'X'), null);
  assert.equal(isSafeViewName('Kinetic'), false);
});

test('nextView walks the whole cycle, off included, and wraps', () => {
  let v = 'kinetic';
  const seen = [v];
  for (let i = 0; i < VIEWS.length; i++) {
    v = nextView(v);
    seen.push(v);
  }
  assert.deepEqual(seen, ['kinetic', 'bubbles', 'constellation', 'ribbon', 'neon', 'cascade', 'lens', 'aura', 'glass', 'liquid', 'map', 'eclipse', 'album_art', 'off', 'kinetic']);
});

test('nextView of an unknown view starts at the first view', () => {
  assert.equal(nextView('future_view'), 'kinetic');
  assert.equal(nextView(undefined), 'kinetic');
});

test('default views: primary kinetic, portrait bubbles, other album_art', () => {
  assert.equal(defaultViewForDisplay({ primary: true, physical: { width: 1080, height: 1920 } }), 'kinetic');
  assert.equal(defaultViewForDisplay({ primary: false, physical: { width: 1080, height: 1920 } }), 'bubbles');
  assert.equal(defaultViewForDisplay({ primary: false, physical: { width: 2560, height: 1440 } }), 'album_art');
});
