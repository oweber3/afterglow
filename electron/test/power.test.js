'use strict';
// The power state behind Settings › Quality "Auto": the battery, the thermal state,
// and the cool-down that keeps a hot Mac from flipping the views back and forth.
// A fake powerMonitor and a fake clock stand in for Electron and the system.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { createPowerState, watchPower, HOT_THERMAL_STATES, COOL_AFTER_MS, CHANNELS } = require('../lib/power');

function fakeTimers() {
  let next = 1;
  const pending = new Map(); // id -> { fn, ms }
  return {
    pending,
    timers: {
      set(fn, ms) { const id = next++; pending.set(id, { fn, ms }); return id; },
      clear(id) { pending.delete(id); },
    },
    // The 60 s of a cool-down passing: run the one timer there is.
    fire() {
      const [id, t] = [...pending.entries()][0] || [];
      assert.ok(t, 'a cool-down timer is pending');
      pending.delete(id);
      t.fn();
      return t.ms;
    },
    get size() { return pending.size; },
  };
}

function stateWith(options = {}) {
  const changes = [];
  const clock = fakeTimers();
  const power = createPowerState({ timers: clock.timers, onChange: (s) => changes.push(s), ...options });
  return { power, changes, clock, last: () => changes.at(-1) };
}

// -- the state ---------------------------------------------------------------------------

test('starts plugged in and cool: Auto draws at Full', () => {
  const { power } = stateWith();
  assert.deepEqual(power.state(), { onBattery: false, hot: false });
});

test('the battery: on-battery and on-ac, and only a real change is published', () => {
  const { power, changes } = stateWith();
  assert.equal(power.setOnBattery(true), true);
  assert.deepEqual(power.state(), { onBattery: true, hot: false });
  assert.equal(power.setOnBattery(true), false, 'still on battery: nothing to publish');
  assert.deepEqual(changes, [{ onBattery: true, hot: false }]);
  assert.equal(power.setOnBattery(false), true);
  assert.deepEqual(power.state(), { onBattery: false, hot: false });
  assert.equal(power.setOnBattery('yes'), false, 'anything but true is not battery power');
});

test('serious or critical heat is hot at once', () => {
  for (const name of HOT_THERMAL_STATES) {
    const { power, changes } = stateWith();
    assert.equal(power.setThermal(name), true, name);
    assert.deepEqual(power.state(), { onBattery: false, hot: true });
    assert.deepEqual(changes.at(-1), { onBattery: false, hot: true });
  }
});

test('fair and nominal are not hot on a cool machine, nor is an unknown state', () => {
  for (const name of ['fair', 'nominal', 'unknown', '', undefined, null, 'SERIOUS']) {
    const { power, clock } = stateWith();
    assert.equal(power.setThermal(name), false, String(name));
    assert.equal(power.state().hot, false, String(name));
    assert.equal(clock.size, 0, 'no cool-down is armed for a machine that was never hot');
  }
});

test('a hot machine stays hot until it has been cool for a minute, then cools', () => {
  const { power, clock, last, changes } = stateWith();
  power.setThermal('serious');
  assert.equal(power.state().hot, true);
  assert.equal(power.setThermal('fair'), false, 'still hot while cooling');
  assert.equal(power.state().hot, true);
  assert.equal(clock.size, 1, 'one cool-down timer');
  assert.equal(last().hot, true, 'no change published yet');

  assert.equal(clock.fire(), COOL_AFTER_MS, 'waits the full minute');
  assert.equal(power.state().hot, false);
  assert.deepEqual(last(), { onBattery: false, hot: false });
  assert.equal(changes.length, 2, 'hot, then cool');
});

test('a second serious reading cancels the cool-down and starts a full minute again', () => {
  const { power, clock } = stateWith();
  power.setThermal('serious');
  power.setThermal('fair');           // cooling, 1 min pending
  assert.equal(clock.size, 1);
  power.setThermal('critical');       // hot again: the minute is off
  assert.equal(clock.size, 0);
  assert.equal(power.state().hot, true);
  power.setThermal('nominal');        // cooling again from the start
  assert.equal(clock.size, 1);
  clock.fire();
  assert.equal(power.state().hot, false);
});

test('dropping to another cool state does not restart the minute', () => {
  const { power, clock } = stateWith();
  power.setThermal('serious');
  power.setThermal('fair');
  const handle = [...clock.pending.keys()][0];
  power.setThermal('nominal');        // a different reading, still cool: same minute
  assert.deepEqual([...clock.pending.keys()], [handle], 'the timer was kept');
  assert.equal(clock.size, 1);
});

