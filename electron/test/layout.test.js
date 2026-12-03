'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLayout, enabledEntries, pruneOverrides, emptyOverrides } = require('../lib/layout');
const { monitorsMsg, displays } = require('./fixtures');

test('backend layout numbers monitors left to right and matches displays', () => {
  const layout = buildLayout({ monitorsMsg: monitorsMsg(), displays: displays() });
  assert.equal(layout.source, 'backend');
  assert.deepEqual(layout.entries.map((e) => [e.number, e.name, e.view, e.display.id]), [
    [1, 'LG ULTRAGEAR', 'album_art', 2],
    [2, 'XV275U F5', 'kinetic', 1],
    [3, 'VG249Q3A', 'bubbles', 3],
  ]);
  assert.equal(enabledEntries(layout).length, 3);
});

test('inactive monitors get no window; unmatched ones neither', () => {
  const msg = monitorsMsg();
  msg.monitors[0].active = false;
  msg.monitors[0].view = 'off';
  const layout = buildLayout({ monitorsMsg: msg, displays: displays().slice(1) });
  const ids = enabledEntries(layout).map((e) => e.id);
  assert.deepEqual(ids, ['GSM5CE4-863495', 'AUS2489-401af5']);
  const unmatched = layout.entries.find((e) => e.id === 'ACR1202-2e552a');
  assert.equal(unmatched.display, null);
});

test('the active flag from the backend is followed when nothing is overridden', () => {
  const msg = monitorsMsg({ all_enabled: false });
  for (const m of msg.monitors) m.active = false;
  const layout = buildLayout({ monitorsMsg: msg, displays: displays() });
  assert.equal(layout.allEnabled, false);
  assert.equal(enabledEntries(layout).length, 0);
});

test('overrides change view and recompute active', () => {
  const ov = emptyOverrides();
  ov.views.set('ACR1202-2e552a', { value: 'off', until: Infinity });
  let layout = buildLayout({ monitorsMsg: monitorsMsg(), displays: displays(), overrides: ov });
  assert.equal(layout.entries.find((e) => e.id === 'ACR1202-2e552a').active, false);
  ov.allEnabled = { value: false, until: Infinity };
  layout = buildLayout({ monitorsMsg: monitorsMsg(), displays: displays(), overrides: ov });
  assert.equal(enabledEntries(layout).length, 0);
});

test('expired overrides are ignored', () => {
  const ov = emptyOverrides();
  ov.allEnabled = { value: false, until: 1000 };
  const layout = buildLayout({ monitorsMsg: monitorsMsg(), displays: displays(), overrides: ov, now: 2000 });
  assert.equal(layout.allEnabled, true);
});

test('defaults layout: primary kinetic, portrait bubbles, other album_art', () => {
  const layout = buildLayout({ usingDefaults: true, displays: displays() });
  assert.equal(layout.source, 'defaults');
  assert.deepEqual(layout.entries.map((e) => [e.number, e.id, e.view]), [
    [1, 'display-2', 'album_art'],
    [2, 'display-1', 'kinetic'],
    [3, 'display-3', 'bubbles'],
  ]);
  assert.equal(enabledEntries(layout).length, 3);
});

test('no monitors message and no defaults yet: nothing to show', () => {
  const layout = buildLayout({ displays: displays() });
  assert.equal(layout.source, 'none');
  assert.equal(layout.entries.length, 0);
});

test('a monitors message wins over defaults', () => {
  const layout = buildLayout({ monitorsMsg: monitorsMsg(), usingDefaults: true, displays: displays() });
  assert.equal(layout.source, 'backend');
});

test('pruneOverrides drops confirmed and expired, keeps pending', () => {
  const ov = emptyOverrides();
  ov.allEnabled = { value: true, until: Infinity }; // confirmed by all_enabled: true
  ov.views.set('ACR1202-2e552a', { value: 'kinetic', until: Infinity }); // confirmed
  ov.views.set('GSM5CE4-863495', { value: 'off', until: Infinity }); // pending
  ov.views.set('AUS2489-401af5', { value: 'off', until: 10 }); // expired
  const out = pruneOverrides(ov, monitorsMsg(), 100);
  assert.equal(out.allEnabled, null);
  assert.deepEqual([...out.views.keys()], ['GSM5CE4-863495']);
});
