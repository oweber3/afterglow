'use strict';
// Settings window: main-process helpers, IPC shapes, controller and feed additions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  CHANNELS, FORWARD_TYPES, snapshotMessage, connectionMessage, setSettingsMessage, layoutChanges,
  monitorsForWindow, centredBounds, settingsSize, loginItemSpec, senderAllowed, loopbackOrigin,
} = require('../lib/settingsbridge');
const { Controller } = require('../lib/controller');
const { FeedClient } = require('../lib/feed');
const { monitorsMsg, displays } = require('./fixtures');

const ROOT = path.join(__dirname, '..');
const loadModel = () => import(pathToFileURL(path.join(ROOT, 'settings', 'renderer', 'model.mjs')).href);

test('preload scripts use the same channel names as the main process', () => {
  const settingsPreload = fs.readFileSync(path.join(ROOT, 'settings', 'preload.js'), 'utf8');
  for (const ch of [CHANNELS.ready, CHANNELS.msg, CHANNELS.set, CHANNELS.loginItem, CHANNELS.appPrefs, CHANNELS.updates]) {
    assert.ok(settingsPreload.includes(`'${ch}'`), `settings/preload.js uses ${ch}`);
  }
  const viewPreload = fs.readFileSync(path.join(ROOT, 'viewpreload.js'), 'utf8');
  for (const ch of [CHANNELS.openSettings, CHANNELS.cycleView, CHANNELS.exitFullScreen, CHANNELS.escape, CHANNELS.viewReady]) {
    assert.ok(viewPreload.includes(`'${ch}'`), `viewpreload.js uses ${ch}`);
  }
  const homePreload = fs.readFileSync(path.join(ROOT, 'home', 'preload.js'), 'utf8');
  for (const ch of [CHANNELS.homeReady, CHANNELS.homeMsg, CHANNELS.homeAction]) {
    assert.ok(homePreload.includes(`'${ch}'`), `home/preload.js uses ${ch}`);
  }
});

