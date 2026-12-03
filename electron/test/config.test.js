'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { editConfigFile, setAllEnabled, setMonitorView, resolvePort, parsePort } = require('../lib/config');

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
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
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
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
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
