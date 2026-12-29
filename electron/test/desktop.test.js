'use strict';
// Desktop mode (lib/desktop.js) against a fake Windows desktop: a window tree with Progman,
// the icons (SHELLDLL_DefView) and the wallpaper (WorkerW) laid out the way each Windows
// build does it, and fake BrowserWindows. Runs on any computer. The last tests load the real
// bindings (lib/desktop-native.js) where they can: Windows only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const desktop = require('../lib/desktop');
const { DesktopMode, findHost, desktopTargets, occluderRects, isCovered, windowOptions, NOT_READY_MESSAGE } = desktop;
const { defaultPrefs, readPrefs, sanitizePrefsPatch } = require('../lib/appprefs');

// -- a fake desktop ------------------------------------------------------------------------

class FakeNative {
  constructor() {
    this.next = 0x100n;
    this.wins = new Map(); // hwnd -> { cls, parent, kids: [], visible, rect }
    this.top = []; // top-level windows, front to back
    this.spawned = 0;
    this.redrawn = 0;
    this.childStyle = new Map(); // hwnd -> { layered }
    this.shown = []; // shownTopLevel() answer
    this.monitors = [{ bounds: { x: 0, y: 0, width: 2560, height: 1600 }, workArea: { x: 0, y: 0, width: 2560, height: 1528 }, scaleFactor: 1.5 }];
  }

  add(cls, { parent = 0n, visible = true, rect = { x: 0, y: 0, width: 2560, height: 1600 } } = {}) {
    const h = this.next;
    this.next += 0x10n;
    this.wins.set(h, { cls, parent, kids: [], visible, rect: { ...rect } });
    if (parent) this.wins.get(parent).kids.push(h);
    else this.top.push(h);
    return h;
  }

  siblings(h) {
    const w = this.wins.get(h);
    return w.parent ? this.wins.get(w.parent).kids : this.top;
  }

  remove(h) {
    const w = this.wins.get(h);
    if (!w) return;
    for (const k of [...w.kids]) this.remove(k);
    const list = this.siblings(h);
    list.splice(list.indexOf(h), 1);
    this.wins.delete(h);
    if (this.onDestroy) this.onDestroy(h);
  }

  findWindow(cls, parent = 0n, after = 0n) {
    if (parent) return this.wins.get(parent)?.kids.find((k) => this.wins.get(k).cls === cls) ?? 0n;
    const start = after ? this.top.indexOf(after) + 1 : 0;
    return this.top.slice(start).find((k) => this.wins.get(k).cls === cls) ?? 0n;
  }

  spawnWorkerW() { this.spawned += 1; return true; }
  topLevelWindows() { return [...this.top]; }
  info(h) { const w = this.wins.get(h); return { hwnd: h, className: w.cls, visible: w.visible, rect: { ...w.rect } }; }
  isWindow(h) { return this.wins.has(h); }
  parentOf(h) { return this.wins.get(h)?.parent ?? 0n; }
  makeChild(h, opts) { this.childStyle.set(h, { ...opts }); }

  setParent(h, parent) {
    const w = this.wins.get(h);
    const list = this.siblings(h);
    list.splice(list.indexOf(h), 1);
    w.parent = parent;
    this.wins.get(parent).kids.unshift(h);
    return 1n;
  }

  toClient(parent, x, y) {
    const r = this.wins.get(parent).rect;
    return { x: x - r.x, y: y - r.y };
  }

  place(h, rect, above) {
    const w = this.wins.get(h);
    w.rect = { ...rect }; // relative to the parent, as Windows keeps it
    const list = this.siblings(h);
    list.splice(list.indexOf(h), 1);
    if (!above) list.unshift(h);
    else list.splice(list.indexOf(above) + 1, 0, h);
    return true;
  }

  isAbove(a, b) {
    const list = this.siblings(a);
    return list.includes(b) && list.indexOf(a) < list.indexOf(b);
  }