// The object passed to exposeInMainWorld(name, {...}): its top-level keys.
function exposedKeys(src, name) {
  const start = src.indexOf(`exposeInMainWorld('${name}', {`);
  assert.ok(start >= 0);
  const body = src.slice(start, src.indexOf('\n});', start));
  return [...body.matchAll(/^ {2}(\w+)[(:]/gm)].map((m) => m[1]).sort();
}

test('view preload exposes only the view controls, the app flag and the power state', () => {
  const src = fs.readFileSync(path.join(ROOT, 'viewpreload.js'), 'utf8');
  assert.equal((src.match(/exposeInMainWorld\(/g) || []).length, 1);
  assert.deepEqual(exposedKeys(src, 'afterglow'), ['cycleView', 'exitFullScreen', 'isDesktopApp', 'openSettings', 'power']);
  assert.ok(!/require\((?!'electron')/.test(src), 'requires nothing but electron');
});

test('home preload exposes only onMessage, ready and action', () => {
  const src = fs.readFileSync(path.join(ROOT, 'home', 'preload.js'), 'utf8');
  assert.equal((src.match(/exposeInMainWorld\(/g) || []).length, 1);
  assert.deepEqual(exposedKeys(src, 'afterglowHome'), ['action', 'onMessage', 'ready']);
  assert.ok(!/require\((?!'electron')/.test(src), 'requires nothing but electron');
});

test('message shapes', async () => {
  const { sanitizePatch } = await loadModel();
  assert.deepEqual(connectionMessage(1), { type: 'connection', connected: true });
  const snap = snapshotMessage({ settings: { type: 'settings' }, connected: true, loginItem: { supported: false } });
  assert.deepEqual(Object.keys(snap).sort(), ['appPrefs', 'connected', 'loginItem', 'mock', 'monitors', 'previewOrigin', 'settings', 'status', 'track', 'type', 'updates']);
  assert.equal(snap.previewOrigin, null);
  // the live previews load from the backend's own origin: http on this computer only
  assert.equal(snapshotMessage({ previewOrigin: 'http://127.0.0.1:8945' }).previewOrigin, 'http://127.0.0.1:8945');
  assert.equal(snapshotMessage({ previewOrigin: 'http://127.0.0.1:8945/x' }).previewOrigin, 'http://127.0.0.1:8945');
  for (const bad of ['https://example.com', 'http://192.168.1.2:8765', 'file:///C:/x', 'javascript:alert(1)', 42]) {
    assert.equal(loopbackOrigin(bad), null, String(bad));
  }
  assert.equal(snap.appPrefs, null);
  assert.equal(snap.updates, null);
  assert.equal(snap.type, 'snapshot');
  assert.equal(snap.monitors, null);
  assert.deepEqual(FORWARD_TYPES, ['settings', 'monitors', 'status', 'track']);

  assert.deepEqual(setSettingsMessage({ glow_style: 'pulse', glow_border_px: 12 }, sanitizePatch),
    { v: 1, type: 'set_settings', settings: { glow_style: 'pulse' } });
  assert.equal(setSettingsMessage({ glow_border_px: 12 }, sanitizePatch), null);
  assert.deepEqual(setSettingsMessage({ lyrics_text_scale: 1.25, accent_color: '#336699', bubbles_place_card: false, glow_border_px: 12 }, sanitizePatch),
    { v: 1, type: 'set_settings', settings: { lyrics_text_scale: 1.25, accent_color: '#336699', bubbles_place_card: false } });
  assert.equal(setSettingsMessage({ lyrics_text_scale: 2, accent_color: 'blue', bubbles_place_card: 'x' }, sanitizePatch), null);
  assert.equal(setSettingsMessage('junk', sanitizePatch), null);
});

test('layoutChanges picks out the master switch and views', () => {
  assert.deepEqual(layoutChanges({ glow_enabled: true }), { views: [] });
  assert.deepEqual(layoutChanges({ all_monitors_enabled: false, monitors: { A: { view: 'neon', enabled: true }, B: { enabled: false } } }),
    { allEnabled: false, views: [['A', 'neon']] });
  assert.deepEqual(layoutChanges(null), { views: [] });
});

test('monitorsForWindow shows the app\'s own layout (in-memory hotkey changes)', async () => {
  const c = new Controller({ persist: 'memory' });
  c.setDisplays(displays());
  const msg = monitorsMsg();
  c.setMonitors(msg);
  await c.cycleView(3); // portrait: bubbles -> constellation, in memory only
  await c.toggleAll();
  const shown = monitorsForWindow(msg, c.getLayout());
  assert.equal(shown.all_enabled, false);
  const portrait = shown.monitors.find((m) => m.id === 'AUS2489-401af5');
  assert.equal(portrait.view, 'constellation');
  assert.equal(portrait.active, false);
  assert.equal(msg.monitors.find((m) => m.id === 'AUS2489-401af5').view, 'bubbles', 'input not changed');
  assert.equal(monitorsForWindow(null, c.getLayout()), null);
  assert.equal(monitorsForWindow(msg, { source: 'defaults', entries: [] }), msg);
});

test('Controller.noteSent: shows the change at once and replaces an in-memory hotkey change', async () => {
  let now = 1000;
  const c = new Controller({ persist: 'memory', now: () => now, confirmMs: 8000 });
  c.setDisplays(displays());
  c.setMonitors(monitorsMsg());
  await c.cycleView(3); // memory override: constellation (forever)
  const view = () => c.getLayout().entries.find((e) => e.id === 'AUS2489-401af5').view;
  assert.equal(view(), 'constellation');

  c.noteSent({ views: [['AUS2489-401af5', 'neon']], allEnabled: true });
  assert.equal(view(), 'neon');
  // The mock confirms: the override is dropped and the mock's state shows.
  const confirmed = monitorsMsg();
  confirmed.monitors.find((m) => m.id === 'AUS2489-401af5').view = 'neon';
  c.setMonitors(confirmed);
  assert.equal(view(), 'neon');
  assert.equal(c.overrides.views.size, 0);
  assert.equal(c.overrides.allEnabled, null);

  // Never confirmed: back to the backend's word after confirmMs.
  c.noteSent({ views: [['AUS2489-401af5', 'ribbon']] });
  assert.equal(view(), 'ribbon');
  now += 9000;
  c.recompute();
  assert.equal(view(), 'neon');

  // Unknown views are ignored.
  c.noteSent({ views: [['AUS2489-401af5', '../x']] });
  assert.equal(view(), 'neon');
});

test('settingsSize grows with the screen, within limits', () => {
  assert.deepEqual(settingsSize({ width: 2560, height: 1382 }), { width: 1638, height: 1106 });
  assert.deepEqual(settingsSize({ width: 1920, height: 1040 }), { width: 1229, height: 832 });
  assert.deepEqual(settingsSize({ width: 1366, height: 728 }), { width: 1120, height: 820 });
  assert.deepEqual(settingsSize({ width: 3840, height: 2100 }), { width: 1680, height: 1120 });
  assert.deepEqual(settingsSize(null), { width: 1120, height: 820 });
});

test('centredBounds centres on the work area and never exceeds it', () => {
  assert.deepEqual(centredBounds({ x: 0, y: 0, width: 2560, height: 1400 }), { x: 820, y: 360, width: 920, height: 680 });
  assert.deepEqual(centredBounds({ x: -2560, y: 0, width: 2560, height: 1400 }), { x: -1740, y: 360, width: 920, height: 680 });
  assert.deepEqual(centredBounds({ x: 2560, y: 92, width: 800, height: 600 }), { x: 2560, y: 92, width: 800, height: 600 });
});

test('loginItemSpec on a Mac: only the packaged app, no arguments, Mac wording', () => {
  const base = { platform: 'darwin', execPath: '/Applications/Afterglow.app/Contents/MacOS/Afterglow', appPath: '/repo/electron' };
  const packaged = loginItemSpec({ ...base, isPackaged: true, mock: false });
  assert.equal(packaged.supported, true);
  assert.deepEqual(packaged.args, []);
  assert.equal(packaged.label, 'Open at login');
  assert.match(packaged.note, /menu bar/);
  const dev = loginItemSpec({ ...base, isPackaged: false, mock: false });
  assert.equal(dev.supported, false); // it would register bare Electron, not this app
  assert.match(dev.note, /installed app/);
  assert.equal(loginItemSpec({ ...base, isPackaged: true, mock: true }).supported, false);
});

test('loginItemSpec: packaged, development, mock, other platforms', () => {
  const base = { platform: 'win32', execPath: 'C:\\x\\electron.exe', appPath: 'C:\\repo\\electron' };
  const packaged = loginItemSpec({ ...base, isPackaged: true, mock: false });
  assert.equal(packaged.supported, true);
  assert.equal(packaged.path, 'C:\\x\\electron.exe');
  assert.deepEqual(packaged.args, ['--launched-at-login'], 'starts quietly in the tray');
  assert.deepEqual(packaged.legacyArgs, [], 'what earlier versions registered');
  const dev = loginItemSpec({ ...base, isPackaged: false, mock: false });
  assert.equal(dev.supported, true);
  assert.deepEqual(dev.args, ['C:\\repo\\electron', '--launched-at-login']);
  assert.deepEqual(dev.legacyArgs, ['C:\\repo\\electron']);
  assert.ok(!dev.args.includes('--mock'));
  assert.match(dev.note, /Development/);
  assert.equal(loginItemSpec({ ...base, isPackaged: false, mock: true }).supported, false);
  assert.equal(loginItemSpec({ ...base, platform: 'linux', isPackaged: true, mock: false }).supported, false);
});

test('senderAllowed: backend origin or our own file, nothing else', () => {
  const opts = { origins: ['http://127.0.0.1:8809'], files: ['file:///C:/app/settings/renderer/index.html'] };
  assert.equal(senderAllowed('http://127.0.0.1:8809/views/kinetic/', opts), true);
  assert.equal(senderAllowed('http://127.0.0.1:8810/views/kinetic/', opts), false);
  assert.equal(senderAllowed('https://example.com/', opts), false);
  assert.equal(senderAllowed('file:///C:/app/settings/renderer/index.html?x', opts), true);
  assert.equal(senderAllowed('file:///C:/other.html', opts), false);
  assert.equal(senderAllowed(undefined, opts), false);
});

test('FeedClient.send: only while open', () => {
  const sent = [];
  class FakeWS {
    constructor() {
      this.readyState = 0;
      FakeWS.last = this;
    }
    send(s) {
      sent.push(JSON.parse(s));
    }
    close() {}
  }
  const feed = new FeedClient('ws://x/ws', { WebSocketImpl: FakeWS });
  assert.equal(feed.send({ type: 'x' }), false);
  feed.start();
  assert.equal(feed.connected, false);
  assert.equal(feed.send({ type: 'x' }), false);
  FakeWS.last.readyState = 1;
  FakeWS.last.onopen();
  assert.equal(feed.connected, true);
  assert.equal(feed.send({ v: 1, type: 'set_settings', settings: { glow_enabled: false } }), true);
  assert.deepEqual(sent, [{ v: 1, type: 'set_settings', settings: { glow_enabled: false } }]);
  feed.stop();
  assert.equal(feed.send({ type: 'x' }), false);
});

test('settings window: only a reload of the page itself stops the messages, not a preview iframe loading', () => {
  const { mainFrameReload } = require('../settings');
  assert.equal(mainFrameReload({ isMainFrame: true, isSameDocument: false }), true, 'the page reloads');
  assert.equal(mainFrameReload({ isMainFrame: false, isSameDocument: false }), false, 'a preview iframe loads');
  assert.equal(mainFrameReload({ isMainFrame: true, isSameDocument: true }), false, 'a #hash change');
  assert.equal(mainFrameReload({}, false, true), true, 'older Electron: separate arguments');
  assert.equal(mainFrameReload({}, false, false), false);
  const src = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.ok(!src.includes("'did-start-loading'"), 'did-start-loading also fires for iframes');
  assert.match(src, /previewOrigin: this\.httpOrigin/);
});

test('settings page: the previews may load from the backend on this computer only', () => {
  const html = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'index.html'), 'utf8');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /frame-src http:\/\/127\.0\.0\.1:\*;/);
  assert.match(csp, /connect-src http:\/\/127\.0\.0\.1:\*$/);
  const js = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'settings.mjs'), 'utf8');
  assert.match(js, /setAttribute\("sandbox", "allow-scripts allow-same-origin"\)/, 'previews cannot open windows or navigate the page');
  assert.match(js, /e\.origin !== server\.previewOrigin/, 'messages from previews are checked');
});