test('an unknown thermal state after heat counts as cooling, not as heat', () => {
  const { power, clock } = stateWith();
  power.setThermal('critical');
  power.setThermal('unknown');
  assert.equal(power.state().hot, true, 'not cool at once');
  assert.equal(clock.size, 1);
  clock.fire();
  assert.equal(power.state().hot, false);
});

test('heat wins over the battery: a hot machine on the charger is still hot', () => {
  const { power } = stateWith();
  power.setThermal('serious');
  power.setOnBattery(false);
  assert.deepEqual(power.state(), { onBattery: false, hot: true });
});

// -- the Electron wiring -----------------------------------------------------------------

function fakeMonitor({ onBattery = false, thermal = 'nominal' } = {}) {
  const monitor = new EventEmitter();
  monitor.isOnBatteryPower = () => onBattery;
  monitor.getCurrentThermalState = () => thermal;
  return monitor;
}

function watch({ monitor, platform = 'darwin', ...rest } = {}) {
  const clock = fakeTimers();
  const published = [];
  const lines = [];
  const power = watchPower({
    powerMonitor: monitor,
    platform,
    log: (line) => lines.push(line),
    onChange: (s) => published.push(s),
    timers: clock.timers,
    ...rest,
  });
  return { power, published, lines, clock };
}

test('the first reading comes from powerMonitor', () => {
  const monitor = fakeMonitor({ onBattery: true, thermal: 'serious' });
  const { power } = watch({ monitor });
  assert.deepEqual(power.start(), { onBattery: true, hot: true });
  power.stop();
});

test('plugging in and unplugging is published to the views', () => {
  const monitor = fakeMonitor();
  const { power, published } = watch({ monitor });
  power.start();
  monitor.emit('on-battery');
  monitor.emit('on-ac');
  assert.deepEqual(published, [{ onBattery: true, hot: false }, { onBattery: false, hot: false }]);
  assert.deepEqual(power.state(), { onBattery: false, hot: false });
  power.stop();
});

test('a thermal change is published, and the minute of cooling after it', () => {
  const monitor = fakeMonitor();
  const { power, published, clock, lines } = watch({ monitor });
  power.start();
  monitor.emit('thermal-state-change', 'critical');
  assert.deepEqual(published.at(-1), { onBattery: false, hot: true });
  monitor.emit('thermal-state-change', 'fair');
  assert.deepEqual(published.at(-1), { onBattery: false, hot: true }, 'hot while cooling');
  clock.fire();
  assert.deepEqual(published.at(-1), { onBattery: false, hot: false });
  assert.ok(lines.includes('power: thermal critical'), lines.join(' | '));
  power.stop();
});

test('Windows: no thermal state is read, but the battery still is', () => {
  const monitor = fakeMonitor({ thermal: 'critical' }); // would be hot if it were read
  const { power, published, lines } = watch({ monitor, platform: 'win32' });
  assert.deepEqual(power.start(), { onBattery: false, hot: false });
  assert.deepEqual(monitor.listenerCount('thermal-state-change'), 0, 'not subscribed');
  monitor.emit('on-battery');
  assert.deepEqual(published.at(-1), { onBattery: true, hot: false });
  assert.deepEqual(lines, [], 'nothing to complain about');
  power.stop();
});

test('a powerMonitor that cannot answer is not fatal', () => {
  const monitor = new EventEmitter();
  monitor.isOnBatteryPower = () => { throw new Error('not ready'); };
  monitor.getCurrentThermalState = () => { throw new Error('not ready'); };
  const { power, lines } = watch({ monitor });
  assert.deepEqual(power.start(), { onBattery: false, hot: false });
  assert.equal(lines.length, 2, lines.join(' | '));
  power.stop();
});

test('stop() unbinds every powerMonitor event', () => {
  const monitor = fakeMonitor();
  const { power } = watch({ monitor });
  power.start();
  const bound = ['on-ac', 'on-battery', 'thermal-state-change', 'speed-limit-change'];
  for (const event of bound) assert.equal(monitor.listenerCount(event), 1, event);
  power.stop();
  for (const event of bound) assert.equal(monitor.listenerCount(event), 0, event);
});

test('the CPU speed limit is logged, not acted on', () => {
  const monitor = fakeMonitor();
  const { power, published, lines } = watch({ monitor });
  power.start();
  monitor.emit('speed-limit-change', 62);
  assert.deepEqual(published, [], 'no quality change from a speed limit alone');
  assert.ok(lines.includes('power: cpu speed limit 62%'), lines.join(' | '));
  power.stop();
});

test('the browser and the preload agree on the channel names', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'viewpreload.js'), 'utf8');
  assert.ok(preload.includes(`'${CHANNELS.read}'`), 'the preload asks on this channel');
  assert.ok(preload.includes(`'${CHANNELS.state}'`), 'the preload listens on this channel');
});
