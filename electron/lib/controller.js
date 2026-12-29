'use strict';
// Which screens show which view, and the hotkey/tray actions that change it.
// No Electron here: main.js feeds in displays and `monitors` messages.
//
// persist = 'config': actions write config.json; the backend picks the change
//   up and re-sends `monitors`. Until it does (or `confirmMs` passes), the
//   change is applied locally so the screen reacts at once.
// persist = 'memory' (mock mode): actions only change local state and never
//   touch config.json.

const { EventEmitter } = require('node:events');
const { buildLayout, enabledEntries, pruneOverrides, emptyOverrides, layoutSignature } = require('./layout');
const { nextView, VIEWS } = require('./views');
const { setAllEnabled, setMonitorView } = require('./config');

class Controller extends EventEmitter {
  constructor({ persist = 'memory', writeConfig = null, now = () => Date.now(), confirmMs = 8000, log = () => {} } = {}) {
    super();
    if (persist === 'config' && typeof writeConfig !== 'function') {
      throw new Error("persist 'config' needs writeConfig(change)");
    }
    this.persist = persist;
    this.writeConfig = writeConfig;
    this.now = now;
    this.confirmMs = confirmMs;
    this.log = log;
    this.monitorsMsg = null;
    this.usingDefaults = false;
    this.displays = [];
    this.overrides = emptyOverrides();
    this.layout = buildLayout({});
    this.signature = layoutSignature(this.layout);
    this.writes = Promise.resolve();
  }

  // -- inputs ---------------------------------------------------------------
  setDisplays(displays) {
    this.displays = displays.slice();
    this.recompute();
  }

  setMonitors(msg) {
    if (!msg || !Array.isArray(msg.monitors)) return;
    const first = !this.monitorsMsg;
    this.monitorsMsg = msg;
    this.usingDefaults = false;
    // In config mode, changes made before the backend spoke were kept in
    // memory only; the backend (config.json) is the truth from now on.
    this.overrides = first && this.persist === 'config'
      ? emptyOverrides()
      : pruneOverrides(this.overrides, msg, this.now());
    this.recompute();
  }

  // The feed sent no `monitors` message: use per-display defaults.
  useDefaults() {
    if (this.monitorsMsg || this.usingDefaults) return;
    this.usingDefaults = true;
    this.recompute();
  }

  // -- outputs --------------------------------------------------------------
  getLayout() {
    return this.layout;
  }

  // For the window manager and the overlay. primary: the screen the OS calls the main
  // one, as Electron knows it (Eclipse's lyrics screen, lib/suite.js); the backend's word
  // is the fallback when the display match has none.
  getEnabledDisplays() {
    return enabledEntries(this.layout).map((e) => ({
      monitorId: e.id,
      number: e.number,
      name: e.name,
      primary: typeof e.display.primary === 'boolean' ? e.display.primary : Boolean(e.primary),
      display: e.display.electron || e.display,
      bounds: { ...e.display.bounds },
      view: e.view,
    }));
  }

  recompute() {
    this.layout = buildLayout({
      monitorsMsg: this.monitorsMsg,
      usingDefaults: this.usingDefaults,
      displays: this.displays,
      overrides: this.overrides,
      now: this.now(),
    });
    const sig = layoutSignature(this.layout);
    if (sig !== this.signature) {
      this.signature = sig;
      this.emit('change', this.layout);
    }
  }

  // -- actions --------------------------------------------------------------
  async toggleAll() {
    const value = !this.layout.allEnabled;
    await this.apply({ allEnabled: value }, (data) => setAllEnabled(data, value));
  }

  // number: 1-based, as shown in the tray and used by Ctrl+Alt+<number>.
  async cycleView(number) {
    const entry = this.layout.entries.find((e) => e.number === number);
    if (!entry) {
      this.log(`no display ${number}`);
      return;
    }
    await this.setView(number, nextView(entry.view));
  }

  async setView(number, view) {
    const entry = this.layout.entries.find((e) => e.number === number);
    if (!entry || !VIEWS.includes(view)) return;
    await this.apply({ id: entry.id, view }, (data) => setMonitorView(data, entry.id, view, entry.name));
  }

