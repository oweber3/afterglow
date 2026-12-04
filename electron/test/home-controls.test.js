'use strict';
// Home window playback controls: bridge validation, main/preload wiring, and page markup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { controlMessage, CONTROL_COMMANDS } = require('../lib/settingsbridge');
const { ACTIONS } = require('../home');

const ROOT = path.join(__dirname, '..');

test('controlMessage validates commands and formats v1 control messages', () => {
  assert.deepEqual(CONTROL_COMMANDS, ['play_pause', 'previous', 'next', 'seek']);
  assert.deepEqual(controlMessage({ command: 'play_pause' }), { v: 1, type: 'control', action: 'play_pause' });
  assert.deepEqual(controlMessage({ command: 'previous' }), { v: 1, type: 'control', action: 'previous' });
  assert.deepEqual(controlMessage({ command: 'next' }), { v: 1, type: 'control', action: 'next' });
  assert.deepEqual(controlMessage({ command: 'seek', ms: 42123.6 }), { v: 1, type: 'control', action: 'seek', position_ms: 42124 });
  assert.deepEqual(controlMessage({ command: 'seek', ms: -500 }), { v: 1, type: 'control', action: 'seek', position_ms: 0 });

  assert.equal(controlMessage({ command: 'seek' }), null);
  assert.equal(controlMessage({ command: 'seek', ms: Number.NaN }), null);
  assert.equal(controlMessage({ command: 'seek', ms: Infinity }), null);
  assert.equal(controlMessage({ command: 'seek', ms: '5000' }), null);
  assert.equal(controlMessage({ command: 'unknown' }), null);
  assert.equal(controlMessage(null), null);
  assert.equal(controlMessage('play_pause'), null);
  assert.equal(controlMessage(['seek', 1000]), null);
});

test('HomeWindow allows control action and main.js forwards it to the feed', () => {
  assert.ok(ACTIONS.includes('control'));
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /if \(action === 'control'\) return actions\.control\(arg\);/);
  assert.match(main, /controlMessage\(arg\)/);
  assert.match(main, /feed\.send\(msg\)/);
});

test('home page removes the hero state line and exposes playback control elements', () => {
  const html = fs.readFileSync(path.join(ROOT, 'home', 'renderer', 'index.html'), 'utf8');
  assert.ok(!html.includes('id="state"'), 'Playing in Apple Music line removed from hero');
  assert.ok(!html.includes('id="state-dot"'), 'green dot removed from hero');
  assert.ok(!html.includes('id="state-title"'));
  for (const id of ['ctrl-prev', 'ctrl-play', 'ctrl-next', 'controls', 'progress-hit', 'progress-bar', 'bar-fill', 'progress-thumb']) {
    assert.ok(html.includes(`id="${id}"`), `home HTML has #${id}`);
  }
});