  monitorOf() { return this.monitors[0]; }
  shownTopLevel() { return this.shown; }
  redrawWallpaper(h) { this.redrawn += 1; this.redrawnWindow = h; return true; }
}

// Windows 11 24H2 and later: Progman holds the icons above the wallpaper.
function raisedDesktop(native = new FakeNative(), progmanRect) {
  const progman = native.add('Progman', progmanRect ? { rect: progmanRect } : undefined);
  const icons = native.add('SHELLDLL_DefView', { parent: progman });
  const wallpaper = native.add('WorkerW', { parent: progman });
  return { native, progman, icons, wallpaper };
}

// Earlier builds: the icons in a top-level WorkerW, the wallpaper the WorkerW right behind it,
// and Progman at the back. A few small hidden WorkerW windows lie around too.
function classicDesktop(native = new FakeNative()) {
  native.add('WorkerW', { visible: false, rect: { x: 0, y: 0, width: 132, height: 37 } });
  const iconsHost = native.add('WorkerW');
  const icons = native.add('SHELLDLL_DefView', { parent: iconsHost });
  const wallpaper = native.add('WorkerW');
  const progman = native.add('Progman');
  return { native, progman, icons, iconsHost, wallpaper };
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.zoom = 1;
    this.dpr = 1.5;
  }

  send(channel, payload) { this.sent.push([channel, payload]); }
  executeJavaScript() { return Promise.resolve(this.dpr * this.zoom); }
  getZoomFactor() { return this.zoom; }
  setZoomFactor(z) { this.zoom = z; }
}

function fakeWindows(native) {
  const made = [];
  const byHandle = new Map();
  native.onDestroy = (h) => {
    const win = byHandle.get(h);
    if (win && !win.destroyed) {
      win.destroyed = true;
      win.emit('closed');
    }
  };
  function createWindow(bounds) {
    const win = new EventEmitter();
    win.bounds = bounds;
    win.hwnd = native.add('Chrome_WidgetWin_1', { visible: false, rect: bounds });
    win.webContents = new FakeWebContents();
    win.destroyed = false;
    win.loaded = [];
    win.calls = [];
    win.getNativeWindowHandle = () => {
      const buf = Buffer.alloc(8);
      buf.writeBigUInt64LE(win.hwnd);
      return buf;
    };
    win.isDestroyed = () => win.destroyed;
    win.loadURL = (url) => { win.loaded.push(url); return Promise.resolve(); };
    win.showInactive = () => {
      win.calls.push('show');
      // Showing can bring a child to the top of its siblings: the mode must restack after.
      const list = native.siblings(win.hwnd);
      list.splice(list.indexOf(win.hwnd), 1);
      list.unshift(win.hwnd);
    };
    win.hide = () => win.calls.push('hide');
    win.destroy = () => {
      if (win.destroyed) return;
      win.destroyed = true;
      native.remove(win.hwnd);
      win.emit('closed');
    };
    byHandle.set(win.hwnd, win);
    made.push(win);
    return win;
  }
  return { made, createWindow };
}

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setInterval: () => ({ interval: true }),
    clearInterval: () => {},
    setTimeout: (fn, ms) => { const t = { fn, ms }; pending.push(t); return t; },
    clearTimeout: (t) => { const i = pending.indexOf(t); if (i >= 0) pending.splice(i, 1); },
    runAll() { for (const t of pending.splice(0)) t.fn(); },
  };
}

const ORIGIN = 'http://127.0.0.1:8807';
const target = (over = {}) => ({
  monitorId: 'MON1', name: 'Laptop', url: `${ORIGIN}/views/kinetic/?monitor=MON1&wallpaper=1`,
  bounds: { x: 0, y: 0, width: 1707, height: 1067 }, rect: { x: 0, y: 0, width: 2560, height: 1600 }, scaleFactor: 1.5,
  ...over,
});

