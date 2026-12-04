'use strict';
// Floating lyrics: the rules (lib/floating.js) and the window (floating/index.js) with a fake Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const fl = require('../lib/floating');
const { FloatingWindow, CHANNELS, ACTIONS } = require('../floating');
const { defaultPrefs } = require('../lib/appprefs');

const ROOT = path.join(__dirname, '..');

const PRIMARY = { id: 1, primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, workArea: { x: 0, y: 0, width: 2560, height: 1392 } };
const SECOND = { id: 2, primary: false, bounds: { x: 2560, y: 0, width: 2560, height: 1440 }, workArea: { x: 2560, y: 0, width: 2560, height: 1440 } };
const PORTRAIT = { id: 3, primary: false, bounds: { x: -1080, y: -300, width: 1080, height: 1920 }, workArea: { x: -1080, y: -300, width: 1080, height: 1920 } };

// -- rules ------------------------------------------------------------------------------

test('sanitizeFloating: defaults, ranges, bad values', () => {
  assert.deepEqual(fl.sanitizeFloating(null), { open_on_start: false, click_through: false, font_size: 28, opacity: 0.6, positions: {}, last_monitor: null });
  const s = fl.sanitizeFloating({ open_on_start: true, click_through: 1, font_size: 500, opacity: -3, last_monitor: 'nope' });
  assert.equal(s.open_on_start, true);
  assert.equal(s.click_through, false);
  assert.equal(s.font_size, fl.FONT_MAX);
  assert.equal(s.opacity, 0);
  assert.equal(s.last_monitor, null, 'a last monitor with no saved place is dropped');
  assert.equal(fl.sanitizeFloating({ font_size: 3 }).font_size, fl.FONT_MIN);
  assert.equal(fl.sanitizeFloating({ font_size: 'big' }).font_size, 28);
  assert.equal(fl.sanitizeFloating({ opacity: 0.333333 }).opacity, 0.33);
  const p = fl.sanitizeFloating({
    positions: { '2560x1440@0,0': { x: 1, y: 2, width: 300, height: 100 }, '../x': { x: 0, y: 0, width: 9, height: 9 }, '1x1@0,0': { x: 'a' } },
    last_monitor: '2560x1440@0,0',
  });
  assert.deepEqual(p.positions, { '2560x1440@0,0': { x: 1, y: 2, width: 300, height: 100 } });
  assert.equal(p.last_monitor, '2560x1440@0,0');
});

test('every tray choice is a valid value', () => {
  for (const f of fl.FONT_SIZES) assert.equal(fl.sanitizeFloating({ font_size: f.px }).font_size, f.px);
  for (const o of fl.OPACITIES) assert.equal(fl.sanitizeFloating({ opacity: o.value }).opacity, o.value);
  assert.ok(fl.FONT_SIZES.some((f) => f.px === fl.DEFAULTS.font_size), 'the default size is a tray choice');
  assert.ok(fl.OPACITIES.some((o) => o.value === fl.DEFAULTS.opacity), 'the default backing is a tray choice');
});

test('displayKey and displayForBounds', () => {
  assert.equal(fl.displayKey(PRIMARY), '2560x1440@0,0');
  assert.equal(fl.displayKey(PORTRAIT), '1080x1920@-1080,-300');
  assert.equal(fl.displayKey(null), null);
  const all = [PRIMARY, SECOND, PORTRAIT];
  assert.equal(fl.displayForBounds(all, { x: 3000, y: 100, width: 400, height: 100 }), SECOND);
  assert.equal(fl.displayForBounds(all, { x: -900, y: 1200, width: 400, height: 100 }), PORTRAIT);
  assert.equal(fl.displayForBounds(all, { x: 9000, y: 100, width: 400, height: 100 }), SECOND, 'off every screen: the nearest');
  assert.equal(fl.displayForBounds([], { x: 0, y: 0, width: 1, height: 1 }), null);
});

