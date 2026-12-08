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

// AG23: Electron's before-input-event runs before the page, so Esc has to reach the page
// first (it closes an open dropdown) and only close the window when nothing was open.
test('settings window: Esc reaches the page, which says whether it used the key', () => {
  const { escapeClosesWindow } = require('../settings');
  assert.equal(escapeClosesWindow({ pageReady: true, handled: true }), false, 'a dropdown was open: the page took it');
  assert.equal(escapeClosesWindow({ pageReady: true, handled: false }), true, 'nothing open: the window closes');
  assert.equal(escapeClosesWindow({ pageReady: false, handled: false }), true, 'no page to take it (still loading)');
  assert.equal(escapeClosesWindow({ pageReady: false, handled: true }), true, 'no page: nothing to handle it');
  assert.equal(escapeClosesWindow({}), true);

  const src = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.match(src, /wc\.on\('before-input-event'/, 'still the first to see the key');
  assert.doesNotMatch(src, /before-input-event[\s\S]{0,400}?ev\.preventDefault\(\);\s*win\.close\(\)/,
    'the main process no longer takes Esc and closes before the page sees it');
  assert.match(src, /if \(!this\.pageReady \|\| this\.rendererHung\) this\.closeWindow\(\)/,
    'only a page that never loaded (or stopped answering) is closed from here');
  assert.match(src, /escapeClosesWindow\(\{ pageReady: this\.pageReady, handled:/, 'the page has the last word');
  assert.ok(src.includes("'settings:escape'"), 'the page reports back on this channel');

  const preload = fs.readFileSync(path.join(ROOT, 'settings', 'preload.js'), 'utf8');
  assert.match(preload, /escape\(handled, seq\)/, 'the bridge the page calls, with the press it answers');
  assert.ok(preload.includes("ipcRenderer.send('settings:escape'"), 'the same channel as the main process');
});

// Esc's wait, driven with the test runner's clock: a settings window with a page stood in for.
function escWindow(t) {
  const { SettingsWindow } = require('../settings');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = new SettingsWindow({
    feed: { on() {}, removeListener() {}, send: () => true },
    controller: { on() {}, removeListener() {} },
    httpOrigin: 'http://127.0.0.1:1',
  });
  const sent = [];
  const state = { closed: 0 };
  w.win = {
    isDestroyed: () => false,
    close: () => { state.closed += 1; },
    destroy() {},
    webContents: { send: (_ch, msg) => sent.push(msg) },
  };
  w.pageReady = true;
  return { w, sent, state };
}

// AG23: the wait for the page's answer is not a guess at how long the renderer takes. A page that
// answers slowly (the review measured 350 ms, with a dropdown open) still has the last word: only
// a page that never answers is closed for.
test('settings window: Esc waits for the page, however long it takes', (t) => {
  const { ESCAPE_GRACE_MS } = require('../settings');
  assert.ok(ESCAPE_GRACE_MS >= 2000, 'a long grace, not a 300 ms cut-off');
  const { w, sent, state } = escWindow(t);

  const seq = w.waitForEscapeReply();
  assert.deepEqual(sent.at(-1), { type: 'escape_press', seq }, 'the page is told which press it answers');
  for (const ms of [300, 50, 650]) {
    t.mock.timers.tick(ms);
    assert.equal(state.closed, 0, `nothing closes at ${ms} ms: the page is only slow`);
  }
  assert.equal(w.escapeReply({ handled: true, seq }), true, 'the answer is the one that was waiting');
  assert.equal(state.closed, 0, 'a dropdown was open: the page used the key and Settings stays');
  t.mock.timers.tick(ESCAPE_GRACE_MS * 2);
  assert.equal(state.closed, 0, 'and the wait is over, so nothing closes later on');

  // The same press answered with "nothing open": the window closes, and still not on a timer.
  const second = w.waitForEscapeReply();
  t.mock.timers.tick(350);
  assert.equal(state.closed, 0);
  assert.equal(w.escapeReply({ handled: false, seq: second }), true);
  assert.equal(state.closed, 1, 'nothing open: the window closes');
  w.stop();
});

// AG23: a page that reported ready and then hung would keep the window open for ever. It gets the
// grace, and no answer after that closes the window; Electron saying the renderer is unresponsive
// closes it at once.
test('settings window: only a page that never answers loses the window', (t) => {
  const { ESCAPE_GRACE_MS } = require('../settings');
  const { w, state } = escWindow(t);

  w.waitForEscapeReply();
  t.mock.timers.tick(ESCAPE_GRACE_MS - 1);
  assert.equal(state.closed, 0, 'the page still has the grace to answer');
  t.mock.timers.tick(1);
  assert.equal(state.closed, 1, 'no answer at all: the window closes anyway');

  // Electron's own word for a hung page: the Esc it was given will never be answered.
  w.waitForEscapeReply();
  w.rendererUnresponsive();
  assert.equal(state.closed, 2, 'an unresponsive page closes the window now, not after the grace');
  w.rendererResponding();
  w.waitForEscapeReply();
  t.mock.timers.tick(ESCAPE_GRACE_MS * 2);
  assert.equal(state.closed, 3, 'a page that answers again is waited for again');

  // An Esc from the window: a hung page's key closes it at once, and a page that never loaded too.
  w.rendererUnresponsive();
  w.pressEscape();
  assert.equal(state.closed, 4, 'a hung page does not sit on the key');
  w.rendererResponding();
  w.pageReady = false;
  w.pressEscape();
  assert.equal(state.closed, 5, 'nor does a page that never loaded');
  w.stop();
});

// AG23: every press is numbered and the page answers with the number it was given (index.js,
// preload.js, settings.mjs). A late answer to an earlier press is dropped: it can neither close
// the window on a press the page was going to use, nor keep one open that it had already closed.
test('settings window: a late answer to an earlier Esc decides nothing', (t) => {
  const { ESCAPE_GRACE_MS } = require('../settings');
  const { w, sent, state } = escWindow(t);

  const first = w.waitForEscapeReply();
  const second = w.waitForEscapeReply();
  assert.equal(second, first + 1, 'every press gets its own number');
  assert.deepEqual(sent.slice(-2).map((m) => m.seq), [first, second], 'and the page is told which one it has');

  // The answer to the first press arrives while the second is waiting: "nothing open" would have
  // closed the window, but it was not this press's answer.
  assert.equal(w.escapeReply({ handled: false, seq: first }), false, 'the stale answer is dropped');
  assert.equal(state.closed, 0, 'so an Esc the page was still going to use cannot close Settings');
  // The page then answers the press that is waiting: a dropdown was open, so the window stays.
  assert.equal(w.escapeReply({ handled: true, seq: second }), true);
  assert.equal(state.closed, 0);
  // Its own answer still closes the window when nothing was open.
  const third = w.waitForEscapeReply();
  assert.equal(w.escapeReply({ handled: true, seq: second }), false, 'an answer already given is not reused');
  assert.equal(state.closed, 0);
  assert.equal(w.escapeReply({ handled: false, seq: third }), true, 'the press that is waiting decides');
  assert.equal(state.closed, 1);
  // A page that names no press (one from before this, or a number still on its way) is answering
  // the press it saw, so it is taken at its word.
  w.waitForEscapeReply();
  w.escapeReply({ handled: true });
  t.mock.timers.tick(ESCAPE_GRACE_MS * 2);
  assert.equal(state.closed, 1, 'a page that answers keeps the window open');
  w.stop();
});

// AG23: the page's answer is wired to the numbered press, the key goes through pressEscape, and a
// reload or a crash takes the waiting press with it.
test('settings window: the wait belongs to the page that was asked', () => {
  const src = fs.readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.match(src, /on\(ESCAPE, \(ev, arg\) => \{\s*if \(!fromPage\(ev\)\) return;\s*this\.escapeReply\(arg\);/,
    'the page\'s answer is what ends the wait');
  assert.match(src, /win\.on\('unresponsive', \(\) => this\.rendererUnresponsive\(\)\)/, 'Electron says when the page hangs');
  assert.match(src, /win\.on\('responsive', \(\) => this\.rendererResponding\(\)\)/);
  const handler = (event) => {
    const start = src.indexOf(`wc.on('${event}'`);
    assert.ok(start >= 0, `the ${event} handler is there`);
    const end = src.indexOf('\n    });', start);
    assert.ok(end > start, `the ${event} handler ends`);
    return src.slice(start, end);
  };
  assert.match(handler('render-process-gone'), /this\.pageReady = false;/,
    'a crashed page is not the one that takes Esc');
  assert.match(handler('render-process-gone'), /clearEscapeWait\(\)/, 'nor does its answer still count');
  assert.match(handler('render-process-gone'), /this\.rendererHung = false;/, 'and it is not a hung page any more');
  assert.match(handler('did-start-navigation'), /this\.pageReady = false;/,
    'a page that is loading cannot take Esc either');
  assert.match(handler('did-start-navigation'), /clearEscapeWait\(\)/);
  assert.match(src, /if \(input\.isAutoRepeat \|\| input\.isComposing\) return;/,
    'a held-down Esc and an IME\'s Esc are not the fallback\'s');
  assert.match(src, /this\.pressEscape\(\);/, 'a ready page gets the press, not the close');

  // The page echoes the number it was given; the preload carries it back.
  const page = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'settings.mjs'), 'utf8');
  assert.match(page, /case "escape_press": escapePress = Number\.isInteger\(msg\.seq\) \? msg\.seq : null;/,
    'the page keeps the number of the press it answers');
  assert.match(page, /bridge\.escape\(escapeHandled\(\{[^}]*\}\), escapePress\)/, 'and answers with it');
  const preload = fs.readFileSync(path.join(ROOT, 'settings', 'preload.js'), 'utf8');
  assert.match(preload, /seq: Number\.isInteger\(seq\) \? seq : null/, 'the preload passes it on');
});