  // A look picked for a screen in the home window or the tray panel. Picking a look
  // means "show it": that screen and, if they were switched off, all monitors are
  // switched on too, or the screen would stay "Off" with nothing on the page to undo it.
  // Picking "off" only sets the view.
  async showView(number, view) {
    const entry = this.layout.entries.find((e) => e.number === number);
    if (!entry || !VIEWS.includes(view)) return;
    const on = view !== 'off';
    await this.apply({ id: entry.id, view, enabled: on }, (data) => {
      setMonitorView(data, entry.id, view, entry.name);
      if (on) {
        data.monitors[entry.id].enabled = true;
        setAllEnabled(data, true);
      }
      return data;
    });
    if (on && !this.layout.allEnabled) {
      await this.apply({ allEnabled: true }, (data) => setAllEnabled(data, true));
    }
  }

  // The settings window sent a `set_settings` to the backend. Show the change
  // at once (it replaces an earlier hotkey change for the same thing, which in
  // mock mode would otherwise stick forever) until the backend's `monitors`
  // message confirms it, or `confirmMs` passes.
  // change: { allEnabled?: bool, views: [[monitorId, view], ...], enabled?: [[monitorId, bool], ...] }
  noteSent(change) {
    if (!change) return;
    const until = this.now() + this.confirmMs;
    const ov = { allEnabled: this.overrides.allEnabled, views: new Map(this.overrides.views) };
    if (typeof change.allEnabled === 'boolean') ov.allEnabled = { value: change.allEnabled, until };
    for (const [id, view] of change.views || []) {
      if (VIEWS.includes(view)) ov.views.set(id, this.viewOverride(id, view, until));
    }
    // A screen switched off in Settings wins over a look picked just before.
    for (const [id, enabled] of change.enabled || []) {
      const o = ov.views.get(id);
      if (o && o.enabledBy && !enabled) ov.views.set(id, { value: o.value, until: o.until });
    }
    this.overrides = ov;
    this.recompute();
    const timer = setTimeout(() => this.recompute(), this.confirmMs + 50);
    if (timer.unref) timer.unref();
  }

  // enabledBy: the change that switches the screen on. Another look picked while that is
  // pending keeps it, so if that change can't be saved the screen goes back to off.
  viewOverride(id, view, until, enabled = false) {
    const record = { value: view, until };
    const before = this.overrides.views.get(id);
    if (enabled) record.enabledBy = record;
    else if (before && before.enabledBy && before.until > this.now()) record.enabledBy = before.enabledBy;
    return record;
  }

  async apply(change, editConfig) {
    const toFile = this.persist === 'config' && this.layout.source === 'backend';
    const until = toFile ? this.now() + this.confirmMs : Infinity;
    const ov = { allEnabled: this.overrides.allEnabled, views: new Map(this.overrides.views) };
    const record = 'allEnabled' in change
      ? { value: change.allEnabled, until }
      : this.viewOverride(change.id, change.view, until, change.enabled);
    if ('allEnabled' in change) ov.allEnabled = record;
    else ov.views.set(change.id, record);
    this.overrides = ov;
    this.recompute();
    if (!toFile) return;

    // Revert to the backend's word if it never confirms.
    const timer = setTimeout(() => this.recompute(), this.confirmMs + 50);
    if (timer.unref) timer.unref();
    // Serialize writes so two quick key presses can't interleave.
    const run = this.writes.then(() => this.writeConfig(editConfig));
    this.writes = run.catch(() => {});
    try {
      await run;
    } catch (err) {
      this.log(`could not save config.json: ${err.message}`);
      const back = { allEnabled: this.overrides.allEnabled, views: new Map(this.overrides.views) };
      if ('allEnabled' in change) {
        if (back.allEnabled === record) back.allEnabled = null;
      } else if (back.views.get(change.id) === record) {
        back.views.delete(change.id);
      } else {
        const later = back.views.get(change.id);
        if (later && later.enabledBy === record) back.views.set(change.id, { value: later.value, until: later.until });
      }
      this.overrides = back;
      this.recompute();
    }
  }
}

module.exports = { Controller };
