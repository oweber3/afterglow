'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { editConfigFile, setAllEnabled, setMonitorView, resolvePort, parsePort, userConfigPath, configPathFor, ensureConfigDir } = require('../lib/config');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-electron-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SAMPLE = {
  host: '127.0.0.1',
  port: 8765,
  lyrics_offset_ms: -250,
  all_monitors_enabled: true,
  some_future_key: { nested: [1, 2, 3] },
  monitors: {
    'ACR1202-2e552a': { name: 'XV275U F5', view: 'kinetic', enabled: true, future_field: 'keep me' },
    'GSM5CE4-863495': { name: 'LG ULTRAGEAR', view: 'album_art', enabled: false },
  },
};

test('setMonitorView changes only the view of an existing entry', () => {
  const data = structuredClone(SAMPLE);
  setMonitorView(data, 'ACR1202-2e552a', 'bubbles', 'ignored');
  assert.deepEqual(data.monitors['ACR1202-2e552a'], { name: 'XV275U F5', view: 'bubbles', enabled: true, future_field: 'keep me' });
  assert.deepEqual(data.monitors['GSM5CE4-863495'], SAMPLE.monitors['GSM5CE4-863495']);
});

test('setMonitorView adds a missing entry, and a missing monitors object', () => {
  const data = {};
  setMonitorView(data, 'NEW0001-abcdef', 'off', 'New screen');
  assert.deepEqual(data, { monitors: { 'NEW0001-abcdef': { name: 'New screen', view: 'off', enabled: true } } });
});

test('setAllEnabled sets a boolean', () => {
  assert.equal(setAllEnabled({}, 0).all_monitors_enabled, false);
  assert.equal(setAllEnabled({}, 'yes').all_monitors_enabled, true);
});

test('editConfigFile preserves unknown keys and leaves no temp file', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(SAMPLE, null, 2));
  await editConfigFile(file, (d) => setAllEnabled(d, false));
  await editConfigFile(file, (d) => setMonitorView(d, 'GSM5CE4-863495', 'constellation'));
  const out = JSON.parse(fs.readFileSync(file, 'utf8'));
  const expected = structuredClone(SAMPLE);
  expected.all_monitors_enabled = false;
  expected.monitors['GSM5CE4-863495'].view = 'constellation';
  assert.deepEqual(out, expected);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'config.json.write-lock']);
});

test('editConfigFile creates the file when missing', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  await editConfigFile(file, (d) => setAllEnabled(d, false));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { all_monitors_enabled: false });
});

test('editConfigFile refuses to overwrite an invalid file', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{ "port": 8765, oops');
  await assert.rejects(editConfigFile(file, (d) => setAllEnabled(d, false)), /not changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "port": 8765, oops');
  fs.writeFileSync(file, '[1, 2]');
  await assert.rejects(editConfigFile(file, (d) => setAllEnabled(d, false)), /not changed/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'config.json.write-lock']);
});

test('editConfigFile reads a file saved with a BOM', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '﻿{"port": 8765}');
  await editConfigFile(file, (d) => setAllEnabled(d, true));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: 8765, all_monitors_enabled: true });
});

test('concurrent edits all land (writes are whole-file replaces)', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(SAMPLE));
  // Sequential awaits, as the Controller serializes its writes.
  for (const v of ['bubbles', 'constellation', 'album_art', 'off']) {
    await editConfigFile(file, (d) => setMonitorView(d, 'ACR1202-2e552a', v));
  }
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).monitors['ACR1202-2e552a'].view, 'off');
});