test('placeOnOpen: default on the primary, else the last monitor at its saved place', () => {
  const all = [SECOND, PRIMARY, PORTRAIT];
  const def = fl.placeOnOpen(all, null);
  assert.deepEqual(def, fl.defaultBounds(PRIMARY, 28));
  assert.ok(def.y + def.height <= PRIMARY.workArea.height, 'inside the work area (above the taskbar)');
  assert.equal(def.x + def.width / 2, 1280, 'centred');

  let prefs = fl.rememberBounds(null, all, { x: 3000, y: 200, width: 600, height: 140 });
  assert.equal(prefs.last_monitor, fl.displayKey(SECOND));
  assert.deepEqual(fl.placeOnOpen(all, prefs), { x: 3000, y: 200, width: 600, height: 140 });

  // moved to the portrait screen, then back to the second: each keeps its own place
  prefs = fl.rememberBounds(prefs, all, { x: -1000, y: 1500, width: 500, height: 120 });
  assert.deepEqual(fl.placeOnOpen(all, prefs), { x: -1000, y: 1500, width: 500, height: 120 });
  prefs = fl.rememberBounds({ ...prefs, last_monitor: fl.displayKey(SECOND) }, all, { x: 3000, y: 200, width: 600, height: 140 });
  assert.equal(Object.keys(prefs.positions).length, 2);

  // the last monitor is unplugged: the primary (default place, as nothing was saved there)
  assert.deepEqual(fl.placeOnOpen([PRIMARY], prefs), fl.defaultBounds(PRIMARY, 28));
  assert.equal(fl.placeOnOpen([], prefs), null);
});

test('placeOnOpen keeps a saved place on its screen (the screen got smaller)', () => {
  const prefs = { positions: { '2560x1440@0,0': { x: 2400, y: 1380, width: 900, height: 200 } }, last_monitor: '2560x1440@0,0' };
  const b = fl.placeOnOpen([PRIMARY], prefs);
  assert.ok(b.x + b.width <= 2560 && b.y + b.height <= 1392, JSON.stringify(b));
  assert.equal(b.width, 900);
});

test('rememberBounds keeps at most MAX_POSITIONS monitors, newest last', () => {
  let prefs = null;
  for (let i = 0; i < fl.MAX_POSITIONS + 3; i++) {
    const d = { bounds: { x: i * 2000, y: 0, width: 1920, height: 1080 } };
    prefs = fl.rememberBounds(prefs, [d], { x: i * 2000 + 10, y: 10, width: 300, height: 100 });
  }
  const keys = Object.keys(prefs.positions);
  assert.equal(keys.length, fl.MAX_POSITIONS);
  assert.equal(keys.at(-1), prefs.last_monitor);
  assert.deepEqual(fl.sanitizeFloating(prefs), prefs, 'stays valid');
});

test('drag, resize and text size steps', () => {
  const start = { x: 100, y: 100, width: 500, height: 150 };
  assert.deepEqual(fl.movedBounds(start, { x: 10, y: 10 }, { x: 60, y: -20 }), { x: 150, y: 70, width: 500, height: 150 });
  assert.deepEqual(fl.resizedBounds(start, { x: 10, y: 10 }, { x: 110, y: 60 }), { x: 100, y: 100, width: 600, height: 200 });
  assert.deepEqual(fl.resizedBounds(start, { x: 10, y: 10 }, { x: -900, y: -900 }), { x: 100, y: 100, ...fl.MIN_SIZE });
  assert.equal(fl.stepFont(28, 1), 32);
  assert.equal(fl.stepFont(28, -1), 24);
  assert.equal(fl.stepFont(fl.FONT_MAX, 1), fl.FONT_MAX);
  assert.equal(fl.stepFont(fl.FONT_MIN, -1), fl.FONT_MIN);
});

test('pageState: what the page gets', () => {
  assert.deepEqual(fl.pageState({ click_through: true, font_size: 40 }, { toggle: 'Ctrl+Alt+L', clickThrough: 'Ctrl+Alt+T' }),
    { fontSize: 40, opacity: 0.6, clickThrough: true, keys: { toggle: 'Ctrl+Alt+L', clickThrough: 'Ctrl+Alt+T' } });
});

// -- the window, with a fake Electron ----------------------------------------------------

