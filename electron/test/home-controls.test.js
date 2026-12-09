'use strict';
// Home window playback controls: bridge validation, main/preload wiring, and page markup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { controlMessage, CONTROL_COMMANDS } = require('../lib/settingsbridge');
const { ACTIONS } = require('../home');

const ROOT = path.join(__dirname, '..');

test('Home shows lock screen mode and its status only on a supported Mac', () => {
  const source = fs.readFileSync(path.join(ROOT, 'home/renderer/home.mjs'), 'utf8');
  const start = source.indexOf('  const lock =');
  const end = source.indexOf('  renderKeys(', start);
  const render = new vm.Script(source.slice(start, end));
  const state = { active: false, busy: false, error: 'Try again.' };
  for (const [platform, lockScreenMode, setup, visible] of [
    ['win32', state, false, false],
    ['darwin', null, false, false],
    ['darwin', state, true, false],
    ['darwin', state, false, true],
  ]) {
    const elements = new Map();
    for (const id of ['lock-screen-btn', 'lock-screen-status']) elements.set(id, { setAttribute() {} });
    render.runInNewContext({
      app: { platform, lockScreenMode, setup, backend: 'running' }, $: (id) => elements.get(id),
      lockScreen: null, syncLockScreenLook() {},
    });
    assert.equal(elements.get('lock-screen-btn').hidden, !visible, platform);
    assert.equal(elements.get('lock-screen-status').hidden, !visible, platform);
  }
});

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

test('the playback dock exposes transport, seek and timing controls', () => {
  const html = fs.readFileSync(path.join(ROOT, 'home', 'renderer', 'index.html'), 'utf8');
  const dock = html.match(/<footer[^>]*id="home-footer"[^>]*>[\s\S]*?<\/footer>/)?.[0];
  assert.ok(dock);
  for (const id of ['ctrl-prev', 'ctrl-play', 'ctrl-next', 'controls', 'progress-hit', 'progress-bar', 'bar-fill', 'progress-thumb', 'timing-trigger']) {
    assert.ok(dock.includes(`id="${id}"`), `the dock has #${id}`);
  }
  assert.match(dock, /popovertarget="song-timing"/);
  assert.match(html, /id="song-timing" popover/);
});

test('home timing buttons send a partial update for the displayed song', () => {
  const ipcMain = new EventEmitter();
  const homePath = require.resolve('../home');
  const unit = { exports: {} };
  const localRequire = require('node:module').createRequire(homePath);
  vm.runInNewContext(fs.readFileSync(homePath, 'utf8'), {
    require: (name) => name === 'electron' ? { ipcMain } : localRequire(name),
    module: unit, __dirname: path.dirname(homePath),
  });
  const feed = Object.assign(new EventEmitter(), { connected: true });
  const sent = [];
  feed.send = (msg) => { sent.push(JSON.parse(JSON.stringify(msg))); return true; };
  const home = new unit.exports.HomeWindow({ feed });
  home.start();
  const sender = {};
  home.win = { isDestroyed: () => false, webContents: sender };
  const key = 'paper band\nfolded sky';
  const track = { id: 'example', song_key: key };
  feed.emit('message', { type: 'track', track });
  feed.emit('message', { type: 'settings', song_offsets_ms: { [key]: 400, 'other song': 600 } });
  const clicks = {};
  const renderer = fs.readFileSync(path.join(ROOT, 'home/renderer/home.mjs'), 'utf8');
  const start = renderer.indexOf('for (const direction of ["earlier", "later", "reset"])');
  const end = renderer.indexOf('$("primary").addEventListener', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(renderer.slice(start, end), {
    $: (id) => ({ addEventListener: (_event, fn) => { clicks[id] = fn; } }),
    state: { track },
    bridge: { action: (action, arg) => ipcMain.emit('home:action', { sender }, { action, arg }) },
  });
  clicks['timing-earlier']();
  clicks['timing-later']();
  clicks['timing-reset']();
  assert.deepEqual(sent, [500, 400, 0].map((ms) => ({
    v: 1, type: 'set_settings', settings: { song_offsets_ms: { [key]: ms } },
  })));
  feed.emit('message', { type: 'track', track: { song_key: 'paper band\nwindow lights' } });
  clicks['timing-earlier']();
  assert.equal(sent.length, 3, 'a stale click cannot nudge the next song');
});

test('global timing shortcuts register alongside existing shortcuts and call the home timing action', () => {
  const appstate = require('../lib/appstate');
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const registered = new Map();
  const nudges = [];
  vm.runInNewContext(
    main.slice(main.indexOf('const HOTKEY_ACTIONS ='), main.indexOf('function createTray()')) + '\nregisterHotkeys();',
    {
      appstate, actions: {}, failedHotkeys: [], log() {},
      home: { nudgeSongTiming: (direction) => nudges.push(direction) },
      globalShortcut: { register(accel, fn) {
        assert.ok(!registered.has(accel), `duplicate shortcut ${accel}`);
        registered.set(accel, fn);
        return true;
      } },
    },
  );
  assert.equal(registered.size, appstate.HOTKEYS.length);
  registered.get('Ctrl+Alt+,')();
  registered.get('Ctrl+Alt+.')();
  assert.deepEqual(nudges, ['earlier', 'later']);
  assert.match(main, /globalShortcut\.unregisterAll\(\)/);
});