test('Electron and Python preserve concurrent edits to different settings', async (t) => {
  const root = path.resolve(__dirname, '../..');
  const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(python)) return t.skip('no .venv');

  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  const ready = path.join(dir, 'ready');
  const go = path.join(dir, 'go');
  fs.writeFileSync(file, JSON.stringify({ ...SAMPLE, motion_backgrounds: true }));
  const code = [
    'import sys, time',
    'from pathlib import Path',
    'from afterglow.config import Config',
    'config, ready, go = map(Path, sys.argv[1:])',
    'settings = Config(config)',
    'ready.touch()',
    'while not go.exists(): time.sleep(0.01)',
    'settings.set_lyrics_offset(500)',
  ].join('\n');
  const done = promisify(execFile)(python, ['-B', '-c', code, file, ready, go], { cwd: root, timeout: 8000 });
  done.catch(() => {}); // joined below even if the editor fails
  try {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready)) {
      assert.ok(Date.now() < deadline, 'Python writer did not start');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await editConfigFile(file, (data) => {
      setAllEnabled(data, false);
      fs.writeFileSync(go, '');
      // Give the now-ready Python process a chance to write while Electron owns its snapshot.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
    });
  } finally {
    fs.closeSync(fs.openSync(go, 'a'));
    await done;
  }
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.lyrics_offset_ms, 500);
  assert.equal(saved.all_monitors_enabled, false);
  assert.deepEqual(saved.some_future_key, SAMPLE.some_future_key);
});

test('resolvePort: --port, then AFTERGLOW_PORT, then config.json (real only), then 8765', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ port: 9001 }));
  assert.equal(resolvePort({ argPort: '8806', envPort: '8805', mock: true, configPath: file }), 8806);
  assert.equal(resolvePort({ envPort: '8805', mock: false, configPath: file }), 8805);
  assert.equal(resolvePort({ mock: false, configPath: file }), 9001);
  assert.equal(resolvePort({ mock: true, configPath: file }), 8765);
  assert.equal(resolvePort({ mock: false, configPath: path.join(dir, 'missing.json') }), 8765);
  assert.equal(resolvePort({ envPort: 'abc', mock: true }), 8765);
});

test('parsePort accepts 1..65535 integers only', () => {
  assert.equal(parsePort('8805'), 8805);
  assert.equal(parsePort(0), null);
  assert.equal(parsePort('70000'), null);
  assert.equal(parsePort('88.5'), null);
  assert.equal(parsePort(''), null);
});

test('userConfigPath: %APPDATA%\\Afterglow\\config.json (home folder fallback)', () => {
  assert.equal(userConfigPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32'), path.join('C:\\Users\\x\\AppData\\Roaming', 'Afterglow', 'config.json'));
  assert.equal(userConfigPath({}, 'win32'), path.join(os.homedir(), 'AppData', 'Roaming', 'Afterglow', 'config.json'));
});

test('userConfigPath on a Mac: ~/Library/Application Support/Afterglow/config.json', () => {
  assert.equal(userConfigPath({ HOME: '/Users/x', APPDATA: 'C:\\ignored' }, 'darwin'), path.join('/Users/x', 'Library', 'Application Support', 'Afterglow', 'config.json'));
  assert.equal(userConfigPath({}, 'darwin'), path.join(os.homedir(), 'Library', 'Application Support', 'Afterglow', 'config.json'));
  const root = '/Applications/Afterglow.app/Contents/Resources/app.asar';
  const user = configPathFor({ root, packaged: true, env: { HOME: '/Users/x' }, platform: 'darwin' });
  assert.equal(user, path.join('/Users/x', 'Library', 'Application Support', 'Afterglow', 'config.json'));
  assert.equal(configPathFor({ root: '/repo', packaged: false, env: { HOME: '/Users/x' }, platform: 'darwin' }), path.join('/repo', 'config.json'));
});

test('configPathFor: repo root in development, per-user when packaged, AFTERGLOW_CONFIG wins', () => {
  const env = { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' };
  const root = 'C:\\repo';
  assert.equal(configPathFor({ root, packaged: false, env }), path.join(root, 'config.json'));
  assert.equal(configPathFor({ root, env }), path.join(root, 'config.json')); // packaged defaults to false
  const user = configPathFor({ root, packaged: true, env, platform: 'win32' });
  assert.equal(user, path.join('C:\\Users\\x\\AppData\\Roaming', 'Afterglow', 'config.json'));
  assert.ok(!user.startsWith(root), 'never in the install folder');
  const other = path.resolve('C:\\elsewhere\\my.json');
  assert.equal(configPathFor({ root, packaged: true, env: { ...env, AFTERGLOW_CONFIG: other } }), other);
  assert.equal(configPathFor({ root, packaged: false, env: { AFTERGLOW_CONFIG: other } }), other);
});

test('ensureConfigDir: a first-run per-user config can then be written', async (t) => {
  const dir = tempDir(t);
  // HOME as well as APPDATA: on a Mac the per-user file is under HOME.
  const file = configPathFor({ root: 'C:\\unused', packaged: true, env: { APPDATA: dir, HOME: dir } });
  assert.ok(file.startsWith(dir), file);
  assert.equal(fs.existsSync(path.dirname(file)), false);
  await assert.rejects(editConfigFile(file, () => {})); // editConfigFile never creates folders
  assert.equal(ensureConfigDir(file), true);
  assert.equal(ensureConfigDir(file), true); // already there: fine
  await editConfigFile(file, (d) => { d.desktop_app = { intro_seen: true }; });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { desktop_app: { intro_seen: true } });
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['config.json', 'config.json.write-lock']); // no temp file left
  assert.equal(resolvePort({ mock: false, configPath: file }), 8765);
});