class FakeWin extends EventEmitter {
  constructor(opts) {
    super();
    FakeWin.all.push(this);
    this.opts = opts;
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
    this.destroyed = false;
    this.ignore = false;
    this.focusable = opts.focusable;
    this.top = null;
    this.loaded = [];
    this.shown = false;
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      send: (ch, data) => this.sent.push([ch, data]),
    });
  }
  isDestroyed() { return this.destroyed; }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('closed'); } }
  setAlwaysOnTop(on, level) { this.top = on ? level : null; }
  setVisibleOnAllWorkspaces() {}
  setIgnoreMouseEvents(on) { this.ignore = on; }
  setFocusable(on) { this.focusable = on; }
  isFocused() { return false; }
  isVisible() { return this.shown; }
  blur() {}
  showInactive() { this.shown = true; }
  loadURL(u) { this.loaded.push(u); return Promise.resolve(); }
  getBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; this.emit('moved'); }
  setPosition(x, y) { this.bounds = { ...this.bounds, x, y }; this.emit('moved'); }
}
FakeWin.all = [];

function fakePrefs(initial) {
  let p = { ...defaultPrefs(), ...(initial || {}) };
  const sets = [];
  return { sets, get: () => ({ ...p }), set: (patch) => { sets.push(patch); p = { ...p, ...patch }; return Promise.resolve(true); } };
}

function setup(initial) {
  FakeWin.all = [];
  const ipcMain = new EventEmitter();
  const cursor = { x: 500, y: 500 };
  const screen = { getPrimaryDisplay: () => PRIMARY, getAllDisplays: () => [PRIMARY, SECOND], getCursorScreenPoint: () => ({ ...cursor }) };
  const prefs = fakePrefs(initial);
  let changes = 0;
  const w = new FloatingWindow({
    url: 'http://127.0.0.1:8901/views/floating/', prefs, screen, BrowserWindow: FakeWin, ipcMain,
    hotkeys: { toggle: 'Ctrl+Alt+L', clickThrough: 'Ctrl+Alt+T' }, onChange: () => changes++, platform: 'win32',
  });
  w.start();
  const fromPage = (channel, msg, url = 'http://127.0.0.1:8901/views/floating/') => {
    const win = FakeWin.all.at(-1);
    ipcMain.emit(channel, { sender: win.webContents, senderFrame: { url } }, msg);
  };
  return { w, ipcMain, prefs, cursor, fromPage, changes: () => changes };
}

test('window: see-through, on top, never in the taskbar, never steals focus', () => {
  const { w, changes } = setup();
  assert.equal(w.isOpen(), false);
  w.open();
  const win = FakeWin.all[0];
  assert.equal(w.isOpen(), true);
  assert.equal(win.opts.transparent, true);
  assert.equal(win.opts.frame, false);
  assert.equal(win.opts.skipTaskbar, true);
  assert.equal(win.opts.alwaysOnTop, true);
  assert.equal(win.top, 'screen-saver');
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.backgroundThrottling, true, 'hidden: the page pauses');
  assert.deepEqual(win.loaded, ['http://127.0.0.1:8901/views/floating/']);
  assert.deepEqual(win.bounds, fl.defaultBounds(PRIMARY, 28));
  win.emit('ready-to-show');
  assert.equal(win.shown, true);
  assert.ok(changes() >= 1);
  w.open(); // already open: no second window
  assert.equal(FakeWin.all.length, 1);
  w.toggle();
  assert.equal(w.isOpen(), false);
  assert.equal(win.destroyed, true, 'closing ends the page (nothing keeps running)');
  w.toggle();
  assert.equal(FakeWin.all.length, 2);
});