function setup({ layout = raisedDesktop, targets = [target()], progmanRect } = {}) {
  const d = layout === raisedDesktop ? raisedDesktop(new FakeNative(), progmanRect) : layout();
  const { made, createWindow } = fakeWindows(d.native);
  const timers = fakeTimers();
  const powerMonitor = new EventEmitter();
  const logs = [];
  const changes = [];
  let current = targets;
  const mode = new DesktopMode({
    native: d.native, createWindow, getTargets: () => current, powerMonitor, timers,
    log: (m) => logs.push(m), onChange: (s) => changes.push(s),
  });
  return { ...d, mode, made, timers, powerMonitor, logs, changes, setTargets: (t) => { current = t; } };
}

// -- finding the place behind the icons ------------------------------------------------------

test('Windows 11 24H2 and later: our windows go into Progman, layered, between the icons and the wallpaper', () => {
  const { native, progman, icons, wallpaper } = raisedDesktop();
  assert.deepEqual(findHost(native), { kind: 'raised', parent: progman, icons, wallpaper, layered: true });
  assert.equal(native.spawned, 1, 'asks Progman to split the wallpaper off first');
});

test('earlier builds: our windows go into the shown WorkerW right behind the icons', () => {
  const { native, icons, wallpaper } = classicDesktop();
  assert.deepEqual(findHost(native), { kind: 'classic', parent: wallpaper, icons, wallpaper, layered: false });
});

test('no wallpaper window yet, or only a hidden one behind the icons: nowhere to draw', () => {
  const none = new FakeNative();
  assert.equal(findHost(none), null, 'no Progman (Explorer not running)');

  const hidden = new FakeNative();
  const host = hidden.add('WorkerW');
  hidden.add('SHELLDLL_DefView', { parent: host });
  hidden.add('WorkerW', { visible: false, rect: { x: 0, y: 0, width: 132, height: 37 } });
  hidden.add('Progman');
  assert.equal(findHost(hidden), null);

  const unsplit = new FakeNative();
  const progman = unsplit.add('Progman');
  unsplit.add('SHELLDLL_DefView', { parent: progman });
  assert.equal(findHost(unsplit), null, 'the icons still in Progman and no WorkerW for the wallpaper');
});

// -- what each screen shows ---------------------------------------------------------------

const enabled = [
  { monitorId: 'MON1', name: 'Main', primary: true, view: 'kinetic', bounds: { x: 0, y: 0, width: 1707, height: 1067 }, display: { scaleFactor: 1.5 } },
  { monitorId: 'MON2', name: 'Side', primary: false, view: 'album_art', bounds: { x: 1707, y: 0, width: 1920, height: 1080 }, display: { scaleFactor: 1 } },
];
const toPhysical = (w) => (w.monitorId === 'MON1' ? { x: 0, y: 0, width: 2560, height: 1600 } : { x: 2560, y: 0, width: 1920, height: 1080 });

test('every screen with a look gets its page, without the player bar (?wallpaper=1)', () => {
  const t = desktopTargets(`${ORIGIN}/`, enabled, toPhysical);
  assert.deepEqual(t.map((x) => x.url), [
    `${ORIGIN}/views/kinetic/?monitor=MON1&wallpaper=1`,
    `${ORIGIN}/views/album/?monitor=MON2&wallpaper=1`,
  ]);
  assert.deepEqual(t.map((x) => x.scaleFactor), [1.5, 1]);
  assert.deepEqual(t[1].rect, { x: 2560, y: 0, width: 1920, height: 1080 });
});

test('Eclipse screens are told about each other, as in full screen', () => {
  const eclipse = enabled.map((w) => ({ ...w, view: 'eclipse' }));
  for (const t of desktopTargets(ORIGIN, eclipse, toPhysical)) {
    assert.match(t.url, /\/views\/eclipse\/\?monitor=MON\d&suite=[^&]+&wallpaper=1$/);
  }
});

test('a screen that is off, has an unsafe view name or no usable size is left out', () => {
  const odd = [
    { ...enabled[0], view: 'off' },
    { ...enabled[1], view: '../x' },
    { ...enabled[0], monitorId: 'MON3', view: 'neon' },
  ];
  assert.deepEqual(desktopTargets(ORIGIN, odd, () => ({ x: 0, y: 0, width: 0, height: 10 })), []);
});