test('Afterglow Dev keeps its own settings folder and port (lib/channel.js)', () => {
  const { channelOf } = require('../lib/channel');
  const stable = channelOf({ name: 'afterglow-electron' });
  const dev = channelOf({ afterglowChannel: 'dev' });
  assert.equal(stable.appDir, 'Afterglow');
  assert.equal(stable.defaultPort, 8765);
  assert.equal(dev.appDir, 'Afterglow Dev');
  assert.notEqual(dev.defaultPort, stable.defaultPort);
  assert.equal(channelOf(null).id, 'stable');
  const env = { APPDATA: path.join('C:', 'Roaming') };
  const p = (appDir) => configPathFor({ root: 'repo', packaged: true, env, platform: 'win32', appDir });
  assert.equal(p(undefined), path.join(env.APPDATA, 'Afterglow', 'config.json'));
  assert.equal(p(dev.appDir), path.join(env.APPDATA, 'Afterglow Dev', 'config.json'));
  assert.equal(resolvePort({ mock: false, configPath: null, defaultPort: dev.defaultPort }), 8766);
  assert.equal(resolvePort({ mock: false, configPath: null }), 8765);
});

test('Afterglow Dev claims its own port in its config.json, once, and keeps a chosen one', (t) => {
  const { claimPort } = require('../lib/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-claim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  // first run: no file yet, so the backend will keep the port we write
  assert.equal(claimPort(file, 8766), 'created');
  assert.deepEqual(read(), { port: 8766 });
  assert.equal(resolvePort({ mock: false, configPath: file, defaultPort: 8766 }), 8766);
  // the backend's own default (8765) written by an earlier run: changed, other keys kept
  fs.writeFileSync(file, JSON.stringify({ host: '127.0.0.1', port: 8765, lyrics_offset_ms: -200, monitors: { a: { view: 'neon' } } }));
  assert.equal(claimPort(file, 8766), 'changed');
  assert.deepEqual(read(), { host: '127.0.0.1', port: 8766, lyrics_offset_ms: -200, monitors: { a: { view: 'neon' } } });
  // already right, or a port the user chose: left alone
  assert.equal(claimPort(file, 8766), 'kept');
  fs.writeFileSync(file, JSON.stringify({ port: 9100 }));
  assert.equal(claimPort(file, 8766), 'kept');
  assert.deepEqual(read(), { port: 9100 });
  // the normal app never rewrites anything; a damaged file is left for the backend to handle
  assert.equal(claimPort(file, 8765), 'kept');
  fs.writeFileSync(file, '{ not json');
  assert.equal(claimPort(file, 8766), 'skipped');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'config.json.write-lock'], 'no temp files left');
});
