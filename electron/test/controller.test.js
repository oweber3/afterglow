'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Controller } = require('../lib/controller');
const { monitorsMsg, displays } = require('./fixtures');

function views(c) {
  return Object.fromEntries(c.getLayout().entries.map((e) => [e.id, e.view]));
}

test('mock (memory) mode: hotkeys change state and never write config', async () => {
  let writes = 0;
  const c = new Controller({ persist: 'memory', writeConfig: () => { writes++; } });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  // #2 is the primary (kinetic): numbering is left to right.
  await c.cycleView(2);
  assert.equal(views(c)['ACR1202-2e552a'], 'bubbles');
  await c.toggleAll();
  assert.equal(c.getEnabledDisplays().length, 0);
  // The mock re-sends the same monitors on reconnect: local changes stay.
  c.setMonitors(monitorsMsg());
  assert.equal(views(c)['ACR1202-2e552a'], 'bubbles');
  assert.equal(c.getLayout().allEnabled, false);
  await c.toggleAll();
  assert.equal(c.getEnabledDisplays().length, 3);
  assert.equal(writes, 0);
});

test('cycling the same display repeatedly walks every view', async () => {
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  const seen = [];
  for (let i = 0; i < 16; i++) {
    await c.cycleView(3);
    seen.push(views(c)['AUS2489-401af5']);
  }
  assert.deepEqual(seen, ['constellation', 'ribbon', 'neon', 'cascade', 'lens', 'aura', 'glass', 'notifications', 'liquid', 'map', 'eclipse', 'vinyl', 'album_art', 'off', 'kinetic', 'bubbles']);
  assert.equal(c.getEnabledDisplays().length, 3);
});

test('view "off" closes that display only', async () => {
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  await c.setView(1, 'off');
  assert.deepEqual(c.getEnabledDisplays().map((d) => d.monitorId).sort(), ['ACR1202-2e552a', 'AUS2489-401af5']);
});

test('picking a look in the home window switches the screen and all monitors back on', async () => {
  const data = {
    all_monitors_enabled: false,
    monitors: { 'AUS2489-401af5': { name: 'VG249Q3A', view: 'lens', enabled: false } },
  };
  const c = new Controller({ persist: 'config', confirmMs: 5000, writeConfig: async (fn) => fn(data) });
  c.setDisplays(displays());
  // As the backend reports it with the master switch off: nothing active.
  const msg = monitorsMsg({ all_enabled: false });
  msg.monitors.forEach((m) => { m.active = false; });
  c.setMonitors(msg);
  assert.equal(c.getEnabledDisplays().length, 0);

  await c.showView(3, 'cascade');
  assert.equal(data.all_monitors_enabled, true);
  assert.equal(data.monitors['AUS2489-401af5'].view, 'cascade');
  assert.equal(data.monitors['AUS2489-401af5'].enabled, true);
  assert.equal(c.getLayout().allEnabled, true); // shown at once, before the backend confirms
  assert.equal(views(c)['AUS2489-401af5'], 'cascade');
  assert.ok(c.getEnabledDisplays().some((d) => d.monitorId === 'AUS2489-401af5'));
});