// One top bar: the window has no native title bar; the page's header is it (drag region, room for the
// system buttons), with the real logo instead of the old CSS ball.
test('settings window draws its own title bar with the logo', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'settings', f), 'utf8');
  const js = read('index.js');
  assert.match(js, /titleBarStyle: 'hidden'/);
  assert.match(js, /titleBarOverlay/);
  const css = read('renderer/settings.css');
  assert.match(css, /\.titlebar \{[^}]*app-region: drag/s);
  assert.match(css, /@media \(max-width: 900px\) \{\s*\.titlebar \{ padding: 0 146px/);
  const html = read('renderer/index.html');
  assert.match(html, /id="logo"/);
  assert.doesNotMatch(html, /class="sun"/);
});

test('preview snapshots: odd sizes or no URL are refused before any window is made', async () => {
  const { PreviewSnapshot } = require('../settings/snapshot');
  const snaps = new PreviewSnapshot();
  const url = 'http://127.0.0.1:8962/views/kinetic/?demo=1&still=1';
  for (const [u, width, height] of [[null, 320, 180], [url, 0, 180], [url, 320.5, 180], [url, 5000, 100], [url, 2000, 1500], [url, -1, -1]]) {
    assert.equal(await snaps.capture(u, { width, height, settings: {}, clear: false }), null);
  }
  assert.equal(snaps.win, null);
  snaps.stop();
});

