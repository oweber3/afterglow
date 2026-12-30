'use strict';
// Home opens without a script error, on Windows and on a Mac with lock screen mode off and on.
// Other Home tests check its parts one by one; this one loads the page itself, in a hidden
// Electron window. A call to a function lost in a merge left Home blank on 2026-12-09.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const electron = require('electron'); // the Electron executable's path, in plain Node

function openHome(platform, lockActive) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(electron, [path.join(__dirname, 'home-smoke', 'main.js'), platform, lockActive ? '1' : '0'], {
    env, encoding: 'utf8', timeout: 60000,
  });
  const line = (run.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no report from the page (exit ${run.status}, ${run.error?.message ?? 'no spawn error'}): ${run.stderr}`);
  return JSON.parse(line);
}

for (const [name, platform, lockActive] of [
  ['Windows', 'win32', false],
  ['a Mac', 'darwin', false],
  ['a Mac with lock screen mode on', 'darwin', true],
]) {
  test(`Home opens without errors on ${name}`, { timeout: 90000 }, async (t) => {
    const { errors, actions, title, controls } = openHome(platform, lockActive);
    assert.deepEqual(errors, []);
    assert.ok(title.trim(), 'the look picker drew a look');
    // Opening Home never changes the lock screen's look by itself.
    assert.deepEqual(actions.filter(([action]) => action === 'setLockScreenLook'), []);
    if (platform !== 'win32') return;
    await t.test('a lone disabled screen has a working switch', () => {
      assert.equal(controls.canEnable, true);
      assert.deepEqual(actions[0], ['setView', { number: 1, view: 'kinetic' }]);
      assert.equal(controls.enabledFocus, true, 'focus moves to Show lyrics when the switch disappears');
    });
    await t.test('Favorites counts just its looks and restores the selected tile in view', () => {
      assert.equal(controls.filteredCount, '2 of 2');
      assert.equal(controls.selectionVisible, true);
    });
    await t.test('Home jumps to the first look and an empty screen list hides the gallery', () => {
      assert.equal(controls.homeFocus, 'Album');
      assert.equal(controls.empty, true);
    });
    await t.test('full screen can still be stopped after the last screen disconnects', () => {
      assert.equal(controls.canStop, true);
    });
    await t.test('setup has one tab stop and Down picks the look directly below', () => {
      assert.equal(controls.setupStops, 1);
      assert.equal(controls.setupFocus, 'neon');
      assert.equal(controls.setupSelection, 'neon');
      assert.deepEqual(actions.at(-1), ['setView', { number: 1, view: 'neon' }]);
    });
    await t.test('a small window keeps both lyrics buttons and a full row of looks above the dock', () => {
      assert.equal(controls.actionsClear, true, 'secondary buttons clear the dock');
      assert.equal(controls.galleryRow, true, 'at least one row fits');
      assert.equal(controls.selectionAfterResize, true, 'the current look remains visible as the gallery shrinks');
      assert.equal(controls.stillBrowsing, true, 'resizing respects a user who scrolled away');
    });
    await t.test('the final setup action stays inside a narrow window', () => {
      assert.equal(controls.setupFits, true);
    });
    await t.test("What's New keeps the focused button visible while the history scrolls", () => {
      assert.equal(controls.notesFit, true);
    });
    await t.test('an unsupported look and a disconnected setup both explain the missing preview', () => {
      assert.equal(controls.unknownFallback, true);
      assert.equal(controls.setupWaiting, true);
    });
    await t.test('setup updates motion, suspends when hidden and restores its chosen preview', () => {
      assert.equal(controls.motionApplied, true);
      assert.equal(controls.suspended, true);
      assert.equal(controls.resumed, true);
    });
    await t.test('timing buttons stay put through a nudge and close on a song change', () => {
      assert.equal(controls.stableTiming, true);
      assert.equal(controls.timingClosed, true);
    });
    await t.test('skip keeps focus but ignores input until fresh playback arrives', () => {
      assert.equal(controls.skipPending, true);
      assert.equal(controls.skipReady, true);
      assert.deepEqual(actions.filter(([action]) => action === 'control'), [['control', { command: 'next' }]]);
    });
    await t.test('disconnection clears playback and timing controls', () => {
      assert.equal(controls.controlsCleared, true);
      assert.equal(controls.staleTiming, false);
    });
  });
}