// -- what hides the desktop -------------------------------------------------------------

const win = (over = {}) => ({
  className: 'App', visible: true, minimized: false, cloaked: false, exStyle: 0,
  rect: { x: 0, y: 0, width: 2560, height: 1528 }, ...over,
});
const workArea = { x: 0, y: 0, width: 2560, height: 1528 };

test('a maximized window covers the screen; the shell, overlays, minimized and cloaked windows do not', () => {
  assert.equal(isCovered(workArea, occluderRects([win()])), true);
  for (const see of [
    win({ className: 'Progman' }), win({ className: 'WorkerW' }), win({ className: 'Shell_TrayWnd' }),
    win({ exStyle: 0x20 }), // click-through overlay (the glow, a game overlay)
    win({ exStyle: 0x80000 }), // layered: may be see-through
    win({ minimized: true }), win({ cloaked: true }), win({ visible: false }),
  ]) {
    assert.equal(isCovered(workArea, occluderRects([see])), false, JSON.stringify(see));
  }
});

test('two snapped windows cover a screen together; a gap between them leaves the desktop in view', () => {
  const left = win({ rect: { x: 0, y: 0, width: 1280, height: 1528 } });
  const right = win({ rect: { x: 1280, y: 0, width: 1280, height: 1528 } });
  assert.equal(isCovered(workArea, occluderRects([left, right])), true);
  const narrower = win({ rect: { x: 1500, y: 0, width: 1060, height: 1528 } });
  assert.equal(isCovered(workArea, occluderRects([left, narrower])), false);
  assert.equal(isCovered(workArea, []), false);
  assert.equal(isCovered(workArea, occluderRects([win({ rect: { x: 300, y: 200, width: 900, height: 700 } })])), false);
});

// -- the windows ------------------------------------------------------------------------

test('a screen\'s window: hidden, frameless without a resize frame, never focused, its own session', () => {
  const o = windowOptions({ x: 0, y: 0, width: 1707, height: 1067 }, { preload: 'p.js', partition: 'afterglow-desktop' });
  assert.equal(o.show, false);
  assert.equal(o.frame, false);
  assert.equal(o.thickFrame, false, 'a resize frame leaves a border once the window is a child');
  assert.equal(o.focusable, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.width, 1707);
  assert.equal(o.webPreferences.backgroundThrottling, true, 'hidden while covered: the page must stop drawing');
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.partition, 'afterglow-desktop');
  assert.equal(o.webPreferences.preload, 'p.js');
});

test('on: one child window per screen, between the icons and the wallpaper, shown once its page drew', () => {
  const s = setup();
  s.mode.setOn(true);
  assert.equal(s.made.length, 1);
  const w = s.made[0];
  assert.deepEqual(w.loaded, [target().url]);
  assert.equal(s.native.parentOf(w.hwnd), s.progman, 'a child before it is ever shown');
  assert.deepEqual(s.native.childStyle.get(w.hwnd), { layered: true });
  assert.deepEqual(s.native.wins.get(s.progman).kids, [s.icons, w.hwnd, s.wallpaper]);
  assert.deepEqual(w.calls, [], 'not shown before its page drew (no black flash)');
  w.emit('ready-to-show');
  assert.deepEqual(w.calls, ['show']);
  assert.deepEqual(s.native.wins.get(s.progman).kids, [s.icons, w.hwnd, s.wallpaper], 'restacked under the icons after showing');
  assert.deepEqual(s.mode.state(), { on: true, error: '', screens: 1 });
  assert.equal(s.changes.at(-1).on, true);
});

