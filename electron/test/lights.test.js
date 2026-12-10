'use strict';
// Settings > Lights, main-process side: the checked messages, the preload and the window's wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LIGHTS_CHANNELS, subscribeMessage, actionMessage, isHomeHost } = require('../settings/lights');
const { CHANNELS } = require('../lib/settingsbridge');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('subscribe asks for the lights topic, or for none', () => {
  assert.deepEqual(subscribeMessage(true), { v: 1, type: 'subscribe', topics: ['lights'] });
  assert.deepEqual(subscribeMessage(false), { v: 1, type: 'subscribe', topics: [] });
});

test('actions: only the contract\'s, with their fields checked', () => {
  const base = { v: 1, type: 'lights_action' };
  assert.deepEqual(actionMessage({ action: 'discover' }), { ...base, action: 'discover' });
  assert.deepEqual(actionMessage({ action: 'forget' }), { ...base, action: 'forget' });
  assert.deepEqual(actionMessage({ action: 'cancel', bridge_id: 'x' }), { ...base, action: 'cancel' });
  assert.deepEqual(actionMessage({ action: 'pair', bridge_id: '001788fffe123456' }), { ...base, action: 'pair', bridge_id: '001788fffe123456' });
  assert.deepEqual(actionMessage({ action: 'pair', host: '192.168.1.20' }), { ...base, action: 'pair', host: '192.168.1.20' });
  assert.deepEqual(actionMessage({ action: 'pair', host: 'hue.local' }), { ...base, action: 'pair', host: 'hue.local' });
  assert.deepEqual(actionMessage({ action: 'identify', target: 'room:abc' }), { ...base, action: 'identify', target: 'room:abc' });
  assert.deepEqual(actionMessage({ action: 'identify', target: 'light:3f2a-91' }), { ...base, action: 'identify', target: 'light:3f2a-91' });
  assert.deepEqual(actionMessage({ action: 'govee_scan', ip: '8.8.8.8' }), { ...base, action: 'govee_scan' });
  assert.deepEqual(actionMessage({ action: 'bluetooth_scan', id: 'x' }), { ...base, action: 'bluetooth_scan' });
  const strip = 'ble:BE:59:82:01:37:65';
  assert.deepEqual(actionMessage({ action: 'bluetooth_identify', target: strip, x: 1 }), { ...base, action: 'bluetooth_identify', target: strip });
  assert.deepEqual(actionMessage({ action: 'bluetooth_forget', target: strip }), { ...base, action: 'bluetooth_forget', target: strip });
  assert.deepEqual(actionMessage({ action: 'bluetooth_match', target: strip, on: false }), { ...base, action: 'bluetooth_match', target: strip, on: false });
  assert.deepEqual(actionMessage({ action: 'bluetooth_set', target: strip, label: 'Desk', order: 'grb', on_stop: 'off', warmth: -0.5, tint: 1, app_key: 'x' }),
    { ...base, action: 'bluetooth_set', target: strip, label: 'Desk', order: 'grb', on_stop: 'off', warmth: -0.5, tint: 1 });
  assert.deepEqual(actionMessage({ action: 'bluetooth_set', target: strip, label: '', order: 'bgr', warmth: 2 }), { ...base, action: 'bluetooth_set', target: strip, label: '' });
  for (const bad of [
    { action: 'bluetooth_identify', target: 'room:abc' }, { action: 'bluetooth_forget' },
    { action: 'bluetooth_match', target: strip }, { action: 'bluetooth_match', target: strip, on: 'yes' },
    { action: 'bluetooth_set', target: strip }, { action: 'bluetooth_set', target: strip, order: 'bgr', label: 'x'.repeat(41) },
    { action: 'bluetooth_set', target: 'ble:../../x', label: 'x' },
  ]) assert.equal(actionMessage(bad), null, JSON.stringify(bad));
  // extra fields never pass through
  assert.deepEqual(actionMessage({ action: 'discover', app_key: 'secret', host: 'x' }), { ...base, action: 'discover' });
  for (const bad of [
    null, undefined, 'discover', [], {}, { action: 'explode' }, { action: 'pair' }, { action: 'pair', host: '8.8.8.8' },
    { action: 'pair', host: 'example.com' }, { action: 'pair', bridge_id: 'not hex!' }, { action: 'pair', bridge_id: 5 },
    { action: 'identify' }, { action: 'identify', target: '' }, { action: 'identify', target: 'x'.repeat(200) }, { action: 'identify', target: { a: 1 } },
  ]) assert.equal(actionMessage(bad), null, JSON.stringify(bad));
});

