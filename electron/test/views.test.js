'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VIEWS, viewFolder, viewUrl, nextView, defaultViewForDisplay, isSafeViewName } = require('../lib/views');

test('album_art maps to the album folder; others use their own name', () => {
  assert.equal(viewFolder('album_art'), 'album');
  assert.equal(viewFolder('kinetic'), 'kinetic');
  assert.equal(viewFolder('bubbles'), 'bubbles');
  assert.equal(viewFolder('constellation'), 'constellation');
});

test('viewUrl builds the HTTP view URL and refuses off and unsafe names', () => {
  assert.equal(viewUrl('http://127.0.0.1:8805', 'album_art'), 'http://127.0.0.1:8805/views/album/');
  assert.equal(viewUrl('http://127.0.0.1:8805/', 'kinetic'), 'http://127.0.0.1:8805/views/kinetic/');
  assert.equal(viewUrl('http://127.0.0.1:8805', 'off'), null);
  assert.equal(viewUrl('http://127.0.0.1:8805', '../../etc'), null);
  assert.equal(viewUrl('http://127.0.0.1:8805', undefined), null);
  assert.equal(isSafeViewName('Kinetic'), false);
});

test('nextView walks the whole cycle, off included, and wraps', () => {
  let v = 'kinetic';
  const seen = [v];
  for (let i = 0; i < VIEWS.length; i++) {
    v = nextView(v);
    seen.push(v);
  }
  assert.deepEqual(seen, ['kinetic', 'bubbles', 'constellation', 'album_art', 'off', 'kinetic']);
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