test('settings window: previews pause when the window is hidden, minimised or not focused', () => {
  const src = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  for (const ev of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore']) assert.ok(src.includes(`'${ev}'`), ev);
  const page = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'settings.mjs'), 'utf8');
  assert.match(page, /PREVIEW_FPS = 30\b/, 'the live preview is capped at 30 fps');
  assert.match(page, /liveSlot\?\.unload\(\)/, 'one live preview at a time');
});

// The setup's preferences step sets the same app prefs as the General page's switches: an
// open Settings window has to follow, or it shows the value the setup just replaced.
test('the setup’s preference switches reach a settings window that is already open', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const setupPref = main.slice(main.indexOf('setupPref: async (arg) => {'), main.indexOf('// "Run setup again"'));
  assert.match(setupPref, /await prefs\.set\(change\.prefs\);/, 'the prefs still save');
  assert.match(setupPref, /settings\.send\(\{ type: 'app_prefs', prefs: prefs\.get\(\) \}\)/, 'and the open window hears about it');
  assert.match(setupPref, /if \(settings\) settings\.setLoginItem\(change\.login\)/, 'the login item was already pushed');
  const page = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'settings.mjs'), 'utf8');
  assert.match(page, /case "app_prefs": server\.appPrefs = msg\.prefs \|\| null; if \(page === "general"\) scheduleRender\(\);/, 'the General page redraws from it');
  assert.match(page, /page === "general" \? \[server\.loginItem, server\.appPrefs, server\.updates\]/, 'and a change is not skipped as unchanged');
});