test('click-through: remembered, applied on open, turned off from outside the window', () => {
  const { w, prefs } = setup();
  w.open();
  const win = FakeWin.all[0];
  w.toggleClickThrough();
  assert.equal(win.ignore, true);
  assert.equal(win.focusable, false);
  assert.equal(prefs.get().floating_lyrics.click_through, true);
  assert.deepEqual(win.sent.at(-1), [CHANNELS.state, { fontSize: 28, opacity: 0.6, clickThrough: true, keys: { toggle: 'Ctrl+Alt+L', clickThrough: 'Ctrl+Alt+T' } }]);
  w.close();
  w.open();
  const again = FakeWin.all[1];
  assert.equal(again.ignore, true, 'still click-through after reopening');
  assert.equal(again.opts.focusable, false);
  w.toggleClickThrough(); // the hotkey / tray: the way out
  assert.equal(again.ignore, false);
  assert.equal(again.focusable, true);
  assert.equal(w.state().clickThrough, false);
  // turned on while the window is closed: it opens, so the setting is never hidden
  w.close();
  w.toggleClickThrough();
  assert.equal(w.state().clickThrough, true);
  assert.equal(w.isOpen(), true);
  assert.equal(FakeWin.all.at(-1).ignore, true);
  // turned off while closed: only the setting changes
  w.close();
  w.toggleClickThrough();
  assert.equal(w.state().clickThrough, false);
  assert.equal(w.isOpen(), false);
});

test('page actions: only from its own page; text size, close', () => {
  const { w, prefs, fromPage } = setup();
  w.open();
  fromPage(CHANNELS.action, { action: 'fontBigger' });
  assert.equal(prefs.get().floating_lyrics.font_size, 32);
  fromPage(CHANNELS.action, { action: 'fontBigger' }, 'https://example.com/');
  assert.equal(prefs.get().floating_lyrics.font_size, 32, 'another origin is ignored');
  fromPage(CHANNELS.action, { action: 'quitEverything' });
  fromPage(CHANNELS.action, { action: 'fontSmaller' });
  assert.equal(prefs.get().floating_lyrics.font_size, 28);
  fromPage(CHANNELS.ready);
  assert.equal(FakeWin.all[0].sent.at(-1)[0], CHANNELS.state, 'the page gets its state when it loads');
  fromPage(CHANNELS.action, { action: 'clickThrough' });
  assert.equal(prefs.get().floating_lyrics.click_through, true, 'the window button turns it on (only on)');
  fromPage(CHANNELS.action, { action: 'close' });
  assert.equal(w.isOpen(), false);
  assert.deepEqual([...ACTIONS].sort(), ['clickThrough', 'close', 'dragEnd', 'dragStart', 'fontBigger', 'fontSmaller', 'resizeEnd', 'resizeStart']);
});

test('drag follows the cursor and the new place is saved per monitor', async () => {
  const { w, prefs, cursor, fromPage } = setup();
  w.open();
  const win = FakeWin.all[0];
  const start = win.getBounds();
  fromPage(CHANNELS.action, { action: 'dragStart' });
  cursor.x += 2800; // onto the second monitor
  cursor.y -= 400;
  await new Promise((r) => setTimeout(r, 60));
  fromPage(CHANNELS.action, { action: 'dragEnd' });
  assert.deepEqual(win.getBounds(), { ...start, x: start.x + 2800, y: start.y - 400 }, 'the size is kept across monitors');
  assert.equal(win.sent.at(-1)[0], CHANNELS.state, 'the page hears the drag ended');
  w.close(); // saves at once
  const saved = prefs.get().floating_lyrics;
  assert.equal(saved.last_monitor, fl.displayKey(SECOND));
  assert.deepEqual(saved.positions[fl.displayKey(SECOND)], win.getBounds());
  w.open();
  assert.deepEqual(FakeWin.all[1].getBounds(), win.getBounds(), 'opens where it was');
});

test('closing mid-drag keeps the place it got to; a retried load still shows the window', async () => {
  const { w, prefs, cursor, fromPage } = setup();
  w.open();
  const win = FakeWin.all[0];
  win.webContents.emit('did-finish-load');
  assert.equal(win.shown, true);
  fromPage(CHANNELS.action, { action: 'dragStart' });
  cursor.x += 50;
  await new Promise((r) => setTimeout(r, 60));
  w.close();
  assert.equal(w.follow, null);
  assert.equal(prefs.get().floating_lyrics.positions[fl.displayKey(PRIMARY)].x, win.getBounds().x);
});

