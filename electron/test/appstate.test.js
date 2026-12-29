'use strict';
// Home window vs full screen: startup modes, transitions, Esc ordering (with
// the real view preload in a fake page), close behavior, app preferences.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const appstate = require('../lib/appstate');
const { defaultPrefs, readPrefs, sanitizePrefsPatch, applyPrefsPatch, PrefsStore } = require('../lib/appprefs');
const { screensForHome } = require('../lib/homebridge');
const { Controller } = require('../lib/controller');
const { monitorsMsg, displays } = require('./fixtures');

const ROOT = path.join(__dirname, '..');

test('first-time setup: needed on a fresh install only; never straight to full screen', () => {
  const { setupNeeded, startupMode } = appstate;
  assert.equal(setupNeeded({}), true, 'fresh install');
  assert.equal(setupNeeded({ setupDone: true }), false);
  assert.equal(setupNeeded({ introSeen: true }), false, 'installed before the setup existed');
  assert.deepEqual(startupMode({ setup: true }), { fullScreen: false, showHome: true });
  assert.deepEqual(startupMode({ setup: true, startFullScreen: true }), { fullScreen: false, showHome: true },
    'a development copy (full screen by default) shows the setup first');
  assert.deepEqual(startupMode({ setup: true, launchedAtLogin: true, startFullScreen: true }), { fullScreen: false, showHome: false },
    'at sign-in: quietly in the tray, the setup waits for the next time it is opened');
  assert.deepEqual(startupMode({ setup: true, override: 'fullscreen' }), { fullScreen: true, showHome: false }, 'tests can still force it');
});

test('startupMode: home first, start in full screen, launch at sign-in, overrides', () => {
  const { startupMode } = appstate;
  assert.deepEqual(startupMode({}), { fullScreen: false, showHome: true }, 'fresh install: the home window');
  assert.deepEqual(startupMode({ startFullScreen: true }), { fullScreen: true, showHome: false });
  // Launch at Windows startup: quietly in the tray; full screen only if that setting is on.
  assert.deepEqual(startupMode({ launchedAtLogin: true, startFullScreen: false }), { fullScreen: false, showHome: false });
  assert.deepEqual(startupMode({ launchedAtLogin: true, startFullScreen: true }), { fullScreen: true, showHome: false });
  assert.deepEqual(startupMode({ launchedAtLogin: true, override: 'home' }), { fullScreen: false, showHome: true });
  assert.deepEqual(startupMode({ override: 'fullscreen' }), { fullScreen: true, showHome: false });
  assert.equal(appstate.parseStartOverride('Home'), 'home');
  assert.equal(appstate.parseStartOverride('fullscreen'), 'fullscreen');
  assert.equal(appstate.parseStartOverride('full-screen'), 'fullscreen');
  assert.equal(appstate.parseStartOverride(''), null);
  assert.equal(appstate.parseStartOverride('banana'), null);
  assert.equal(appstate.launchedAtLogin(['electron.exe', 'C:\\repo\\electron', '--launched-at-login']), true);
  assert.equal(appstate.launchedAtLogin(['electron.exe', '.']), false);
  assert.equal(appstate.launchedAtLogin(undefined), false);
  // macOS: login items get no arguments; the app asks wasOpenedAtLogin instead.
  assert.equal(appstate.launchedAtLogin(['Afterglow'], { wasOpenedAtLogin: true }), true);
  assert.equal(appstate.launchedAtLogin(['Afterglow'], { wasOpenedAtLogin: false }), false);
});

test('fullScreenTransition: start, stop, toggle, nothing to show', () => {
  const t = appstate.fullScreenTransition;
  assert.deepEqual(t({ current: false, action: 'start', enabledCount: 3 }), { fullScreen: true, showHome: false, refused: null });
  assert.deepEqual(t({ current: true, action: 'stop', enabledCount: 3 }), { fullScreen: false, showHome: true, refused: null });
  assert.deepEqual(t({ current: false, action: 'toggle', enabledCount: 1 }), { fullScreen: true, showHome: false, refused: null });
  assert.deepEqual(t({ current: true, action: 'toggle', enabledCount: 1 }), { fullScreen: false, showHome: true, refused: null });
  // Every screen off: stay on the home window and say why.
  assert.deepEqual(t({ current: false, action: 'start', enabledCount: 0 }), { fullScreen: false, showHome: true, refused: 'no-screens' });
  // Monitors not known yet (backend still starting): allowed, windows open when they arrive.
  assert.deepEqual(t({ current: false, action: 'start', enabledCount: 0, layoutKnown: false }), { fullScreen: true, showHome: false, refused: null });
  // Stopping always works.
  assert.deepEqual(t({ current: false, action: 'stop', enabledCount: 0 }), { fullScreen: false, showHome: true, refused: null });
});

