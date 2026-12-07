'use strict';
// Power and heat, for Settings › Quality "Auto" (web/shared/quality.js decides what
// the views draw): Auto draws at Full while the computer is plugged in and cool, and
// at Balanced on battery or while the system reports serious/critical thermal
// pressure. The view pages get the two facts they need (onBattery, hot) through
// viewpreload.js: window.afterglow.power.
//
// Electron's powerMonitor gives the battery everywhere (isOnBatteryPower, and the
// on-ac / on-battery events) but a thermal state only on macOS
// (getCurrentThermalState, thermal-state-change). Windows has no thermal state to
// read, so a Windows laptop goes back to Full by plugging in.
//
// Hysteresis: serious/critical counts as hot at once, but the machine has to report
// nominal/fair for COOL_AFTER_MS before Auto goes back to Full, so a Mac sitting at
// the edge of its thermal limit cannot flip the views between Full and Balanced
// every few seconds. The heat answer also wins over the battery: a hot MacBook on
// the charger stays Balanced.

const HOT_THERMAL_STATES = Object.freeze(['serious', 'critical']);
const COOL_AFTER_MS = 60000;
// Channels between the main process and the view preload (viewpreload.js repeats
// them: a sandboxed preload can't require local files).
const CHANNELS = Object.freeze({
  read: 'afterglow:power-read', // preload -> main: tell me now (the page may ask at once)
  state: 'afterglow:power',     // main -> preload: the state, on request and on every change
});

const TIMERS = {
  set(fn, ms) {
    const t = setTimeout(fn, ms);
    if (t.unref) t.unref();
    return t;
  },
  clear(t) {
    clearTimeout(t);
  },
};

// The state, without Electron: { onBattery, hot }. Setters return true when they
// changed it, so a caller can tell whether anything is worth publishing.
//   onChange(state)  called on every change, including the end of a cool-down.
function createPowerState({ coolAfterMs = COOL_AFTER_MS, timers = TIMERS, onChange = () => {} } = {}) {
  let onBattery = false;
  let hot = false;
  let thermal = 'unknown';
  let cooling = null; // timer handle while a hot machine is cooling down

  const state = () => ({ onBattery, hot });

  function setHot(next) {
    if (hot === next) return;
    hot = next;
    onChange(state());
  }

  function stopCooling() {
    if (cooling === null) return;
    timers.clear(cooling);
    cooling = null;
  }

  function startCooling() {
    if (cooling !== null) return;
    cooling = timers.set(() => {
      cooling = null;
      setHot(false);
    }, coolAfterMs);
  }

  return {
    state,

    setOnBattery(value) {
      const next = value === true;
      if (next === onBattery) return false;
      onBattery = next;
      onChange(state());
      return true;
    },

    // name: powerMonitor's thermal state ('nominal', 'fair', 'serious', 'critical',
    // 'unknown'). Anything unexpected counts as neither hot nor cool.
    setThermal(name) {
      const next = typeof name === 'string' && name ? name : 'unknown';
      if (next === thermal) return false;
      thermal = next;
      if (HOT_THERMAL_STATES.includes(next)) {
        stopCooling();
        if (hot) return false;
        setHot(true);
        return true;
      }
      if (!hot) {
        stopCooling();
        return false;
      }
      startCooling(); // hot until it has stayed cool for coolAfterMs
      return false;
    },
  };
}

// The same, wired to Electron's powerMonitor.
//   const power = watchPower({ powerMonitor: require('electron').powerMonitor, log,
//                              onChange: (s) => windows.broadcast(CHANNELS.state, s) });
//   power.start();   // after app.whenReady(); returns the first state
//   power.state();   // { onBattery, hot }
function watchPower({
  powerMonitor, platform = process.platform, log = () => {}, onChange = () => {},
  coolAfterMs = COOL_AFTER_MS, timers = TIMERS,
} = {}) {
  const power = createPowerState({ coolAfterMs, timers, onChange });
  const bound = []; // [event, handler], to unbind on stop()

  function read(what, fn, fallback) {
    try {
      return fn();
    } catch (err) {
      log(`power: could not read ${what} (${err.message})`);
      return fallback;
    }
  }

  function on(event, handler) {
    powerMonitor.on(event, handler);
    bound.push([event, handler]);
  }

  return {
    state: () => power.state(),

    start() {
      power.setOnBattery(read('isOnBatteryPower', () => powerMonitor.isOnBatteryPower() === true, false));
      on('on-ac', () => power.setOnBattery(false));
      on('on-battery', () => power.setOnBattery(true));
      if (platform === 'darwin') {
        // Windows and Linux have no thermal state; asking there would only log an error.
        power.setThermal(read('getCurrentThermalState', () => powerMonitor.getCurrentThermalState(), 'unknown'));
        on('thermal-state-change', (name) => {
          log(`power: thermal ${name}`);
          power.setThermal(name);
        });
      }
      // macOS and Windows: the OS is impairing the CPU for heat. Logged, not acted on:
      // a speed limit below 100% can also come from a power profile or an efficiency
      // core, and the thermal state above is what "hot" means here.
      on('speed-limit-change', (percent) => log(`power: cpu speed limit ${percent}%`));
      return power.state();
    },

    stop() {
      for (const [event, handler] of bound) powerMonitor.removeListener(event, handler);
      bound.length = 0;
    },
  };
}

module.exports = {
  HOT_THERMAL_STATES, COOL_AFTER_MS, CHANNELS, createPowerState, watchPower,
};
