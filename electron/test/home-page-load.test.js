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
  test(`Home opens without errors on ${name}`, { timeout: 90000 }, () => {
    const { errors, actions, title } = openHome(platform, lockActive);
    assert.deepEqual(errors, []);
    assert.ok(title.trim(), 'the look picker drew a look');
    // Opening Home never changes the lock screen's look by itself.
    assert.deepEqual(actions.filter(([action]) => action === 'setLockScreenLook'), []);
  });
}