test('escapeAction: the page keeps an Esc it used, otherwise exit', () => {
  assert.equal(appstate.escapeAction({}), 'exit');
  assert.equal(appstate.escapeAction({ pageOpen: true }), 'page');
  assert.equal(appstate.escapeAction({ defaultPrevented: true }), 'page');
});

test('closeHomeAction: hide to the tray with a one-time notice, or quit', () => {
  assert.deepEqual(appstate.closeHomeAction({}), { action: 'hide', showNotice: true });
  assert.deepEqual(appstate.closeHomeAction({ noticeShown: true }), { action: 'hide', showNotice: false });
  assert.deepEqual(appstate.closeHomeAction({ closeQuits: true }), { action: 'quit', showNotice: false });
});

test('first run: "How it works" open once, closed afterwards', () => {
  assert.equal(appstate.introOpen({ introSeen: false }), true);
  assert.equal(appstate.introOpen({ introSeen: true }), false);
  assert.equal(appstate.introOpen(), true);
});

test('hotkeys: Ctrl+Alt+F added without clashing; the home window lists them', () => {
  const accels = appstate.HOTKEYS.map((h) => h.accel);
  assert.equal(new Set(accels).size, accels.length);
  for (const k of ['Ctrl+Alt+F', 'Ctrl+Alt+S', 'Ctrl+Alt+A', 'Ctrl+Alt+1', 'Ctrl+Alt+2', 'Ctrl+Alt+3', 'Ctrl+Alt+Q', 'Ctrl+Alt+L', 'Ctrl+Alt+T']) assert.ok(accels.includes(k), k);
  assert.equal(appstate.HOTKEYS.find((h) => h.accel === appstate.FLOATING_KEYS.toggle).action, 'toggleFloating');
  assert.equal(appstate.HOTKEYS.find((h) => h.accel === appstate.FLOATING_KEYS.clickThrough).action, 'floatingClickThrough');
  const rows = appstate.hotkeyRows(['Ctrl+Alt+2'], 'win32');
  const keys = rows.map((r) => r.keys);
  assert.deepEqual(keys, ['Ctrl+Alt+F', 'Ctrl+Alt+1 / 2 / 3', 'Ctrl+Alt+A', 'Ctrl+Alt+S', 'Ctrl+Alt+,', 'Ctrl+Alt+.', 'Ctrl+Alt+L', 'Ctrl+Alt+T', 'Ctrl+Alt+Q', 'Esc']);
  assert.equal(rows.find((r) => r.keys.startsWith('Ctrl+Alt+1')).ok, false, 'one of 1/2/3 is taken');
  assert.ok(rows.filter((r) => r.keys !== 'Ctrl+Alt+1 / 2 / 3').every((r) => r.ok));
  for (const want of [/full screen/i, /next look/i, /settings/i, /quit/i]) assert.ok(rows.some((r) => want.test(r.label)), String(want));
});

test('hotkeys on a Mac: shown as Control-Option symbols, same keys registered', () => {
  assert.equal(appstate.keyLabel('Ctrl+Alt+F', 'darwin'), '⌃⌥F');
  assert.equal(appstate.keyLabel('Ctrl+Alt+F', 'win32'), 'Ctrl+Alt+F');
  const rows = appstate.hotkeyRows([], 'darwin');
  assert.deepEqual(rows.map((r) => r.keys), ['⌃⌥F', '⌃⌥1 / 2 / 3', '⌃⌥A', '⌃⌥S', '⌃⌥,', '⌃⌥.', '⌃⌥L', '⌃⌥T', '⌃⌥Q', 'Esc']);
  assert.equal(appstate.hotkeyRows(['Ctrl+Alt+S'], 'darwin').find((r) => r.keys === '⌃⌥S').ok, false);
});

// -- the view preload's Esc handling, in a fake page ------------------------------------