test('positions are the host\'s own pixels, snapped to the monitor\'s edges when rounding is a pixel out', () => {
  const s = setup({
    progmanRect: { x: -1920, y: 0, width: 4480, height: 1600 },
    targets: [target({ rect: { x: 0, y: 0, width: 2561, height: 1601 } })],
  });
  s.mode.setOn(true);
  assert.deepEqual(s.native.wins.get(s.made[0].hwnd).rect, { x: 1920, y: 0, width: 2560, height: 1600 });
});

test('the classic layout: inside the wallpaper WorkerW, not layered; off repaints the wallpaper', () => {
  const s = setup({ layout: classicDesktop });
  s.mode.setOn(true);
  const w = s.made[0];
  assert.equal(s.native.parentOf(w.hwnd), s.wallpaper);
  assert.deepEqual(s.native.childStyle.get(w.hwnd), { layered: false });
  s.mode.setOn(false);
  assert.equal(w.destroyed, true);
  assert.equal(s.native.redrawn, 1);
  assert.equal(s.native.redrawnWindow, s.wallpaper, 'a repaint of the wallpaper window, nothing set');
  assert.deepEqual(s.mode.state(), { on: false, error: '', screens: 0 });
});

test('covered by other windows: hidden (its page stops), back as soon as the desktop shows', () => {
  const s = setup();
  s.mode.setOn(true);
  const w = s.made[0];
  w.emit('ready-to-show');
  s.native.shown = [win()];
  s.mode.tick();
  assert.deepEqual(w.calls, ['show', 'hide']);
  s.mode.tick();
  assert.deepEqual(w.calls, ['show', 'hide'], 'no change, nothing done');
  s.native.shown = [win({ minimized: true })];
  s.mode.tick();
  assert.deepEqual(w.calls, ['show', 'hide', 'show']);
  assert.ok(s.logs.some((m) => /covered by other windows; paused/.test(m)));
  assert.ok(s.logs.some((m) => /in view again/.test(m)));
});

test('a locked or sleeping computer hides every window until it is back', () => {
  const s = setup();
  s.mode.setOn(true);
  const w = s.made[0];
  w.emit('ready-to-show');
  s.powerMonitor.emit('lock-screen');
  s.powerMonitor.emit('suspend');
  s.powerMonitor.emit('resume');
  assert.deepEqual(w.calls, ['show', 'hide'], 'still locked after resume');
  s.powerMonitor.emit('unlock-screen');
  assert.deepEqual(w.calls, ['show', 'hide', 'show']);
  s.mode.setOn(false);
  assert.equal(s.powerMonitor.listenerCount('lock-screen'), 0, 'listeners go with it');
});

test('pushed above the icons (or under the wallpaper): put back under the icons on the next check', () => {
  const s = setup();
  s.mode.setOn(true);
  const w = s.made[0];
  w.emit('ready-to-show');
  const kids = s.native.wins.get(s.progman).kids;
  kids.splice(kids.indexOf(w.hwnd), 1);
  kids.unshift(w.hwnd);
  s.mode.tick();
  assert.deepEqual(kids, [s.icons, w.hwnd, s.wallpaper]);
  kids.splice(kids.indexOf(w.hwnd), 1);
  kids.push(w.hwnd);
  s.mode.tick();
  assert.deepEqual(kids, [s.icons, w.hwnd, s.wallpaper]);
});

test('Explorer restarts: its windows and ours go; ours come back under the new Progman', () => {
  const s = setup();
  s.mode.setOn(true);
  s.made[0].emit('ready-to-show');
  s.native.remove(s.progman); // takes the icons, the wallpaper and our window with it
  assert.equal(s.made[0].destroyed, true);
  assert.equal(s.mode.state().screens, 0);
  s.mode.tick(); // Explorer not back yet
  assert.equal(s.mode.state().error, NOT_READY_MESSAGE);
  const again = raisedDesktop(s.native);
  s.mode.tick();
  assert.equal(s.made.length, 2, 'opened again');
  assert.equal(s.native.parentOf(s.made[1].hwnd), again.progman);
  assert.deepEqual(s.native.wins.get(again.progman).kids, [again.icons, s.made[1].hwnd, again.wallpaper]);
  assert.deepEqual(s.mode.state(), { on: true, error: '', screens: 1 });
  assert.ok(s.logs.some((m) => /closed by Windows/.test(m)));
});