test('a move just before Windows closes the window (not our close) is still saved', async () => {
  const { w, prefs, cursor, fromPage } = setup();
  w.open();
  const win = FakeWin.all[0];
  fromPage(CHANNELS.action, { action: 'dragStart' });
  cursor.x += 120;
  await new Promise((r) => setTimeout(r, 60));
  fromPage(CHANNELS.action, { action: 'dragEnd' }); // the save waits a moment
  const moved = win.getBounds();
  win.emit('close');  // e.g. Alt+F4 or Windows shutting down: 'close', then the window is gone
  win.destroy();
  assert.equal(w.isOpen(), false);
  assert.deepEqual(prefs.get().floating_lyrics.positions[fl.displayKey(PRIMARY)], moved);
});

test('resize from the grip; not while click-through', async () => {
  const { w, cursor, fromPage } = setup();
  w.open();
  const win = FakeWin.all[0];
  const start = win.getBounds();
  fromPage(CHANNELS.action, { action: 'resizeStart' });
  cursor.x += 100;
  cursor.y += 50;
  await new Promise((r) => setTimeout(r, 60));
  fromPage(CHANNELS.action, { action: 'resizeEnd' });
  assert.deepEqual(win.getBounds(), { ...start, width: start.width + 100, height: start.height + 50 });
  w.setClickThrough(true);
  fromPage(CHANNELS.action, { action: 'dragStart' });
  assert.equal(w.follow, null);
  w.stop();
});

test('settings from the tray: size, backing, open on start, reset place', () => {
  const { w, prefs } = setup({ floating_lyrics: { positions: { '2560x1440@2560,0': { x: 3000, y: 10, width: 400, height: 100 } }, last_monitor: '2560x1440@2560,0' } });
  w.open();
  assert.deepEqual(FakeWin.all[0].getBounds(), { x: 3000, y: 10, width: 400, height: 100 });
  w.setFontSize(52);
  w.setOpacity(0);
  w.setOpenOnStart(true);
  assert.deepEqual(w.state(), { open: true, clickThrough: false, fontSize: 52, opacity: 0, openOnStart: true });
  w.resetPosition();
  assert.deepEqual(prefs.get().floating_lyrics.positions, {});
  assert.deepEqual(FakeWin.all[0].getBounds(), fl.defaultBounds(PRIMARY, 52));
});

test('open on start: opens once per run, also when first-time setup ends', () => {
  const { w } = setup({ floating_lyrics: { open_on_start: true } });
  w.openOnStart();
  assert.equal(w.isOpen(), true);
  w.close();
  w.openOnStart(); // e.g. "Run setup again" finished later: the window you closed stays closed
  assert.equal(w.isOpen(), false);
  const off = setup({ floating_lyrics: { open_on_start: false } }).w;
  off.openOnStart();
  assert.equal(off.isOpen(), false);
});

test('main.js: the floating window opens on start after the first-time setup too', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const finish = main.slice(main.indexOf('finishSetup:'), main.indexOf('setupPref:'));
  assert.match(finish, /floating\.openOnStart\(\)/, 'finishing setup opens it when set to');
  assert.match(main, /if \(!setupOpen && floating\) floating\.openOnStart\(\)/);
});

// -- wiring ------------------------------------------------------------------------------

test('main.js: tray, hotkeys, home window and the tray panel reach the floating window', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /toggleFloating: \(\) => actions\.toggleFloating\(\)/);
  assert.match(main, /floatingClickThrough: \(\) => actions\.toggleFloatingClickThrough\(\)/);
  assert.match(main, /label: 'Floating lyrics'/);
  assert.match(main, /if \(action === 'toggleFloating'\) return actions\.toggleFloating\(\);[\s\S]*if \(action === 'toggleFloating'\) return actions\.toggleFloating\(\);/, 'home and flyout');
  assert.match(main, /floating\.stop\(\)/);
  assert.ok(require('../home').ACTIONS.includes('toggleFloating'));
  const home = fs.readFileSync(path.join(ROOT, 'home', 'renderer', 'index.html'), 'utf8');
  assert.match(home, /id="floating-btn"/);
  const flyout = fs.readFileSync(path.join(ROOT, 'flyout', 'renderer', 'index.html'), 'utf8');
  assert.match(flyout, /id="floating"/);
  const preload = fs.readFileSync(path.join(ROOT, 'floating', 'preload.js'), 'utf8');
  for (const ch of Object.values(CHANNELS)) assert.ok(preload.includes(`'${ch}'`), ch);
});