// AG23: the page owns Escape while ready and responsive (closing an open dropdown first, or asking
// main to close when nothing is open); main closes on Escape itself only when the page is not ready
// or is unresponsive, with no sequence numbers or reply timer.
test('settings window: mainClosesOnEscape decision', () => {
  const { mainClosesOnEscape } = require('../settings');
  assert.equal(mainClosesOnEscape({ pageReady: false, rendererHung: false }), true, 'not ready yet: main closes');
  assert.equal(mainClosesOnEscape({ pageReady: false, rendererHung: true }), true, 'not ready & unresponsive: main closes');
  assert.equal(mainClosesOnEscape({ pageReady: true, rendererHung: true }), true, 'unresponsive: main closes');
  assert.equal(mainClosesOnEscape({ pageReady: true, rendererHung: false }), false, 'ready and responsive: page owns Esc');
  assert.equal(mainClosesOnEscape({}), true);

  const src = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.doesNotMatch(src, /ESCAPE_GRACE_MS|escapeSeq|escapeWait|waitForEscapeReply|escapeReply|escape_press/,
    'no sequence numbers or reply watchdog timer remain');
  const preload = fs.readFileSync(path.join(ROOT, 'settings', 'preload.js'), 'utf8');
  assert.match(preload, /escape\(\) \{\s*ipcRenderer\.send\('settings:escape'\);/, 'the bridge sends settings:escape with no sequence');
  assert.match(preload, /escapeHandled\(\) \{\s*ipcRenderer\.send\('settings:escape-handled'\);/, 'and settings:escape-handled for an Esc the page used itself');
});

// Harness that loads SettingsWindow against a fake Electron (BrowserWindow, ipcMain, app, screen)
// so we can drive real before-input-event, unresponsive/responsive, reload, crash and IPC flows.
function createFakeSettingsEnv() {
  const { EventEmitter } = require('node:events');
  const Module = require('node:module');

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this.mainFrame = { url: 'file:///settings/index.html' };
      this.openHandler = null;
    }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    send(ch, msg) { this.sent.push({ ch, msg }); }
  }

  class FakeWin extends EventEmitter {
    static all = [];
    constructor(opts) {
      super();
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this.destroyed = false;
      this.closed = 0;
      this.loaded = [];
      FakeWin.all.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    isVisible() { return true; }
    isFocused() { return true; }
    setMenu() {}
    setBounds() {}
    show() {}
    focus() {}
    loadFile(p) { this.loaded.push(p); return Promise.resolve(); }
    close() {
      if (this.destroyed) return;
      this.closed += 1;
      this.destroyed = true;
      this.emit('closed');
    }
    destroy() { this.destroyed = true; }
  }

  const handlers = new Map();
  const listeners = new Map();
  const opened = []; // every path the page asked the main process to open (shell.openPath)
  const fakeElectron = {
    BrowserWindow: FakeWin,
    shell: {
      openPath: async (file) => {
        opened.push(file);
        return fs.existsSync(file) ? '' : 'The file could not be found.';
      },
      openExternal: async () => true,
    },
    screen: {
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    },
    app: {
      isPackaged: false,
      getAppPath: () => ROOT,
      getPath: () => ROOT,
      getVersion: () => '0.1.0',
      getLoginItemSettings: () => ({ openAtLogin: false }),
    },
    ipcMain: {
      on(ch, fn) {
        if (!listeners.has(ch)) listeners.set(ch, new Set());
        listeners.get(ch).add(fn);
      },
      removeListener(ch, fn) { listeners.get(ch)?.delete(fn); },
      handle(ch, fn) { handlers.set(ch, fn); },
      removeHandler(ch) { handlers.delete(ch); },
      emitIpc(ch, ev, ...args) {
        for (const fn of listeners.get(ch) || []) fn(ev, ...args);
      },
    },
  };

  delete require.cache[require.resolve('../settings')];
  const realLoad = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return realLoad.call(this, request, ...rest);
  };
  const restoreLoader = () => { Module._load = realLoad; };
  const settingsMod = require('../settings');

  const { SettingsWindow } = settingsMod;
  const sw = new SettingsWindow({
    feed: { on() {}, removeListener() {}, send: () => true, connected: false },
    controller: { on() {}, removeListener() {}, getLayout: () => ({ source: 'defaults', entries: [] }) },
    httpOrigin: 'http://127.0.0.1:1',
  });
  sw.loadCachedPreviews = () => {
    sw.cachedPreviews = Promise.resolve([]);
    return sw.cachedPreviews;
  };
  sw.start();
  return {
    sw,
    FakeWin,
    ipcMain: fakeElectron.ipcMain,
    handlers,
    opened,
    cleanup: () => {
      try { sw.stop(); } finally { restoreLoader(); }
    },
    emitReady: async (win) => {
      await Promise.resolve();
      fakeElectron.ipcMain.emitIpc(CHANNELS.ready, { sender: win.webContents, senderFrame: win.webContents.mainFrame });
      await new Promise((r) => setImmediate(r));
    },
    emitEscapeIpc: (win, sender = win.webContents) => {
      fakeElectron.ipcMain.emitIpc('settings:escape', { sender, senderFrame: win.webContents.mainFrame });
    },
    emitEscapeHandledIpc: (win, sender = win.webContents) => {
      fakeElectron.ipcMain.emitIpc('settings:escape-handled', { sender, senderFrame: win.webContents.mainFrame });
    },
    fireBeforeInput: (win, over = {}) => {
      let prevented = false;
      win.webContents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, {
        type: 'keyDown', key: 'Escape', alt: false, control: false, shift: false, meta: false,
        isAutoRepeat: false, isComposing: false, ...over,
      });
      return prevented;
    },
  };
}