test('a new host while our window survived: it moves under the new one', () => {
  const s = setup();
  s.mode.setOn(true);
  const w = s.made[0];
  // Explorer swapped the wallpaper WorkerW for a new one; Progman and our window stayed.
  s.native.remove(s.wallpaper);
  const fresh = s.native.add('WorkerW', { parent: s.progman });
  s.mode.tick();
  assert.equal(s.made.length, 1, 'no new window');
  assert.deepEqual(s.native.wins.get(s.progman).kids, [s.icons, w.hwnd, fresh]);
});

test('nowhere to draw: an explanation, and another try a moment later', () => {
  const native = new FakeNative();
  const { made, createWindow } = fakeWindows(native);
  const timers = fakeTimers();
  const mode = new DesktopMode({ native, createWindow, getTargets: () => [target()], timers });
  mode.setOn(true);
  assert.equal(made.length, 0);
  assert.equal(mode.state().error, NOT_READY_MESSAGE);
  assert.equal(timers.pending.length, 1);
  raisedDesktop(native);
  timers.runAll();
  assert.equal(made.length, 1);
  assert.equal(mode.state().error, '');
});

test('a Windows call that fails is logged and tried again, never thrown into the caller', () => {
  const s = setup();
  s.native.findWindow = () => { throw new Error('user32 says no'); };
  assert.doesNotThrow(() => s.mode.setOn(true));
  assert.ok(s.logs.includes('desktop: user32 says no'));
  assert.equal(s.timers.pending.length, 1, 'another try');
});

test('the feed away (no targets yet) keeps the windows; no screens with a look closes them', () => {
  const s = setup();
  s.mode.setOn(true);
  s.setTargets(null);
  s.mode.refresh();
  assert.equal(s.made[0].destroyed, false);
  s.setTargets([]);
  s.mode.refresh();
  assert.equal(s.made[0].destroyed, true);
  assert.equal(s.mode.state().screens, 0);
});

test('a new look loads in place; a moved screen is placed again; a screen gone closes', () => {
  const s = setup({ targets: [target(), target({ monitorId: 'MON2', name: 'Side', url: `${ORIGIN}/views/neon/?monitor=MON2&wallpaper=1` })] });
  s.mode.setOn(true);
  assert.equal(s.made.length, 2);
  const neonUrl = `${ORIGIN}/views/bubbles/?monitor=MON1&wallpaper=1`;
  s.setTargets([target({ url: neonUrl, rect: { x: 10, y: 0, width: 2560, height: 1600 } })]);
  s.native.monitors = [{ ...s.native.monitors[0], bounds: { x: 10, y: 0, width: 2560, height: 1600 } }];
  s.mode.refresh();
  assert.deepEqual(s.made[0].loaded, [target().url, neonUrl]);
  assert.deepEqual(s.native.wins.get(s.made[0].hwnd).rect, { x: 10, y: 0, width: 2560, height: 1600 });
  assert.equal(s.made[1].destroyed, true);
  assert.equal(s.made.length, 2, 'no window opened again');
});

test('a page drawn at the wrong scale (screens at different scales) is zoomed to its screen\'s', async () => {
  const s = setup({ targets: [target({ scaleFactor: 1 })] });
  s.mode.setOn(true);
  const wc = s.made[0].webContents;
  wc.dpr = 1.5; // Chromium took Progman's (the main screen's) scale
  await s.mode.fixScale(s.mode.entries.get('MON1'));
  assert.ok(Math.abs(wc.zoom - 1 / 1.5) < 1e-9);
  await s.mode.fixScale(s.mode.entries.get('MON1'));
  assert.ok(Math.abs(wc.zoom - 1 / 1.5) < 1e-9, 'right now: left alone');
});

