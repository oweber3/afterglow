'use strict';
// First-time setup, preferences step: what the page may change, and what it is shown.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ACTIONS, setupPrefChange, setupPrefsState } = require('../home');

test('setupPref is an allowed home action and main.js handles it', () => {
  assert.ok(ACTIONS.includes('setupPref'));
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /action === 'setupPref'\) return actions\.setupPref\(arg\)/);
  assert.match(main, /setupPrefs: setupOpen/);
});

test('setupPrefChange maps the four switches to the settings window\'s own changes', () => {
  assert.deepEqual(setupPrefChange({ key: 'openAtLogin', on: true }), { login: true });
  assert.deepEqual(setupPrefChange({ key: 'openAtLogin', on: false }), { login: false });
  assert.deepEqual(setupPrefChange({ key: 'startFullScreen', on: true }), { prefs: { start_full_screen: true } });
  assert.deepEqual(setupPrefChange({ key: 'keepRunning', on: true }), { prefs: { close_quits: false } });
  assert.deepEqual(setupPrefChange({ key: 'keepRunning', on: false }), { prefs: { close_quits: true } });
  assert.deepEqual(setupPrefChange({ key: 'autoUpdate', on: false }), { prefs: { auto_update: false } });
});

test('setupPrefChange rejects anything else', () => {
  for (const bad of [
    null, undefined, 'startFullScreen', 42, [],
    { key: 'startFullScreen' },
    { key: 'startFullScreen', on: 'true' },
    { key: 'startFullScreen', on: 1 },
    { key: 'setup_done', on: true },
    { key: 'close_quits', on: true },
    { key: '__proto__', on: true },
    { key: 'toString', on: true },
    { key: 'constructor', on: true },
    { key: 1, on: true },
  ]) {
    assert.equal(setupPrefChange(bad), null, JSON.stringify(bad));
  }
});

test('setupPrefsState reports the login item and the prefs', () => {
  assert.deepEqual(
    setupPrefsState({ supported: true, openAtLogin: true, note: 'x' }, { start_full_screen: false, close_quits: true, auto_update: false, setup_done: false }),
    { openAtLogin: { supported: true, on: true }, startFullScreen: false, closeQuits: true, autoUpdate: false },
  );
  assert.deepEqual(
    setupPrefsState({ supported: false, openAtLogin: false }, {}),
    { openAtLogin: { supported: false, on: false }, startFullScreen: false, closeQuits: false, autoUpdate: true },
  );
  assert.deepEqual(setupPrefsState(null, null).openAtLogin, { supported: false, on: false });
});