// Runs viewpreload.js against a minimal window/document. `page.open` is what
// document.querySelector finds; page handlers are added like the album view's
// (window keydown listener, bubble phase, added after the preload's).
function fakeView() {
  const sent = [];
  const exposed = {};
  const listeners = [];
  const page = { open: false };
  const window = {
    addEventListener(type, fn, opts) {
      listeners.push({ type, fn, capture: opts === true || Boolean(opts && opts.capture) });
    },
  };
  const document = {
    documentElement: null, // no DOM: the exit control is skipped
    querySelector(sel) {
      assert.match(sel, /aria-hidden="false"/);
      return page.open ? {} : null;
    },
    addEventListener() {},
  };
  const pushes = []; // [channel, handler] the preload listens on
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
    ipcRenderer: {
      send: (ch, arg) => sent.push([ch, arg]),
      on: (ch, fn) => pushes.push([ch, fn]),
    },
  };
  const ctx = vm.createContext({
    require: (m) => {
      assert.equal(m, 'electron');
      return electron;
    },
    window, document, setTimeout, clearTimeout, MutationObserver: class { observe() {} }, console,
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'viewpreload.js'), 'utf8'), ctx);
  const keydown = async (key = 'Escape', mods = {}) => {
    const e = {
      type: 'keydown', key, repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    for (const l of listeners.filter((x) => x.type === 'keydown' && x.capture)) l.fn(e);
    for (const l of listeners.filter((x) => x.type === 'keydown' && !x.capture)) l.fn(e);
    await new Promise((r) => setTimeout(r, 5));
  };
  // The main process pushing the power state (lib/power.js), as the preload would get it.
  const pushPower = (state, ch = 'afterglow:power') => {
    for (const [channel, fn] of pushes.filter(([c]) => c === ch)) fn({}, state);
  };
  return {
    sent, exposed, page, window, keydown, pushes, pushPower,
    escapes: () => sent.filter(([ch]) => ch === 'afterglow:escape').map(([, a]) => a),
  };
}

// What main.js does with each report.
const decide = (reports) => reports.map((r) => appstate.escapeAction(r));

test('Esc on the album view: the first press collapses the expanded cover, the second exits', async () => {
  const v = fakeView();
  // The album view's own handler: Esc collapses the cover (its overlay is aria-hidden="false" while open).
  v.window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') v.page.open = false;
  });
  v.page.open = true; // cover expanded
  await v.keydown();
  assert.equal(v.page.open, false, 'the album view collapsed it');
  await v.keydown();
  assert.deepEqual(decide(v.escapes()), ['page', 'exit']);
});

test('Esc on a view without its own Esc exits at once; modified or other keys do nothing', async () => {
  const v = fakeView();
  await v.keydown('Escape', { shiftKey: true });
  await v.keydown('Escape', { repeat: true });
  await v.keydown('a');
  assert.deepEqual(v.escapes(), []);
  await v.keydown();
  assert.deepEqual(decide(v.escapes()), ['exit']);
});

test('Esc that the page prevents stays with the page', async () => {
  const v = fakeView();
  v.window.addEventListener('keydown', (e) => e.preventDefault());
  await v.keydown();
  assert.deepEqual(decide(v.escapes()), ['page']);
});

test('view preload API: exitFullScreen sends the exit request', () => {
  const v = fakeView();
  assert.equal(v.exposed.afterglow.isDesktopApp, true);
  v.exposed.afterglow.exitFullScreen();
  assert.deepEqual(v.sent.at(-1), ['afterglow:exit-full-screen', undefined]);
});

test('view preload power: asked for as the page loads, because Quality "Auto" needs it at once', () => {
  const v = fakeView();
  assert.deepEqual(v.sent[0], ['afterglow:power-read', undefined], 'the first thing it does');
  assert.deepEqual(v.pushes.map(([ch]) => ch), ['afterglow:power'], 'and it listens for changes');
  assert.equal(v.exposed.afterglow.power.get(), null, 'nothing known yet');
});

test('view preload power: the state the app pushes, and only a real change is announced', () => {
  const v = fakeView();
  // The preload builds these objects in its own context, so compare their contents.
  const plain = (state) => (state ? { ...state } : state);
  const seen = [];
  v.exposed.afterglow.power.onChange((state) => seen.push(plain(state)));

  v.pushPower({ onBattery: true, hot: false });
  assert.deepEqual(plain(v.exposed.afterglow.power.get()), { onBattery: true, hot: false });
  v.pushPower({ onBattery: true, hot: false }); // the same again
  assert.deepEqual(seen, [{ onBattery: true, hot: false }], 'announced once');

  v.pushPower({ onBattery: false, hot: true });
  assert.deepEqual(seen.at(-1), { onBattery: false, hot: true });
  v.pushPower({ onBattery: 'yes', hot: 1 }); // a bad message from a broken sender
  assert.deepEqual(plain(v.exposed.afterglow.power.get()), { onBattery: false, hot: false }, 'only true is true');
  v.pushPower(null); // the app gave up (no powerMonitor)
  assert.equal(v.exposed.afterglow.power.get(), null);
  assert.equal(seen.at(-1), null);
});

