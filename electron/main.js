'use strict';
// Afterglow desktop app (Electron main process).
// Starts the backend, follows its `monitors` message, and keeps one
// full-screen view window per active monitor. See README.md in this folder.

const path = require('node:path');
const { app, screen, globalShortcut, Tray, Menu, nativeImage, dialog, session } = require('electron');

const { Backend } = require('./lib/backend');
const { FeedClient } = require('./lib/feed');
const { Controller } = require('./lib/controller');
const { WindowManager } = require('./lib/windows');
const { physicalRect } = require('./lib/match');
const { resolvePort, editConfigFile } = require('./lib/config');
const { VIEWS, viewLabel } = require('./lib/views');
const { createTrayIcon } = require('./lib/trayicon');
const displaysApi = require('./displays');
const overlay = require('./overlay');
const { SettingsWindow } = require('./settings');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const FALLBACK_AFTER_MS = 3000; // connected but no `monitors` message: use defaults
const MAX_RESTARTS = 5;

const argv = process.argv.slice(1);
const argPort = (() => {
  const i = argv.findIndex((a) => a === '--port' || a.startsWith('--port='));
  if (i < 0) return undefined;
  return argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1];
})();
const MOCK = process.env.AFTERGLOW_MOCK === '1' || argv.includes('--mock');
const PORT = resolvePort({ envPort: process.env.AFTERGLOW_PORT, argPort, mock: MOCK, configPath: CONFIG_PATH });
const HTTP_URL = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

const log = (...args) => console.log('[afterglow]', ...args);

let backend = null;
let feed = null;
let controller = null;
let windows = null;
let tray = null;
let settings = null;
let shuttingDown = false;
let backendStopped = false;

if (!app.requestSingleInstanceLock()) {
  log('already running');
  app.exit(0);
}

app.on('window-all-closed', () => {
  // Keep running in the tray with no windows (all monitors off).
});

app.on('before-quit', (ev) => {
  if (backendStopped) return;
  ev.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  shutdown().finally(() => {
    backendStopped = true;
    app.quit();
  });
});

process.on('exit', () => backend && backend.killNow());

app.whenReady().then(start).catch((err) => fail(err));

async function start() {
  log(`${MOCK ? 'mock feed' : 'backend'} on port ${PORT}`);
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // View pages are served by the local backend with no cache headers, so Chromium would
  // reuse old copies of view scripts for a while after an update. Start from a clean cache.
  try { await session.defaultSession.clearCache(); } catch (_err) { /* not fatal */ }

  backend = new Backend({ root: ROOT, mock: MOCK, port: PORT, log, onUnexpectedExit: restartBackend });
  await backend.start();
  if (shuttingDown) return;

  controller = new Controller({
    persist: MOCK ? 'memory' : 'config',
    writeConfig: (change) => editConfigFile(CONFIG_PATH, change),
    log,
  });
  displaysApi._attach(controller, { port: PORT, httpUrl: HTTP_URL, wsUrl: WS_URL, mock: MOCK });
  // A view window that opens full screen would cover an open settings window.
  windows = new WindowManager({ baseUrl: HTTP_URL, log, onShown: () => settings && settings.raise() });

  controller.on('change', (layout) => {
    if (shuttingDown) return;
    windows.reconcile(controller.getEnabledDisplays());
    displaysApi._notify();
    updateTray(layout);
  });

  refreshDisplays();
  let pending = null;
  const onDisplays = () => {
    clearTimeout(pending);
    pending = setTimeout(refreshDisplays, 300);
  };
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);

  let fallbackTimer = null;
  feed = new FeedClient(WS_URL);
  feed.on('open', () => {
    log('feed connected');
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(() => {
      log('no monitors message from the feed; using default views');
      controller.useDefaults();
    }, FALLBACK_AFTER_MS);
  });
  feed.on('close', () => log('feed disconnected; reconnecting'));
  feed.on('monitors', (msg) => {
    clearTimeout(fallbackTimer);
    controller.setMonitors(msg);
  });
  settings = new SettingsWindow({
    feed,
    controller,
    windows,
    httpOrigin: new URL(HTTP_URL).origin,
    mock: MOCK,
    icon: createTrayIcon(nativeImage),
    log,
  });
  settings.start(); // before feed.start(), so it sees the first messages
  feed.start();

  registerHotkeys();
  createTray();
  overlay.start();

  const quitAfter = Number(process.env.AFTERGLOW_QUIT_AFTER_MS);
  if (quitAfter > 0) setTimeout(() => app.quit(), quitAfter); // for smoke tests
}