test('the power state reaches desktop pages; their webContents are known by screen', () => {
  const s = setup();
  s.mode.setOn(true);
  const wc = s.made[0].webContents;
  s.mode.broadcast('afterglow:power', { onBattery: true });
  assert.deepEqual(wc.sent, [['afterglow:power', { onBattery: true }]]);
  assert.equal(s.mode.monitorIdFor(wc), 'MON1');
  assert.equal(s.mode.monitorIdFor(new FakeWebContents()), null);
});

test('off closes every window and stops the checks; nothing reopens a closed one', () => {
  const s = setup();
  s.mode.setOn(true);
  s.mode.setOn(true); // no second set of windows
  assert.equal(s.made.length, 1);
  s.mode.setOn(false);
  assert.equal(s.made[0].destroyed, true);
  s.mode.tick();
  s.mode.refresh();
  s.timers.runAll();
  assert.equal(s.made.length, 1);
  assert.equal(s.native.redrawn, 0, 'the raised layout repaints by itself');
});

// -- preferences and wiring -----------------------------------------------------------------

test('desktop lyrics are off until turned on, and only a true or false is kept', () => {
  assert.equal(defaultPrefs().desktop_lyrics, false);
  assert.equal(readPrefs({ desktop_app: { desktop_lyrics: true } }).desktop_lyrics, true);
  assert.equal(readPrefs({ desktop_app: { desktop_lyrics: 'yes' } }).desktop_lyrics, false);
  assert.deepEqual(sanitizePrefsPatch({ desktop_lyrics: true }), { desktop_lyrics: true });
  assert.equal(sanitizePrefsPatch({ desktop_lyrics: 1 }), null);
});

test('Home and the tray turn it on and off; it comes back at start when it was on', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(require('../home').ACTIONS.includes('toggleDesktop'));
  assert.match(main, /if \(action === 'toggleDesktop'\) return actions\.toggleDesktop\(\);/);
  assert.match(main, /label: 'Lyrics on the desktop',\s+type: 'checkbox'/);
  assert.match(main, /prefs\.set\(\{ desktop_lyrics: on \}\)/);
  assert.match(main, /if \(desktop && prefs\.get\(\)\.desktop_lyrics\) desktop\.setOn\(true\);/);
  assert.match(main, /if \(desktop\) desktop\.setOn\(false\);/, 'quitting closes the windows');
  const home = fs.readFileSync(path.join(__dirname, '..', 'home', 'renderer', 'home.mjs'), 'utf8');
  assert.match(home, /bridge\.action\("toggleDesktop"\)/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'home', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /id="desktop-btn"[^>]*hidden/);
});

// -- the real bindings ----------------------------------------------------------------------

// A fresh copy of the bindings module each time (it keeps its first answer).
function freshNative() {
  delete require.cache[require.resolve('../lib/desktop-native')];
  return require('../lib/desktop-native');
}

test('the bindings load only on Windows, and a missing koffi just turns the mode off', () => {
  assert.equal(freshNative().load({ platform: 'darwin' }), null);
  const missing = () => { throw new Error('Cannot find module koffi'); };
  assert.equal(freshNative().load({ platform: 'win32', requireFn: missing }), null);
  freshNative();
});

test('Windows: the real bindings read this desktop without changing it', { skip: process.platform !== 'win32' }, () => {
  const native = require('../lib/desktop-native').load();
  assert.ok(native, 'koffi loads');
  const tops = native.topLevelWindows();
  assert.ok(Array.isArray(tops) && tops.every((h) => typeof h === 'bigint'));
  for (const w of native.shownTopLevel().slice(0, 5)) {
    assert.equal(typeof w.className, 'string');
    assert.equal(w.visible, true);
  }
  const progman = native.findWindow('Progman');
  if (!progman) return; // no Explorer (a service session): nothing more to read
  assert.equal(native.className(progman), 'Progman');
  assert.equal(native.isWindow(progman), true);
  assert.ok(native.monitorOf(progman).scaleFactor > 0);
});