test('home network addresses only', () => {
  for (const ok of ['10.1.2.3', '172.16.0.1', '172.31.9.9', '192.168.0.1', '169.254.1.1', 'bridge.local', 'a-b.c.local']) assert.equal(isHomeHost(ok), true, ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '300.1.1.1', 'bridge.local.x', 'local', '.local', 'a..local', 'bridge.example.com', '', null, 42, '1.2.3']) assert.equal(isHomeHost(bad), false, String(bad));
});

test('the settings preload uses the same Lights channel names and exposes the two calls', () => {
  const src = read('settings', 'preload.js');
  for (const ch of Object.values(LIGHTS_CHANNELS)) assert.ok(src.includes(`'${ch}'`), `settings/preload.js uses ${ch}`);
  assert.match(src, /lightsSubscribe\(on\)/);
  assert.match(src, /lightsAction\(action\)/);
  const all = [...Object.values(LIGHTS_CHANNELS), ...Object.values(CHANNELS)];
  assert.equal(new Set(all).size, all.length, 'no clash with other channels');
});

test('the window turns the lights topic on and off with its Lights page, and checks every action', () => {
  const src = read('settings', 'index.js');
  assert.match(src, /this\.feed\.on\('lights'/, 'lights messages are forwarded to the page');
  assert.match(src, /on\(LIGHTS_CHANNELS\.subscribe, \(ev, wanted\) => \{\s*if \(fromPage\(ev\)\) this\.setLightsTopic\(wanted === true\)/);
  assert.match(src, /const msg = actionMessage\(arg\);\s*if \(!msg\) return;/, 'only checked actions go out');
  assert.match(src, /if \(this\.lightsWanted\) this\.feed\.send\(subscribeMessage\(true\)\)/, 'a new connection subscribes again');
  assert.ok((src.match(/setLightsTopic\(false\)/g) || []).length >= 3, 'off on page reload, window close and stop');
});

// A window with a fake feed: the topic follows the page.
test('setLightsTopic sends one subscribe per change', () => {
  const { SettingsWindow } = require('../settings/index');
  const sent = [];
  const feed = { connected: true, send: (m) => { sent.push(m); return true; } };
  const w = new SettingsWindow({ feed, controller: {}, windows: null, httpOrigin: 'http://127.0.0.1:1' });
  w.setLightsTopic(true);
  w.setLightsTopic(true);
  w.setLightsTopic(false);
  w.setLightsTopic(false);
  assert.deepEqual(sent.map((m) => m.topics), [['lights'], []]);
  assert.equal(w.lightsWanted, false);
});

test('the Lights page is on the tab bar and in the page list, and no pairing key is on it', () => {
  const html = read('settings', 'renderer', 'index.html');
  assert.match(html, /role="tab" id="tab-lights" data-page="lights" aria-controls="page-lights"/);
  assert.match(html, /<section class="page plain" data-page="lights" aria-labelledby="tab-lights" id="page-lights" role="tabpanel" hidden>/);
  for (const text of ['Search for Hue Bridge', "Enter the bridge's address", 'Press the round button on top of your Hue Bridge', 'Cancel', 'Forget', 'Sync lights', 'Colors from', 'Brightness', 'Fade speed', 'Dim when paused', 'Lights to use']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /Everything stays in your home: nothing goes over the internet\./);
  const js = read('settings', 'renderer', 'lightspage.mjs');
  assert.ok(!/app_key|application key|hue-application/i.test(js + html), 'the page never handles the pairing key');
});