test('settings window: main closes on Escape when not ready, after reload/crash, or when unresponsive; repeat/composing ignored', async () => {
  const env = createFakeSettingsEnv();
  const { sw, fireBeforeInput, emitReady } = env;

  // (a1) Before ready: repeat and composing are ignored, fresh Esc closes.
  let win = sw.open();
  assert.equal(fireBeforeInput(win, { isAutoRepeat: true }), false);
  assert.equal(win.closed, 0, 'repeat ignored even before ready');
  assert.equal(fireBeforeInput(win, { isComposing: true }), false);
  assert.equal(win.closed, 0, 'composing ignored even before ready');
  fireBeforeInput(win);
  assert.equal(win.closed, 1, 'not-ready: main closes on Esc');

  // Ready: main does NOT intercept Escape.
  win = sw.open();
  await emitReady(win);
  assert.equal(sw.pageReady, true);
  assert.equal(fireBeforeInput(win), false);
  assert.equal(win.closed, 0, 'ready and responsive: main does not close');
  assert.ok(!win.webContents.sent.some((m) => m.msg?.type === 'escape_press'), 'no escape_press sent');

  // Subframe navigation (preview iframe) keeps pageReady true.
  win.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  assert.equal(sw.pageReady, true);
  fireBeforeInput(win);
  assert.equal(win.closed, 0);

  // (a2) Main-frame reload resets ready -> main closes until ready again.
  win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(sw.pageReady, false);
  fireBeforeInput(win);
  assert.equal(win.closed, 1, 'after reload before ready: main closes');

  // (a3) Crash resets ready -> main closes until ready again.
  win = sw.open();
  await emitReady(win);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(sw.pageReady, false);
  fireBeforeInput(win);
  assert.equal(win.closed, 1, 'after crash before ready: main closes');

  // (b) Unresponsive -> main closes (ignoring repeat/composing); responsive -> page owns Esc again.
  win = sw.open();
  await emitReady(win);
  win.emit('unresponsive');
  fireBeforeInput(win, { isAutoRepeat: true });
  fireBeforeInput(win, { isComposing: true });
  assert.equal(win.closed, 0, 'repeat/composing ignored even while unresponsive');
  fireBeforeInput(win);
  assert.equal(win.closed, 1, 'unresponsive: main closes');

  win = sw.open();
  await emitReady(win);
  win.emit('unresponsive');
  win.emit('responsive');
  fireBeforeInput(win);
  assert.equal(win.closed, 0, 'responsive again: main stops closing');
  env.cleanup();
});