test('view preload power: a listener can stop, and a page can read the value it got', () => {
  const v = fakeView();
  const seen = [];
  const off = v.exposed.afterglow.power.onChange((state) => seen.push(state));
  v.pushPower({ onBattery: true, hot: false });
  off();
  v.pushPower({ onBattery: false, hot: false });
  assert.equal(seen.length, 1, 'only the change it was there for');
  assert.equal(v.exposed.afterglow.power.get().onBattery, false);
  assert.equal(typeof v.exposed.afterglow.power.onChange('nope'), 'function', 'a bad listener is ignored, not thrown');
});

test('homeAfterTransition: back home, hidden, or kept open with the lyrics', () => {
  const h = appstate.homeAfterTransition;
  assert.equal(h({ showHome: true }), 'show');
  assert.equal(h({ showHome: true, keepHome: true }), 'show');
  assert.equal(h({ showHome: false }), 'hide', 'the default: the home window hides when the lyrics start');
  assert.equal(h({ showHome: false, keepHome: true }), 'keep');
});

// -- preferences ----------------------------------------------------------------------

test('prefs: defaults, development default, bad values, patches', () => {
  const FL = { open_on_start: false, click_through: false, font_size: 28, opacity: 0.6, positions: {}, last_monitor: null };
  assert.deepEqual(defaultPrefs(), { start_full_screen: false, close_quits: false, intro_seen: false, close_notice_shown: false, setup_done: false, auto_update: true, keep_home_open: false, lock_screen_lyrics: false, desktop_lyrics: false, last_seen_version: null, favourite_views: [], floating_lyrics: FL });
  assert.equal(defaultPrefs({ startFullScreenDefault: true }).start_full_screen, true);
  const d = defaultPrefs({ startFullScreenDefault: true });
  assert.deepEqual(readPrefs({}, d), d);
  assert.deepEqual(readPrefs(null, d), d);
  assert.deepEqual(readPrefs({ desktop_app: 'x' }, d), d);
  assert.deepEqual(readPrefs({ desktop_app: { start_full_screen: false, close_quits: 'yes', intro_seen: true } }, d),
    { start_full_screen: false, close_quits: false, intro_seen: true, close_notice_shown: false, setup_done: false, auto_update: true, keep_home_open: false, lock_screen_lyrics: false, desktop_lyrics: false, last_seen_version: null, favourite_views: [], floating_lyrics: FL });
  assert.equal(readPrefs({ desktop_app: { auto_update: false } }, d).auto_update, false, '"Install updates automatically" turned off');
  assert.equal(readPrefs({ desktop_app: { auto_update: 'no' } }, d).auto_update, true, 'a bad value: on (the default)');
  assert.deepEqual(sanitizePrefsPatch({ auto_update: false }), { auto_update: false });
  assert.equal(readPrefs({ desktop_app: { setup_done: true } }, d).setup_done, true);
  assert.equal(readPrefs({ desktop_app: { keep_home_open: true } }, d).keep_home_open, true);
  assert.equal(readPrefs({ desktop_app: { keep_home_open: 'yes' } }, d).keep_home_open, false);
  assert.deepEqual(sanitizePrefsPatch({ keep_home_open: true }), { keep_home_open: true });
  assert.deepEqual(sanitizePrefsPatch({ close_quits: true, junk: 1, intro_seen: 'y' }), { close_quits: true });
  assert.equal(sanitizePrefsPatch({ junk: true }), null);
  assert.equal(sanitizePrefsPatch([true]), null);
  // floating lyrics: an object, made valid and whole (a bad one: the defaults)
  assert.deepEqual(readPrefs({ desktop_app: { floating_lyrics: { font_size: 40, opacity: 2, click_through: 'yes' } } }, d).floating_lyrics,
    { ...FL, font_size: 40, opacity: 1 });
  assert.deepEqual(readPrefs({ desktop_app: { floating_lyrics: [1] } }, d).floating_lyrics, FL);
  assert.deepEqual(sanitizePrefsPatch({ floating_lyrics: { click_through: true } }), { floating_lyrics: { ...FL, click_through: true } });
  assert.equal(sanitizePrefsPatch({ floating_lyrics: 'x' }), null);
  const data = { port: 8765, desktop_app: { intro_seen: true, future_key: 3 } };
  applyPrefsPatch(data, { close_quits: true });
  assert.deepEqual(data, { port: 8765, desktop_app: { intro_seen: true, future_key: 3, close_quits: true } });
});

