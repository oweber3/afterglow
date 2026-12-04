'use strict';
// Files that need Electron can't be unit-tested here; at least make sure they parse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const files = ['main.js', 'displays.js', 'viewpreload.js', 'floating/index.js', 'floating/preload.js', 'settings/index.js', 'settings/preload.js',
  'home/index.js', 'home/preload.js', 'flyout/index.js', 'flyout/preload.js', 'audio/index.js', 'audio/preload.js', 'audio/helper.js',
  'audio/renderer/worklet.js',
  ...fs.readdirSync(path.join(ROOT, 'lib')).map((f) => path.join('lib', f))]
  .filter((f) => f.endsWith('.js'));

for (const file of files) {
  test(`${file} parses`, () => {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}