test('picking a look for a switched-off screen shows it at once, until the backend or Settings says otherwise', async () => {
  const id = 'AUS2489-401af5';
  const report = (view, enabled) => {
    const msg = monitorsMsg();
    Object.assign(msg.monitors.find((m) => m.id === id), { view, enabled, active: enabled });
    return msg;
  };
  const setup = async (writeConfig = async () => {}) => {
    const clock = { now: 1000 };
    const c = new Controller({ persist: 'config', confirmMs: 5000, now: () => clock.now, writeConfig });
    c.setDisplays(displays());
    c.setMonitors(report('lens', false));
    const shown = () => c.getEnabledDisplays().find((d) => d.monitorId === id)?.view;
    assert.equal(shown(), undefined);
    await c.showView(3, 'cascade');
    return { c, clock, shown };
  };

  let { c, clock, shown } = await setup();
  assert.equal(shown(), 'cascade');
  c.setMonitors(report('cascade', false)); // the look alone does not confirm it
  assert.equal(shown(), 'cascade');
  await c.setView(3, 'neon'); // a hotkey straight after keeps the screen on
  assert.equal(shown(), 'neon');
  c.setMonitors(report('neon', true));
  assert.equal(c.overrides.views.size, 0);
  assert.equal(shown(), 'neon');

  ({ c, shown } = await setup());
  c.noteSent({ views: [], enabled: [[id, false]] }); // switched off again in Settings
  assert.equal(shown(), undefined);

  ({ c, clock, shown } = await setup());
  clock.now += 6000; // never confirmed
  c.recompute();
  assert.equal(shown(), undefined);

  ({ shown } = await setup(async () => { throw new Error('disk full'); }));
  assert.equal(shown(), undefined);

  // Switching on fails, the look picked right after is saved: the screen is still off.
  let writes = 0;
  ({ c } = await setup());
  c.setMonitors(report('lens', false));
  c.overrides.views.clear();
  c.writeConfig = async () => { if (++writes === 1) throw new Error('disk full'); };
  await Promise.all([c.showView(3, 'cascade'), c.setView(3, 'neon')]);
  assert.equal(writes, 2);
  const entry = c.getLayout().entries.find((e) => e.id === id);
  assert.deepEqual([entry.view, entry.enabled, entry.active], ['neon', false, false]);
});

test('picking "off" in the home window only turns that screen off', async () => {
  const data = { all_monitors_enabled: true, monitors: {} };
  const c = new Controller({ persist: 'config', confirmMs: 5000, writeConfig: async (fn) => fn(data) });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  await c.showView(1, 'off');
  assert.equal(data.all_monitors_enabled, true);
  assert.deepEqual(c.getEnabledDisplays().map((d) => d.monitorId).sort(), ['ACR1202-2e552a', 'AUS2489-401af5']);
});

test('config mode: writes the right change, shows it at once, then follows the backend', async () => {
  let now = 1000;
  const data = { port: 8765, other: 'keep', all_monitors_enabled: true, monitors: { 'AUS2489-401af5': { name: 'VG249Q3A', view: 'bubbles', enabled: true } } };
  const c = new Controller({ persist: 'config', now: () => now, confirmMs: 5000, writeConfig: async (fn) => fn(data) });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());

  await c.cycleView(3);
  assert.equal(data.monitors['AUS2489-401af5'].view, 'constellation');
  assert.equal(views(c)['AUS2489-401af5'], 'constellation'); // optimistic
  await c.toggleAll();
  assert.equal(data.all_monitors_enabled, false);
  assert.equal(data.other, 'keep');
  assert.equal(c.getEnabledDisplays().length, 0);

  // A stale message (sent before the backend re-read config) doesn't undo it.
  c.setMonitors(monitorsMsg());
  assert.equal(views(c)['AUS2489-401af5'], 'constellation');
  // The backend confirms: overrides are dropped, backend is the truth again.
  const confirmed = monitorsMsg({ all_enabled: false });
  for (const m of confirmed.monitors) m.active = false;
  confirmed.monitors[2].view = 'constellation';
  c.setMonitors(confirmed);
  assert.equal(c.overrides.allEnabled, null);
  assert.equal(c.overrides.views.size, 0);
  assert.equal(c.getLayout().allEnabled, false);
  assert.equal(views(c)['AUS2489-401af5'], 'constellation');
});

test('config mode: an unconfirmed change expires back to the backend view', async () => {
  let now = 1000;
  const c = new Controller({ persist: 'config', now: () => now, confirmMs: 5000, writeConfig: async () => {} });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  await c.setView(2, 'off');
  assert.equal(views(c)['ACR1202-2e552a'], 'off');
  now += 6000;
  c.recompute();
  assert.equal(views(c)['ACR1202-2e552a'], 'kinetic');
});