test('PrefsStore: keeps the rest of config.json, survives a missing or broken file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-prefs-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ port: 8765, monitors: { A: { view: 'neon' } }, unknown: [1] }));
    const s = new PrefsStore({ path: file });
    assert.deepEqual(s.load(), defaultPrefs());
    assert.equal(await s.set({ start_full_screen: true, nope: 1 }), true);
    assert.equal(s.get().start_full_screen, true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(saved, { port: 8765, monitors: { A: { view: 'neon' } }, unknown: [1], desktop_app: { start_full_screen: true } });
    assert.equal(new PrefsStore({ path: file }).load().start_full_screen, true, 'read back on the next start');
    assert.equal(await s.set({ nope: 1 }), false);

    const missing = new PrefsStore({ path: path.join(dir, 'none', 'state.json'), defaults: defaultPrefs({ startFullScreenDefault: true }) });
    assert.equal(missing.load().start_full_screen, true);
    assert.equal(await missing.set({ intro_seen: true }), false, 'folder missing: not saved, but kept in memory');
    assert.equal(missing.get().intro_seen, true);

    const broken = path.join(dir, 'broken.json');
    fs.writeFileSync(broken, '{nope');
    const logs = [];
    const b = new PrefsStore({ path: broken, log: (m) => logs.push(m) });
    assert.deepEqual(b.load(), defaultPrefs());
    assert.equal(await b.set({ close_quits: true }), false);
    assert.equal(fs.readFileSync(broken, 'utf8'), '{nope', 'a broken config.json is left alone');
    assert.ok(logs.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -- the screens the home window draws ----------------------------------------------------

test('screensForHome: backend monitors with the app\'s own changes, or the displays', async () => {
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(displays());
  assert.deepEqual(screensForHome(c.getLayout(), null), [], 'nothing known yet');
  c.useDefaults();
  const defaults = screensForHome(c.getLayout(), null);
  assert.equal(defaults.length, 3);
  assert.ok(defaults.every((s) => Number.isFinite(s.x) && s.width > 0));
  const msg = monitorsMsg();
  const c2 = new Controller({ persist: 'memory' });
  c2.setDisplays(displays());
  c2.setMonitors(msg);
  await c2.cycleView(3); // portrait: bubbles -> constellation (in memory)
  const shown = screensForHome(c2.getLayout(), msg);
  assert.deepEqual(shown.map((s) => [s.number, s.view, s.active]), [[1, 'album_art', true], [2, 'kinetic', true], [3, 'constellation', true]]);
  const portrait = shown[2];
  assert.equal(portrait.width, 1080);
  assert.equal(portrait.height, 1920);
  await c2.toggleAll();
  assert.ok(screensForHome(c2.getLayout(), msg).every((s) => !s.active));
  assert.deepEqual(screensForHome(null, msg), []);
});

test('screensForHome: each screen carries the display\'s own name and the main screen flag', async () => {
  // main.js wraps Electron's displays as { ...d, physical, electron }; the label is
  // what the user sees in the system's display settings.
  const labelled = displays().map((d) => ({
    ...d,
    electron: { ...d, label: d.primary ? 'DELL U2720Q' : d.id === 2 ? 'Built-in Retina Display' : '  ' },
  }));
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(labelled);
  c.useDefaults();
  const screens = screensForHome(c.getLayout(), null);
  // Numbered left to right: the display at x=-2560 first (fixtures.js).
  assert.deepEqual(screens.map((s) => s.displayName), ['Built-in Retina Display', 'DELL U2720Q', 'Screen 3'], 'a nameless display: "Screen N"');
  assert.deepEqual(screens.map((s) => s.primary), [false, true, false]);
  assert.deepEqual(screens.map((s) => s.name), ['Display 1', 'Display 2', 'Display 3'], 'the backend\'s own name stays as it was');

  // From the backend's `monitors` message: the display's name when one is matched,
  // "Screen N" when not, and the backend's primary flag when no display is known.
  const msg = monitorsMsg();
  const c2 = new Controller({ persist: 'memory' });
  c2.setDisplays([labelled[0]]);
  c2.setMonitors(msg);
  const shown = screensForHome(c2.getLayout(), msg);
  assert.deepEqual(shown.map((s) => s.displayName), ['Screen 1', 'DELL U2720Q', 'Screen 3']);
  assert.deepEqual(shown.map((s) => s.primary), [false, true, false]);

  const c3 = new Controller({ persist: 'memory' });
  c3.setDisplays([]);
  c3.setMonitors(msg);
  const unmatched = screensForHome(c3.getLayout(), msg);
  assert.deepEqual(unmatched.map((s) => s.displayName), ['Screen 1', 'Screen 2', 'Screen 3']);
  assert.deepEqual(unmatched.map((s) => s.primary), [false, true, false], 'the backend\'s primary flag');
  assert.ok(unmatched.every((s) => typeof s.name === 'string' && s.name.length > 0 && s.active === false));
});

test('AG73: unwritable app-data failures produce clear recovery guidance', async () => {
  const { checkConfigDirWritable, describeAppDataError } = require('../lib/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-appdata-'));
  try {
    const goodCfg = path.join(dir, 'Afterglow', 'config.json');
    assert.deepEqual(checkConfigDirWritable(goodCfg), { ok: true });
    assert.deepEqual(fs.readdirSync(path.dirname(goodCfg)), [], 'probe leaves no files behind');

    // A regular file where the folder should be makes mkdir/write fail cleanly.
    const blocker = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const badCfg = path.join(blocker, 'config.json');
    const res = checkConfigDirWritable(badCfg, 'win32');
    assert.equal(res.ok, false);
    assert.match(res.message, /Settings folder .*not writable/i);
    assert.match(res.message, /Controlled Folder Access|AFTERGLOW_CONFIG/);

    const logs = [];
    const savedErrors = [];
    const store = new PrefsStore({
      path: badCfg,
      log: (m) => logs.push(m),
      onSaveError: (msg, err) => savedErrors.push({ msg, err }),
    });
    assert.equal(await store.set({ intro_seen: true }), false);
    assert.equal(store.get().intro_seen, true, 'kept in memory even when save fails');
    assert.ok(store.lastSaveError);
    assert.equal(savedErrors.length, 1);
    assert.match(savedErrors[0].msg, /AFTERGLOW_CONFIG/);
    assert.match(logs[0], /app preferences not saved:/);

    const macMsg = describeAppDataError(badCfg, new Error('EACCES: permission denied'), 'darwin');
    assert.match(macMsg, /Check folder permissions or disk space.*AFTERGLOW_CONFIG/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AG73: the installed app warns about an unwritable settings folder but still starts', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  // Checked once, for the installed app only (a development copy writes the repo).
  assert.match(main, /if \(app\.isPackaged\) \{\s*ensureConfigDir\(CONFIG_PATH\);[^}]*checkConfigDirWritable\(CONFIG_PATH\)/);
  // The warning is shown and the app carries on: settings not being saved must
  // not cost you the lyrics, and a modal error box before any window would.
  assert.equal(/throw new Error\(appDataWarning\)/.test(main), false, 'not fatal');
  assert.match(main, /if \(appDataWarning\) \{[\s\S]*?Afterglow cannot save its settings\.[\s\S]*?still works/);
  // A settings file that fails to save says what to do, once, through the tray.
  assert.match(main, /onSaveError: \(msg\) => \{[\s\S]*?notify\('Afterglow could not save settings', msg\)/);
});
// The app says look and screen, as Home and the website do: never view or monitor in what a
// user reads (the hotkey list, the tray menu, the player bar and the quick panel).
test('what the user reads says look and screen, never view or monitor', () => {
  const said = /\b(views?|monitors?)\b/i;
  for (const row of appstate.hotkeyRows([], 'win32')) assert.doesNotMatch(row.label, said, row.label);
  for (const h of appstate.HOTKEYS) if (h.label) assert.doesNotMatch(h.label, said, h.label);
  const root = path.join(__dirname, '..', '..');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  for (const [, label] of main.matchAll(/label: '([^']+)'/g)) {
    if (label === 'View') continue; // the Mac menu bar's standard View menu
    assert.doesNotMatch(label, said, `tray or menu: ${label}`);
  }
  const shared = ['controlbar.js', 'quickpanel.js'].map((f) => fs.readFileSync(path.join(root, 'web', 'shared', f), 'utf8'));
  for (const js of shared) {
    for (const [, text] of js.matchAll(/(?:title|"aria-label"|label)[:,] ?[`"]([^`"]*)[`"]/g)) {
      assert.doesNotMatch(text, said, text);
    }
  }
});