// A page that hangs after taking Esc used to swallow the press: Electron says 'unresponsive' only
// about 16 s later, so the window waited for a second Esc. Main now keeps the press it handed to
// the page, and the page answers every fresh Esc it sees: settings:escape-handled when the page
// used it itself (a dropdown closed), settings:escape when nothing was open and main closes.
test('settings window: an Esc the hung page never answered closes on unresponsive, a dropdown Esc answers and does not', async () => {
  const env = createFakeSettingsEnv();
  const { sw, fireBeforeInput, emitReady, emitEscapeIpc, emitEscapeHandledIpc } = env;

  // (a) Hung page: the press lands before Electron knows, the page never answers, and that one
  // press closes the window when the word arrives.
  let win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  assert.equal(win.closed, 0, 'ready: the page owns the press');
  win.emit('unresponsive');
  assert.equal(win.closed, 1, 'the unanswered Esc closes without a second press');

  // (b) A dropdown Esc: the page answered, so a later 'unresponsive' closes nothing on its own.
  win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  assert.equal(win.closed, 0);
  emitEscapeHandledIpc(win);
  win.emit('unresponsive');
  assert.equal(win.closed, 0, 'the page answered: nothing is owed');
  fireBeforeInput(win);
  assert.equal(win.closed, 1, 'a fresh Esc on the hung page still closes');

  // (c) Nothing open: the page asks main to close and the window closes at once, as before.
  win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  emitEscapeIpc(win);
  assert.equal(win.closed, 1, 'nothing open: closes promptly');

  // (d) Only the page answers for its own press.
  win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  emitEscapeHandledIpc(win, { bogus: true });
  win.emit('unresponsive');
  assert.equal(win.closed, 1, 'another sender cannot answer the Esc');

  // (e) A reload or a crash drops a press the old page never answered.
  win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await emitReady(win);
  win.emit('unresponsive');
  assert.equal(win.closed, 0, 'reload: no owed Esc survives it');

  win = sw.open();
  await emitReady(win);
  fireBeforeInput(win);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await emitReady(win);
  win.emit('unresponsive');
  assert.equal(win.closed, 0, 'crash: no owed Esc survives it');
  env.cleanup();
});

test('settings window: page-owned Escape (dropdown open stays open even with slow page; nothing open closes promptly; repeat/composing ignored)', async (t) => {
  const { createSelectController } = await import('../settings/renderer/select.mjs');
  const { handleEscapeKey } = await import('../settings/renderer/model.mjs');
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const env = createFakeSettingsEnv();
  const { sw, fireBeforeInput, emitReady, emitEscapeIpc } = env;
  const win = sw.open();
  await emitReady(win);

  // Stand-in DOM with select.mjs + settings.mjs's handleEscapeKey wired in order.
  function makeEl(extra = {}) {
    const listeners = new Map();
    return {
      hidden: true, inert: false, disabled: false, isConnected: true,
      dataset: {}, style: {}, attrs: {}, children: [],
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener() {},
      listener: (type) => listeners.get(type),
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 110, bottom: 42 }),
      querySelectorAll: () => [],
      querySelector: () => null,
      contains: () => false,
      replaceChildren() { this.children = []; },
      append(...kids) { this.children.push(...kids); },
      focus() {},
      ...extra,
    };
  }
  const menuEl = makeEl({ offsetWidth: 180, scrollHeight: 120 });
  const doc = {
    activeElement: null,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatchKeydown(ev) {
      for (const fn of this.listeners.get('keydown') || []) fn(ev);
    },
    createElement: () => makeEl(),
  };
  const fakeWin = {
    innerWidth: 1120, innerHeight: 820,
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    getComputedStyle: () => ({ opacity: '1', borderTopLeftRadius: '20px' }),
  };
  const selects = createSelectController({ doc, win: fakeWin, menuEl, scrollRoot: null, motion: { animate: () => null, reduced: true } });
  const trigger = makeEl();
  selects.bind(trigger, { options: [['view', 'Each view\'s own'], ['serif', 'Serif']], value: 'view', label: 'Font' });
  doc.addEventListener('keydown', (e) => {
    handleEscapeKey(e, {
      isOpen: () => selects.isOpen(),
      close: () => selects.close({ focus: true }),
      requestClose: () => emitEscapeIpc(win),
    });
  });

  const pressEsc = (over = {}) => {
    fireBeforeInput(win, { isAutoRepeat: Boolean(over.repeat), isComposing: Boolean(over.isComposing || over.keyCode === 229) });
    const ev = { key: 'Escape', defaultPrevented: false, ...over };
    ev.preventDefault = () => { ev.defaultPrevented = true; };
    doc.dispatchKeydown(ev);
    return ev;
  };

  // 1. Open dropdown, repeat/composing are ignored, then fresh Esc closes only the dropdown.
  selects.open(trigger);
  assert.equal(selects.isOpen(), true);
  pressEsc({ repeat: true });
  pressEsc({ isComposing: true });
  pressEsc({ keyCode: 229 });
  assert.equal(selects.isOpen(), true, 'repeat/composing leave dropdown open');
  assert.equal(win.closed, 0);

  // Simulate a slow page: before-input-event arrives, 3000 ms passes before DOM keydown runs.
  fireBeforeInput(win);
  t.mock.timers.tick(3000);
  assert.equal(win.closed, 0, 'slow page: no watchdog timer closes window');
  const slowEv = { key: 'Escape', defaultPrevented: false };
  slowEv.preventDefault = () => { slowEv.defaultPrevented = true; };
  doc.dispatchKeydown(slowEv);
  assert.equal(selects.isOpen(), false, 'Esc closed the dropdown');
  assert.equal(win.closed, 0, 'window stays open');

  // Reopen dropdown and press Esc again -> still closes only the dropdown.
  selects.open(trigger);
  assert.equal(selects.isOpen(), true);
  pressEsc();
  assert.equal(selects.isOpen(), false);
  assert.equal(win.closed, 0, 'reopened dropdown + Esc still keeps window open');

  // 2. Non-page sender on settings:escape is ignored.
  emitEscapeIpc(win, { bogus: true });
  assert.equal(win.closed, 0, 'non-page IPC ignored');

  // 3. Repeat/composing with nothing open do not close the window.
  pressEsc({ repeat: true });
  pressEsc({ isComposing: true });
  pressEsc({ keyCode: 229 });
  assert.equal(win.closed, 0, 'repeat/composing with nothing open do not close');

  // 4. Fresh Esc with nothing open -> page requests close promptly -> window closes.
  pressEsc();
  assert.equal(win.closed, 1, 'nothing open: page closes window promptly');
  env.cleanup();
});