// The backend died while running: start it again (the windows and the feed
// reconnect on their own). Give up after a few tries in a row.
let restarts = 0;
async function restartBackend() {
  if (shuttingDown) return;
  restarts += 1;
  if (restarts > MAX_RESTARTS) {
    fail(new Error(`The ${MOCK ? 'mock feed' : 'backend'} keeps stopping (restarted ${MAX_RESTARTS} times). See the log for details.`));
    return;
  }
  log(`restarting backend (try ${restarts} of ${MAX_RESTARTS})`);
  await new Promise((r) => setTimeout(r, 2000));
  if (shuttingDown) return;
  try {
    await backend.start();
    setTimeout(() => (restarts = 0), 60000).unref();
  } catch (err) {
    log(`restart failed: ${err.message}`);
    restartBackend();
  }
}

function refreshDisplays() {
  if (shuttingDown) return;
  const primaryId = screen.getPrimaryDisplay().id;
  const toScreen = process.platform === 'win32' ? (r) => screen.dipToScreenRect(null, r) : null;
  const list = screen.getAllDisplays().map((d) => ({
    id: d.id,
    bounds: { ...d.bounds },
    scaleFactor: d.scaleFactor,
    primary: d.id === primaryId,
    physical: physicalRect(d, toScreen),
    electron: d,
  }));
  log('displays:', list.map((d) => `${d.id} ${d.physical.width}x${d.physical.height} @${d.physical.x},${d.physical.y} x${d.scaleFactor}`).join(' | '));
  controller.setDisplays(list);
}

// -- actions -------------------------------------------------------------------

const actions = {
  toggleAll: () => controller && controller.toggleAll(),
  cycle: (n) => controller && controller.cycleView(n),
  setView: (n, view) => controller && controller.setView(n, view),
  openSettings: () => settings && !shuttingDown && settings.open(),
  quit: () => app.quit(),
};

function registerHotkeys() {
  const keys = [
    ['Ctrl+Alt+S', actions.openSettings],
    ['Ctrl+Alt+A', actions.toggleAll],
    ['Ctrl+Alt+1', () => actions.cycle(1)],
    ['Ctrl+Alt+2', () => actions.cycle(2)],
    ['Ctrl+Alt+3', () => actions.cycle(3)],
    ['Ctrl+Alt+Q', actions.quit],
  ];
  for (const [accel, fn] of keys) {
    const ok = globalShortcut.register(accel, () => {
      log(`hotkey ${accel}`);
      Promise.resolve(fn()).catch((err) => log(`${accel} failed: ${err.message}`));
    });
    if (!ok) log(`could not register ${accel} (another app is using it); use the tray menu instead`);
  }
}

function createTray() {
  tray = new Tray(createTrayIcon(nativeImage));
  tray.setToolTip(MOCK ? `Afterglow (mock feed, port ${PORT})` : 'Afterglow');
  tray.on('click', () => tray.popUpContextMenu());
  updateTray(controller.getLayout());
}

function updateTray(layout) {
  if (!tray || tray.isDestroyed()) return;
  const header = MOCK ? `Afterglow - mock feed :${PORT}` : `Afterglow - port ${PORT}`;
  const template = [
    { label: header, enabled: false },
    { type: 'separator' },
    {
      label: 'All monitors on',
      type: 'checkbox',
      checked: layout.allEnabled,
      accelerator: 'Ctrl+Alt+A',
      registerAccelerator: false,
      click: () => actions.toggleAll(),
    },
    { type: 'separator' },
  ];
  if (layout.entries.length === 0) {
    template.push({ label: 'Waiting for monitors...', enabled: false });
  }
  for (const e of layout.entries) {
    const note = e.display ? '' : ' (no matching display)';
    const sub = VIEWS.map((v) => ({
      label: viewLabel(v),
      type: 'radio',
      checked: e.view === v,
      click: () => actions.setView(e.number, v),
    }));
    if (e.number <= 3) {
      sub.push({ type: 'separator' }, {
        label: 'Next view',
        accelerator: `Ctrl+Alt+${e.number}`,
        registerAccelerator: false,
        click: () => actions.cycle(e.number),
      });
    }
    template.push({ label: `${e.number}: ${e.name} - ${viewLabel(e.view)}${note}`, submenu: sub });
  }
  template.push(
    { type: 'separator' },
    { label: 'Settings…', accelerator: 'Ctrl+Alt+S', registerAccelerator: false, click: () => actions.openSettings() },
    { label: 'Quit Afterglow', accelerator: 'Ctrl+Alt+Q', registerAccelerator: false, click: actions.quit },
  );
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

// -- shutdown --------------------------------------------------------------------

async function shutdown() {
  log('quitting');
  globalShortcut.unregisterAll();
  if (settings) settings.stop();
  if (feed) feed.stop();
  overlay.stop();
  if (windows) windows.closeAll();
  if (tray && !tray.isDestroyed()) tray.destroy();
  if (backend) await backend.stop();
  log('bye');
}

function fail(err) {
  log('error:', err.message);
  if (!shuttingDown) dialog.showErrorBox('Afterglow could not start', err.message);
  app.quit();
}