test('config mode: a failed write is rolled back', async () => {
  const logs = [];
  const c = new Controller({ persist: 'config', log: (m) => logs.push(m), writeConfig: async () => { throw new Error('disk full'); } });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  await c.toggleAll();
  assert.equal(c.getLayout().allEnabled, true);
  assert.match(logs.join('\n'), /disk full/);
});

test('config mode without a monitors message keeps changes in memory', async () => {
  let writes = 0;
  const c = new Controller({ persist: 'config', writeConfig: async () => { writes++; } });
  c.setDisplays(displays());
  c.useDefaults();
  await c.cycleView(2); // display-1, primary, kinetic -> bubbles
  assert.equal(views(c)['display-1'], 'bubbles');
  assert.equal(writes, 0);
});

test('config mode: in-memory changes made before the first monitors message are dropped', async () => {
  const c = new Controller({ persist: 'config', writeConfig: async () => {} });
  c.setDisplays(displays());
  await c.toggleAll(); // source 'none': memory only
  assert.equal(c.getLayout().allEnabled, false);
  c.setMonitors(monitorsMsg());
  assert.equal(c.getLayout().allEnabled, true);
  assert.equal(c.getEnabledDisplays().length, 3);
});

test('defaults are replaced when a monitors message arrives, and not re-applied after', () => {
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(displays());
  c.useDefaults();
  assert.equal(c.getLayout().source, 'defaults');
  c.setMonitors(monitorsMsg());
  assert.equal(c.getLayout().source, 'backend');
  c.useDefaults();
  assert.equal(c.getLayout().source, 'backend');
});

test('getEnabledDisplays returns monitor id, display, bounds, view and the main screen', () => {
  const c = new Controller({ persist: 'memory' });
  const ds = displays();
  ds[0].electron = { id: 1, marker: 'electron display' };
  c.setDisplays(ds);
  c.setMonitors(monitorsMsg());
  const primary = c.getEnabledDisplays().find((d) => d.monitorId === 'ACR1202-2e552a');
  assert.deepEqual(primary, {
    monitorId: 'ACR1202-2e552a',
    number: 2,
    name: 'XV275U F5',
    primary: true,
    display: { id: 1, marker: 'electron display' },
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    view: 'kinetic',
  });
  // the display's own word is the main screen's (Eclipse's lyrics screen, lib/suite.js);
  // the monitors message's is the fallback when the display has none
  const ds2 = displays();
  ds2[2].primary = true; // Electron calls the portrait screen the main one
  delete ds2[1].primary; // this one has no word: the backend's stands
  const c2 = new Controller({ persist: 'memory' });
  c2.setDisplays(ds2);
  c2.setMonitors(monitorsMsg());
  const byId = (id) => c2.getEnabledDisplays().find((d) => d.monitorId === id).primary;
  assert.equal(byId('AUS2489-401af5'), true, 'the screen Electron calls the main one');
  assert.equal(byId('GSM5CE4-863495'), false, 'the backend says so and the display does not');
});

test('change is emitted only when something changes', () => {
  const c = new Controller({ persist: 'memory' });
  let changes = 0;
  c.on('change', () => changes++);
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  const after = changes;
  c.setMonitors(monitorsMsg());
  c.setDisplays(displays());
  assert.equal(changes, after);
  c.setDisplays(displays().slice(0, 2)); // portrait unplugged
  assert.equal(changes, after + 1);
  assert.equal(c.getEnabledDisplays().length, 2);
});

test('cycling a display number that does not exist does nothing', async () => {
  const logs = [];
  const c = new Controller({ persist: 'memory', log: (m) => logs.push(m) });
  c.setDisplays(displays().slice(0, 1));
  c.useDefaults();
  await c.cycleView(3);
  assert.match(logs[0], /no display 3/);
});