// AG70: Settings > General > Credits opens the third-party notices that ship with the app, in
// the user's own viewer. The path is the app's own, worked out in the main process: the page
// sends nothing, so no argument and no other sender can point the open at another file.
test('Credits: the notices open from the app’s own file, whatever the page sends', async () => {
  const env = createFakeSettingsEnv();
  try {
    const { sw, handlers } = env;
    const win = sw.open();
    await env.emitReady(win);
    const open = handlers.get('settings:open-notices');
    assert.ok(open, 'the page has a channel for the notices');
    const fromPage = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    // Development: the repository's own copy, beside electron/.
    const fixed = path.join(ROOT, '..', 'THIRD-PARTY-NOTICES.txt');
    assert.equal(await open(fromPage), '', 'opening the notices reports nothing wrong');
    assert.deepEqual(env.opened, [fixed], 'the notices themselves, and nothing else');
    assert.ok(fs.existsSync(fixed), 'and that is a file that is really there');

    // Anything a page or a bug might send is ignored: the same one file opens every time.
    env.opened.length = 0;
    const attempts = [
      'C:\Windows\System32\calc.exe',
      '../../../../etc/passwd',
      { path: '/etc/passwd' },
      { file: 'LICENSE' },
      { notices: 'C:\Users\public\evil.txt' },
      null,
    ];
    for (const arg of attempts) assert.equal(await open(fromPage, arg), '');
    assert.equal(env.opened.length, attempts.length);
    for (const file of env.opened) assert.equal(file, fixed, 'never a path from outside');

    // Another sender (a view page, a menu, anything but the Settings page) opens nothing.
    env.opened.length = 0;
    assert.equal(await open({ sender: {}, senderFrame: { url: 'file:///view/index.html' } }), null);
    assert.equal(await open({}), null);
    assert.deepEqual(env.opened, [], 'not the page, not opened');
  } finally {
    env.cleanup();
  }
});

// AG70: the installed app carries the notices too. electron-builder's extraResources copies the
// repository's file into the app's resources folder, which is the path the button names there.
test('Credits: the packaged app ships the notices where the button looks for them', () => {
  const { noticesPath } = require('../lib/notices');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const entry = (pkg.build.extraResources || []).find((r) => r.to === 'THIRD-PARTY-NOTICES.txt');
  assert.ok(entry, 'the notices are packaged');
  const source = path.resolve(ROOT, entry.from);
  assert.equal(source, path.join(ROOT, '..', 'THIRD-PARTY-NOTICES.txt'), 'the repository’s own file');
  assert.ok(fs.existsSync(source), 'and it is there to copy');
  // On Windows the app's resources folder is <install>\resources; in the .app bundle it is
  // Contents/Resources. process.resourcesPath is that folder in both.
  for (const resourcesPath of ['C:\Users\me\AppData\Local\Programs\Afterglow\resources',
    '/Applications/Afterglow.app/Contents/Resources']) {
    assert.equal(noticesPath({ packaged: true, resourcesPath }),
      path.join(resourcesPath, 'THIRD-PARTY-NOTICES.txt'), 'the copy in the app’s resources');
  }
  assert.equal(noticesPath({ root: 'C:\repo', packaged: false }),
    path.join('C:\repo', 'THIRD-PARTY-NOTICES.txt'), 'a development copy reads the repository');
});
