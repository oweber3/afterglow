'use strict';
// Afterglow desktop app (Electron main process).
// Opens the home window, starts the backend, follows its `monitors` message,
// and while full screen is on keeps one full-screen view window per active
// monitor (plus the glow). See README.md in this folder.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { app, screen, globalShortcut, Tray, Menu, Notification, nativeImage, dialog, session, ipcMain, net, shell, powerMonitor, BrowserWindow } = require('electron');
const { makeMacWallpaper, WORKER_ARG } = require('./lib/mac-wallpaper');

// The LaunchAgent renderer shares this entry point, but has its own Electron session.
const workerArg = process.argv.indexOf(WORKER_ARG);
if (workerArg >= 0 && process.env.AFTERGLOW_WALLPAPER_PEER_REQUIREMENT) {
  require('./lib/wallpaper-worker').start(process.argv[workerArg + 1]);
  return;
}

const { Backend, backendLogPath, computeBuildId } = require('./lib/backend');
const { FeedClient } = require('./lib/feed');
const { Controller } = require('./lib/controller');
const { WindowManager } = require('./lib/windows');
const { physicalRect } = require('./lib/match');
const { resolvePort, editConfigFile, configPathFor, ensureConfigDir, checkConfigDirWritable, claimPort } = require('./lib/config');
const { VIEWS, viewLabel, lookView } = require('./lib/views');
const { createTrayIcon, createMenuBarIcon, createAppIcon, logoDataUrl } = require('./lib/trayicon');
const { CHANNELS, senderAllowed, controlMessage } = require('./lib/settingsbridge');
const power = require('./lib/power');
const { primaryLookURL, watchLockScreen } = require('./lib/lockscreen');
const { wallpaperLookURL } = require('./lib/wallpaper-mode');
const desktopNative = require('./lib/desktop-native');
const desktopMode = require('./lib/desktop');
const { PrefsStore, defaultPrefs } = require('./lib/appprefs');
const appstate = require('./lib/appstate');
const { screensForHome } = require('./lib/homebridge');
const favourites = require('./lib/favourites');
const player = require('./lib/player');
const displaysApi = require('./displays');
const overlay = require('./overlay');
const audioCapture = require('./audio');
const { SettingsWindow } = require('./settings');
const { HomeWindow, setupPrefChange, setupPrefsState } = require('./home');
const { FlyoutWindow } = require('./flyout');
const { FloatingWindow } = require('./floating');
const floatingRules = require('./lib/floating');
const audioHelper = require('./lib/audiohelper');
const updates = require('./lib/updates');
const feedback = require('./lib/feedback');
const whatsnew = require('./lib/whatsnew');

const ROOT = path.resolve(__dirname, '..');
const IS_MAC = process.platform === 'darwin';
// config.json: the repo root in development; the per-user file (APPDATA) in the installed app. See lib/config.js.
const CHANNEL = require('./lib/channel').channelOf(require('./package.json')); // Afterglow or Afterglow Dev
const CONFIG_PATH = configPathFor({ root: ROOT, packaged: app.isPackaged, appDir: CHANNEL.appDir });
let appDataWarning = null;
if (app.isPackaged) {
  ensureConfigDir(CONFIG_PATH); // first run: the app may save its preferences before the backend creates the file
  const writable = checkConfigDirWritable(CONFIG_PATH);
  if (!writable.ok) appDataWarning = writable.message;
}
// Afterglow Dev: its config.json keeps its own port, not the backend's default 8765 (lib/config.js).
if (app.isPackaged && CHANNEL.id === 'dev' && !process.env.AFTERGLOW_CONFIG) claimPort(CONFIG_PATH, CHANNEL.defaultPort);
const FALLBACK_AFTER_MS = 3000; // connected but no `monitors` message: use defaults
const MAX_RESTARTS = 5;

const argv = process.argv.slice(1);
const argPort = (() => {
  const i = argv.findIndex((a) => a === '--port' || a.startsWith('--port='));
  if (i < 0) return undefined;
  return argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1];
})();
const MOCK = process.env.AFTERGLOW_MOCK === '1' || argv.includes('--mock');
const PORT = resolvePort({ envPort: process.env.AFTERGLOW_PORT, argPort, mock: MOCK, configPath: CONFIG_PATH, defaultPort: CHANNEL.defaultPort });
const HTTP_URL = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const HTTP_ORIGIN = new URL(HTTP_URL).origin;
// The app's own preferences (lib/appprefs.js): config.json, or with the mock a
// file in the temp folder (config.json is never touched in mock mode).
const PREFS_PATH = MOCK
  ? (process.env.AFTERGLOW_APP_STATE || path.join(os.tmpdir(), 'afterglow-mock-app-state.json'))
  : CONFIG_PATH;

const log = (...args) => console.log('[afterglow]', ...args);
// Desktop mode's windows have a session of their own (lib/desktop.js says why). In memory: a
// fresh cache every run, like the lyric windows' cleared one.
const DESKTOP_PARTITION = 'afterglow-desktop';
const VIEW_PRELOAD = path.join(__dirname, 'viewpreload.js');

let backend = null;
let feed = null;
let controller = null;
let windows = null;
let tray = null;
let settings = null;
let home = null;
let flyout = null; // the tray icon's panel (Windows; the Mac menu bar icon opens the menu)
let floating = null; // the floating lyrics window (floating/index.js)
let prefs = null;
let updater = null; // lib/updates.js
let powerWatch = null; // lib/power.js: the battery and the heat, for the views' Quality "Auto"
let lockScreen = null;
let wallpaperMode = null;
let desktop = null; // Windows desktop mode (lib/desktop.js): the looks behind the desktop icons
// The look Home last asked lock screen mode to show (Home sends the main screen's look).
let lockScreenLook = null;
let shuttingDown = false;
let backendStopped = false;
let appDataWarned = false;

// Full screen: the lyric windows and the glow are showing (else: home window or tray only).
let fullScreen = false;
let backendState = 'starting'; // lib/homebridge.js BACKEND_STATES
let notice = null; // home window note: null | 'no-screens'
let introOpen = false; // "How it works" open in this run's home window
let setupOpen = false; // the home window shows the first-time setup
let whatsNew = null; // what the home window's What's new shows (lib/whatsnew.js); null: nothing
let whatsNewId = 0;
let failedHotkeys = [];
let lastMonitorsMsg = null;
let audioHelperRun = null; // macOS development copy: the separate capture app (lib/audiohelper.js)

if (!app.requestSingleInstanceLock()) {
  log('already running');
  app.exit(0);
}

// Started again (Start menu, desktop shortcut) while already running: show the home window.
app.on('second-instance', () => {
  if (!shuttingDown && home) showHome();
});

app.on('window-all-closed', () => {
  // Keep running in the tray with no windows.
});

// macOS: clicking the Dock icon (or opening the app again) shows the home window.
app.on('activate', () => {
  if (!shuttingDown && home && !fullScreen) showHome();
});

app.on('before-quit', (ev) => {
  if (backendStopped) return;
  ev.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  shutdown().catch((error) => log(`shutdown: ${error.message}`)).then((stopped) => {
    if (stopped === false) {
      shuttingDown = false;
      showHome();
      return;
    }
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

  if (appDataWarning) {
    // The settings file can't be written (permissions, Windows Security
    // Controlled Folder Access, disk full, a removed folder): say how to fix it
    // and carry on, so the lyrics still show while it is broken.
    log(`settings cannot be saved: ${appDataWarning}`);
    dialog.showMessageBox({
      type: 'warning',
      title: 'Afterglow cannot save settings',
      message: 'Afterglow cannot save its settings.',
      detail: `${appDataWarning}\n\nAfterglow still works, but changes you make will not be remembered until this is fixed.`,
      buttons: ['OK'],
    }).catch(() => {});
  }

  // A development copy with the real backend starts in full screen until the
  // setting is changed (the owner's `npm start` stays as it was); a fresh
  // install and the mock open the home window first.
  prefs = new PrefsStore({
    path: PREFS_PATH,
    defaults: defaultPrefs({ startFullScreenDefault: !MOCK && !app.isPackaged }),
    log,
    onSaveError: (msg) => {
      if (appDataWarned || shuttingDown) return;
      appDataWarned = true;
      notify('Afterglow could not save settings', msg);
    },
  });
  const p = prefs.load();
  updater = createUpdater(p);
  if (await updater.installPending()) {
    log('updates: installing pending update before starting');
    app.quit();
    return;
  }

  const atLogin = appstate.launchedAtLogin(process.argv, {
    wasOpenedAtLogin: IS_MAC && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin,
  });
  setupOpen = appstate.setupNeeded({ setupDone: p.setup_done, introSeen: p.intro_seen });
  // An install from before the setup existed: remember it as done.
  if (!setupOpen && !p.setup_done) prefs.set({ setup_done: true });
  const mode = appstate.startupMode({
    launchedAtLogin: atLogin,
    startFullScreen: p.start_full_screen,
    override: appstate.parseStartOverride(process.env.AFTERGLOW_START),
    setup: setupOpen,
  });
  introOpen = appstate.introOpen({ introSeen: p.intro_seen });
  fullScreen = mode.fullScreen;
  log(`starting ${fullScreen ? 'in full screen' : 'with the home window'}${atLogin ? ' (launched at sign-in)' : ''}`);

  backend = new Backend({
    root: ROOT, mock: MOCK, port: PORT, configPath: CONFIG_PATH, log, onUnexpectedExit: restartBackend,
    buildId: computeBuildId({ root: ROOT, mock: MOCK, packaged: app.isPackaged, resourcesPath: process.resourcesPath, appVersion: app.getVersion() }),
    // The installed app's backend output otherwise goes nowhere (opened from Finder or Start).
    logFile: app.isPackaged && !MOCK ? backendLogPath({ appDir: CHANNEL.appDir }) : null,
  });
  feed = new FeedClient(WS_URL);
  if (IS_MAC && !MOCK) {
    feed.once('open', stopKaraoke);
    powerMonitor.on('suspend', stopKaraoke);
  }
  controller = new Controller({
    persist: MOCK ? 'memory' : 'config',
    writeConfig: (change) => editConfigFile(CONFIG_PATH, change),
    log,
  });
  const devWallpaper = IS_MAC && (!app.isPackaged || CHANNEL.id === 'dev');
  if (devWallpaper) {
    wallpaperMode = makeMacWallpaper({
      app, display: () => screen.getPrimaryDisplay(), onChange: pushApp, log,
      getURL: () => feed.connected ? wallpaperLookURL(HTTP_URL, controller.getEnabledDisplays(), lockScreenLook) : null,
    });
  }
  desktop = createDesktopMode();
  const helper = IS_MAC && path.join(app.isPackaged ? process.resourcesPath
    : path.join(__dirname, 'mac-lockscreen', 'dist', process.arch), 'afterglow-lockscreen');
  if (!wallpaperMode && helper && fs.existsSync(helper)) {
    lockScreen = watchLockScreen({
      powerMonitor, executable: helper, enabled: p.lock_screen_lyrics, log,
      getURL: () => feed.connected ? primaryLookURL(HTTP_URL, controller.getEnabledDisplays()) : null,
    });
  }
  // Read the notes once the available controls are known.
  const wn = whatsnew.startupDecision({
    current: app.getVersion(),
    lastSeen: p.last_seen_version,
    setupDone: !setupOpen,
    dev: !app.isPackaged || CHANNEL.id === 'dev',
    force: process.env.AFTERGLOW_WHATS_NEW === '1',
    notes: loadWhatsNewNotes(),
  });
  if (wn.record) prefs.set({ last_seen_version: wn.record });
  whatsNew = whatsnew.updateState(wn.versions, ++whatsNewId);
  if (whatsNew) log(`what's new: ${wn.versions.map((v) => v.version).join(', ')}`);
  // The glow (overlay) follows the same list as the lyric windows: empty unless full screen.
  displaysApi._attach({ getEnabledDisplays: enabledForWindows }, { port: PORT, httpUrl: HTTP_URL, wsUrl: WS_URL, mock: MOCK });
  windows = new WindowManager({
    baseUrl: HTTP_URL,
    log,
    // A view window that opens full screen would cover an open settings window.
    onShown: () => settings && settings.raise(),
    onExitRequest: (why) => {
      log(`leaving full screen (${why === 'close' ? 'Alt+F4' : 'Esc'})`);
      actions.stopFullScreen();
    },
  });
  home = new HomeWindow({
    feed,
    icon: createAppIcon(nativeImage),
    httpOrigin: HTTP_ORIGIN,
    log,
    onAction: (action, arg) => {
      if (action === 'toggleFullScreen') return actions.toggleFullScreen();
      if (action === 'openSettings') return actions.openSettings(arg);
      if (action === 'quit') return actions.quit();
      if (action === 'setView') return actions.setViewFromHome(arg);
      if (action === 'setViewOptions') return actions.setViewOptions(arg);
      if (action === 'finishSetup') return actions.finishSetup(arg);
      if (action === 'runSetup') return actions.runSetup();
      if (action === 'setupPref') return actions.setupPref(arg);
      if (action === 'update') return actions.update();
      if (action === 'control') return actions.control(arg);
      if (action === 'toggleFloating') return actions.toggleFloating();
      if (action === 'toggleDesktop') return actions.toggleDesktop();
      if (action === 'startLockScreen' && !shuttingDown) {
        lockScreenLook = lookView(arg && typeof arg === 'object' ? arg.view : null) || lockScreenLook;
        return wallpaperMode?.start();
      }
      if (action === 'setLockScreenLook' && !shuttingDown) {
        lockScreenLook = lookView(arg && typeof arg === 'object' ? arg.view : null) || lockScreenLook;
        return wallpaperMode?.update();
      }
      if (action === 'stopLockScreen') return wallpaperMode?.stop();
      if (action === 'whatsNew') return actions.showWhatsNew();
      if (action === 'whatsNewSeen') return actions.whatsNewSeen(arg);
      if (action === 'openRelease') return actions.openRelease(arg);
      if (action === 'openPlayer') return actions.openPlayer();
      if (action === 'setFavourite') return actions.setFavourite(arg);
      return undefined;
    },
    onClose: onHomeClose,
  });
  if (!IS_MAC) {
    flyout = new FlyoutWindow({
      feed,
      icon: createAppIcon(nativeImage),
      httpOrigin: HTTP_ORIGIN,
      log,
      onAction: (action, arg) => {
        if (action === 'setView') return actions.setViewFromHome(arg);
        if (action === 'toggleFloating') return actions.toggleFloating();
        flyout.hide();
        if (action === 'toggleFullScreen') return actions.toggleFullScreen();
        if (action === 'openHome') return actions.showHome();
        if (action === 'openSettings') return actions.openSettings();
        if (action === 'quit') return actions.quit();
        return undefined; // 'close'
      },
    });
  }
  settings = new SettingsWindow({
    feed,
    controller,
    windows,
    httpOrigin: HTTP_ORIGIN,
    mock: MOCK,
    icon: createAppIcon(nativeImage),
    log,
    prefs,
    updater,
    lockScreenAvailable: Boolean(lockScreen),
    onPrefsChanged: (pr) => {
      updater.setAutoInstall(pr.auto_update);
      if (lockScreen) lockScreen.setEnabled(pr.lock_screen_lyrics);
      pushApp();
    },
  });

  floating = new FloatingWindow({
    url: `${HTTP_URL}/views/floating/`,
    prefs,
    screen,
    hotkeys: { toggle: appstate.keyLabel(appstate.FLOATING_KEYS.toggle), clickThrough: appstate.keyLabel(appstate.FLOATING_KEYS.clickThrough) },
    log,
    onChange: () => {
      if (shuttingDown) return;
      if (controller) updateTray(controller.getLayout());
      pushApp();
    },
  });
  floating.start();

  controller.on('change', (layout) => {
    if (shuttingDown) return;
    windows.reconcile(enabledForWindows());
    if (desktop) desktop.refresh();
    if (lockScreen) lockScreen.refresh();
    displaysApi._notify();
    if (notice && controller.getEnabledDisplays().length) notice = null;
    updateTray(layout);
    pushApp();
  });

  // Quality "Auto" follows the computer, not the screen (lib/power.js): the views read
  // the battery and the heat through their preload (viewpreload.js), so a change pushes
  // to every open lyric window.
  powerWatch = power.watchPower({
    powerMonitor,
    log,
    onChange: (snapshot) => {
      if (shuttingDown || !windows) return;
      windows.broadcast(power.CHANNELS.state, snapshot);
      if (desktop) desktop.broadcast(power.CHANNELS.state, snapshot);
    },
  });
  powerWatch.start();

  listenToViews();
  home.start();
  if (flyout) flyout.start();
  settings.start(); // before feed.start(), so it sees the first messages
  registerHotkeys();
  if (IS_MAC) Menu.setApplicationMenu(buildMacMenu());
  createTray();
  pushApp();
  if (mode.showHome) showHome();
  updater.on('change', () => {
    if (shuttingDown) return;
    if (controller) updateTray(controller.getLayout());
    pushApp();
  });
  updater.start();

  await backend.start();
  if (shuttingDown) return;

  refreshDisplays();
  let pending = null;
  const onDisplays = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      refreshDisplays();
      if (floating) floating.onDisplaysChanged();
      if (desktop) desktop.refresh();
    }, 300);
  };
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);

  let fallbackTimer = null;
  feed.on('open', () => {
    log('feed connected');
    // A look picked while the feed was away reaches the lock screen now.
    if (wallpaperMode?.state().active && !shuttingDown) wallpaperMode.update();
    setBackendState('running'); // 'starting' / 'restarting' until the feed is really up
    if (lockScreen) lockScreen.refresh();
    if (desktop) desktop.refresh();
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(() => {
      log('no monitors message from the feed; using default views');
      controller.useDefaults();
    }, FALLBACK_AFTER_MS);
  });
  feed.on('close', () => {
    log('feed disconnected; reconnecting');
    if (lockScreen) lockScreen.refresh();
  });
  feed.on('monitors', (msg) => {
    clearTimeout(fallbackTimer);
    lastMonitorsMsg = msg;
    controller.setMonitors(msg);
    if (lockScreen) lockScreen.refresh();
    pushApp(); // positions may change without the layout changing
  });
  feed.start();
  overlay.start();
  // Desktop mode, if it was on when Afterglow last ran: its windows open once the feed is up.
  if (desktop && prefs.get().desktop_lyrics) desktop.setOn(true);
  // The floating lyrics window, if it was set to open when Afterglow starts (its page
  // comes from the backend, which is up by now). Not during the first-time setup.
  if (!setupOpen && floating) floating.openOnStart();
  if (IS_MAC && !MOCK) startAudioCapture();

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
    setBackendState('failed');
    fail(new Error(`The ${MOCK ? 'mock feed' : 'backend'} keeps stopping (restarted ${MAX_RESTARTS} times). See the log for details.`));
    return;
  }
  setBackendState('restarting');
  log(`restarting backend (try ${restarts} of ${MAX_RESTARTS})`);
  await new Promise((r) => setTimeout(r, 2000));
  if (shuttingDown) return;
  try {
    await backend.start();
    if (feed.connected) setBackendState('running'); // else when the feed reconnects
    setTimeout(() => (restarts = 0), 60000).unref();
  } catch (err) {
    log(`restart failed: ${err.message}`);
    if (err.code === 'PORT_IN_USE') { // another program took the port: retrying won't help
      setBackendState('failed');
      fail(err);
      return;
    }
    restartBackend();
  }
}

function setBackendState(s) {
  if (backendState === s) return;
  backendState = s;
  pushApp();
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

// -- desktop mode (Windows, lib/desktop.js) -------------------------------------------------

function createDesktopMode() {
  if (process.platform !== 'win32') return null;
  const native = desktopNative.load();
  if (!native) {
    log('desktop mode unavailable (the native helper did not load)');
    return null;
  }
  session.fromPartition(DESKTOP_PARTITION).setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  return new desktopMode.DesktopMode({
    native,
    powerMonitor,
    log,
    createWindow: createDesktopWindow,
    // Nothing until the feed is up (the pages need it); then every screen with a look.
    getTargets: () => (feed && feed.connected && controller
      ? desktopMode.desktopTargets(HTTP_URL, controller.getEnabledDisplays(),
        (w) => physicalRect(w.display, (r) => screen.dipToScreenRect(null, r)))
      : null),
    onChange: () => {
      if (shuttingDown) return;
      if (controller) updateTray(controller.getLayout());
      pushApp();
    },
  });
}

function createDesktopWindow(bounds) {
  const win = new BrowserWindow(desktopMode.windowOptions(bounds, { preload: VIEW_PRELOAD, partition: DESKTOP_PARTITION }));
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev, target) => {
    let origin = null;
    try { origin = new URL(target).origin; } catch { /* not a URL */ }
    if (origin !== HTTP_ORIGIN) ev.preventDefault();
  });
  return win;
}

// -- full screen and the home window ------------------------------------------------

// The screens that get a lyric window (and a glow): none unless full screen.
function enabledForWindows() {
  return fullScreen && controller ? controller.getEnabledDisplays() : [];
}

function setFullScreen(action) {
  if (shuttingDown || !controller) return;
  const layout = controller.getLayout();
  const t = appstate.fullScreenTransition({
    current: fullScreen,
    action,
    enabledCount: controller.getEnabledDisplays().length,
    layoutKnown: layout.source !== 'none',
  });
  notice = t.refused;
  if (t.fullScreen !== fullScreen) {
    fullScreen = t.fullScreen;
    log(fullScreen ? 'full screen on' : 'full screen off');
    if (fullScreen) windows.focusNextShown();
    windows.reconcile(enabledForWindows());
    displaysApi._notify();
  }
  const next = appstate.homeAfterTransition({ showHome: t.showHome, keepHome: prefs.get().keep_home_open });
  if (next === 'show') showHome();
  else if (next === 'hide' && home) home.hide();
  updateTray(controller.getLayout());
  pushApp();
}

function showHome() {
  if (!home || shuttingDown) return;
  home.show();
  // "How it works" closed from the next run on (not while the setup is open:
  // quitting half way through it shows the setup again next time).
  if (!setupOpen && !prefs.get().intro_seen) prefs.set({ intro_seen: true });
}

// The home window's close button. Returns true to let it close for real.
function onHomeClose() {
  const p = prefs.get();
  const a = appstate.closeHomeAction({ closeQuits: p.close_quits, noticeShown: p.close_notice_shown });
  if (a.action === 'quit') {
    app.quit();
    return false; // shutdown destroys it
  }
  home.hide();
  if (a.showNotice && IS_MAC) {
    try {
      new Notification({
        title: 'Afterglow is still running',
        body: 'It stays in the menu bar. Click the ring icon at the top right of the screen to open it again, or to quit.',
      }).show();
    } catch (err) {
      log(`notice failed: ${err.message}`);
    }
    prefs.set({ close_notice_shown: true });
  } else if (a.showNotice && tray && !tray.isDestroyed()) {
    try {
      tray.displayBalloon({
        title: 'Afterglow is still running',
        content: 'It stays in the tray. Click the tray icon for quick controls and to open it again, or right-click it to quit.',
        iconType: 'info',
      });
    } catch (err) {
      log(`tray notice failed: ${err.message}`);
    }
    prefs.set({ close_notice_shown: true });
  }
  return false;
}

// The shared Eclipse logo PNG as a data URL, for placeholders in home and flyout.
let logoCache = null;
function logoUrl() {
  if (!logoCache) logoCache = logoDataUrl(64);
  return logoCache;
}

function loadWhatsNewNotes() {
  return whatsnew.loadNotes(undefined, log, { lockScreenMode: Boolean(wallpaperMode) });
}

// Everything the home window shows besides the feed's own messages.
function pushApp() {
  if (!home || !controller || !prefs) return;
  const p = prefs.get();
  const state = {
    fullScreen,
    backend: backendState,
    screens: screensForHome(controller.getLayout(), lastMonitorsMsg),
    hotkeys: appstate.hotkeyRows(failedHotkeys),
    introOpen,
    setup: setupOpen,
    // the setup's preferences step (only while it runs: reading the login item isn't free)
    setupPrefs: setupOpen && settings ? setupPrefsState(settings.loginItemState(), p) : undefined,
    closeQuits: p.close_quits,
    // The looks starred in the page's gallery (lib/favourites.js), and whether this
    // platform can open Apple Music at all (the page shows the button or not).
    favourites: [...p.favourite_views],
    canOpenPlayer: player.canOpenPlayer(process.platform),
    mock: MOCK,
    port: PORT,
    notice,
    platform: process.platform,
    channel: CHANNEL.id,
    logo: logoUrl(),
    update: homeUpdate(),
    floating: floating ? floating.state() : null,
    lockScreenMode: wallpaperMode?.state() ?? null,
    desktop: desktop ? desktop.state() : null,
    version: app.getVersion(),
    whatsNew,
  };
  home.setApp(state);
  if (flyout) flyout.setApp(state);
}

// -- updates (lib/updates.js) ------------------------------------------------------

function createUpdater(p) {
  let mode = updates.updateMode({ platform: process.platform, packaged: app.isPackaged, mock: MOCK });
  const currentVersion = app.getVersion();
  const fetchFn = (url, opts) => net.fetch(url, opts);
  const openUrl = (url) => shell.openExternal(url);
  let engine = null;
  let reason = null;
  try {
    if (mode === 'install' && IS_MAC) {
      // Replaces its own Afterglow.app, if it may (lib/updates.js); else the download page.
      const bundle = updates.macBundlePath(process.execPath);
      reason = updates.macInstallBlocker({ bundle });
      if (reason) {
        mode = 'notify';
        log(`updates: download page only (${reason}: ${bundle})`);
      } else {
        engine = updates.macUpdateEngine({
          fetchFn, currentVersion, openUrl, arch: process.arch, bundle,
          workDir: path.join(os.homedir(), 'Library', 'Caches', 'com.afterglow.desktop.update'),
          quit: () => app.quit(), log,
        });
      }
    } else if (mode === 'install') {
      engine = updates.electronUpdaterEngine({ autoUpdater: require('electron-updater').autoUpdater, log, prerelease: CHANNEL.id === 'dev' });
    }
    if (mode === 'notify') engine = updates.releasePageEngine({ fetchFn, currentVersion, openUrl });
  } catch (err) {
    log(`updates: could not start the updater (${err.message})`);
  }
  return new updates.Updater({ mode: engine ? mode : 'off', currentVersion, engine, autoInstall: p.auto_update, beforeInstall: stopForUpdate, onInstallFailure: restartAfterFailedUpdate, reason, log });
}

// The home window's note: only when there is something to do.
function homeUpdate() {
  if (!updater) return null;
  const t = updates.updateText(updater.getState());
  return t.banner ? { text: t.banner, button: t.actionLabel } : null;
}

// "Check for updates…" in the tray (or the Mac app menu): no window shows the
// result, so a notification says it.
async function checkForUpdatesFromMenu() {
  if (!updater) return;
  const state = await updater.check({ manual: true });
  const t = updates.updateText(state);
  const body = state.status === 'up-to-date' ? `You have the latest version (${state.current}).` : t.line;
  notify('Afterglow updates', body);
}

function notify(title, body) {
  if (shuttingDown) return;
  try {
    if (IS_MAC || !tray || tray.isDestroyed()) new Notification({ title, body }).show();
    else tray.displayBalloon({ title, content: body, iconType: 'info' });
  } catch (err) {
    log(`notification failed: ${err.message}`);
  }
}

// IPC from the view pages (viewpreload.js): exit control, Esc, page ready.
function listenToViews() {
  // A lyric window's page; with { desktop: true } a desktop mode page counts too (those only
  // ask for the power state: nothing can click or type in them).
  const fromView = (ev, { desktop: orDesktop = false } = {}) => {
    const lyric = Boolean(windows) && windows.monitorIdFor(ev.sender) !== null;
    const onDesktop = orDesktop && Boolean(desktop) && desktop.monitorIdFor(ev.sender) !== null;
    if (!lyric && !onDesktop) return false;
    return senderAllowed(ev.senderFrame && ev.senderFrame.url, { origins: [HTTP_ORIGIN] });
  };
  ipcMain.on(CHANNELS.exitFullScreen, (ev) => {
    if (!fromView(ev)) return;
    log('leaving full screen (exit control)');
    actions.stopFullScreen();
  });
  ipcMain.on(CHANNELS.escape, (ev, arg) => {
    if (!fromView(ev)) return;
    const a = arg && typeof arg === 'object' ? arg : {};
    if (appstate.escapeAction({ pageOpen: a.pageOpen === true, defaultPrevented: a.defaultPrevented === true }) === 'exit') {
      log('leaving full screen (Esc)');
      actions.stopFullScreen();
    }
  });
  ipcMain.on(CHANNELS.viewReady, (ev) => {
    if (fromView(ev)) windows.markViewReady(ev.sender);
  });
  // A view asks for the power state as it loads (it decides its Quality "Auto" before
  // the first settings message); changes are pushed to every window (lib/power.js).
  ipcMain.on(power.CHANNELS.read, (ev) => {
    if (!fromView(ev, { desktop: true })) return;
    ev.sender.send(power.CHANNELS.state, powerWatch ? powerWatch.state() : null);
  });
}

// -- actions -------------------------------------------------------------------

const actions = {
  toggleFullScreen: () => setFullScreen('toggle'),
  stopFullScreen: () => setFullScreen('stop'),
  showHome: () => showHome(),
  toggleAll: () => controller && controller.toggleAll(),
  cycle: (n) => controller && controller.cycleView(n),
  setView: (n, view) => controller && controller.setView(n, view),
  openSettings: (arg) => settings && !shuttingDown && settings.open({ view: lookView(arg && typeof arg === 'object' ? arg.view : null) }),
  // The setup's screens step: { number, view } (checked here: it comes from a page).
  setViewFromHome: (arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    if (!Number.isInteger(a.number) || !VIEWS.includes(a.view)) return undefined;
    return controller && controller.showView(a.number, a.view);
  },
  // A look's own options changed in the home window's Customise popover:
  // { view, patch } (checked here and again in the settings window, which
  // saves it the way its own controls do).
  setViewOptions: (arg) => settings && !shuttingDown && settings.setViewOptions(arg),
  // The setup's last step (or "Skip setup"): { fullScreen } starts full screen.
  finishSetup: (arg) => {
    const start = Boolean(arg && typeof arg === 'object' && arg.fullScreen === true);
    setupOpen = false;
    introOpen = false;
    prefs.set({ setup_done: true, intro_seen: true });
    log(`first-time setup finished${start ? '; starting full screen' : ''}`);
    pushApp();
    if (start) setFullScreen('start');
    if (floating) floating.openOnStart(); // "Open when Afterglow starts", held back during the setup
  },
  // The setup's preferences step: { key, on }, checked by setupPrefChange (it comes from a
  // page). The same calls as the settings window's switches.
  setupPref: async (arg) => {
    const change = setupPrefChange(arg);
    if (!change || shuttingDown) return;
    if (change.login !== undefined) {
      if (settings) settings.setLoginItem(change.login);
    } else {
      await prefs.set(change.prefs);
      updater.setAutoInstall(prefs.get().auto_update);
      // The General page's switches are the same settings: an open settings window follows.
      if (settings) settings.send({ type: 'app_prefs', prefs: prefs.get() });
    }
    pushApp();
  },
  // "Run setup again" in "How it works".
  runSetup: () => {
    if (shuttingDown) return;
    setupOpen = true;
    if (fullScreen) setFullScreen('stop');
    pushApp();
    showHome();
  },
  // Restart now (Windows, downloaded), Download update (Windows, setting off),
  // Open download page (Mac).
  update: () => updater && !shuttingDown && updater.act(),
  control: (arg) => {
    const msg = controlMessage(arg);
    if (msg && feed) return feed.send(msg);
    return false;
  },
  // Floating lyrics: open or close it, and click-through on or off (the way out of
  // click-through when the window can't be clicked: this hotkey and the tray).
  toggleFloating: () => floating && !shuttingDown && floating.toggle(),
  toggleFloatingClickThrough: () => floating && !shuttingDown && floating.toggleClickThrough(),
  // Desktop mode on or off (Home, the tray); remembered, so it comes back the next time
  // Afterglow starts.
  toggleDesktop: () => {
    if (!desktop || shuttingDown) return undefined;
    const on = !desktop.state().on;
    desktop.setOn(on);
    return prefs.set({ desktop_lyrics: on });
  },
  checkForUpdates: () => checkForUpdatesFromMenu(),
  // "What's new" (home window, tray, Mac app menu): every version in this build's notes.
  showWhatsNew: () => {
    if (shuttingDown) return;
    whatsNew = whatsnew.historyState(whatsNew, loadWhatsNewNotes(), ++whatsNewId);
    pushApp();
    showHome();
  },
  // The page closed the What's new dialog ({ id }): an update's notes are now seen.
  whatsNewSeen: (arg) => {
    const id = arg && typeof arg === 'object' ? arg.id : null;
    const r = whatsnew.closedState(whatsNew, id);
    if (r.state === whatsNew) return;
    whatsNew = r.state;
    if (r.save) prefs.set({ last_seen_version: app.getVersion() });
    pushApp();
  },
  // "See everything that changed" ({ version }): that version's GitHub release page in
  // the browser. The URL is built from a checked X.Y.Z only (lib/whatsnew.js releaseUrl).
  openRelease: (arg) => {
    const url = whatsnew.releaseUrl(arg && typeof arg === 'object' ? arg.version : null);
    if (url) return shell.openExternal(url);
    return undefined;
  },
  // "Report a problem…" / "Suggest an idea…": the GitHub issue form in the browser.
  feedback: (kind) => shell.openExternal(feedback.issueUrl(kind, { version: app.getVersion(), platform: process.platform })),
  // "Open Apple Music" in the home window: the app itself (Windows: its Microsoft
  // Store page when it isn't installed). Logs and never throws (lib/player.js).
  openPlayer: () => player.openPlayer({ shell, childProcess, log }),
  // A star on a look in the home window's gallery: { view, on } (checked here: it
  // comes from a page). Saved with the app's other preferences (lib/appprefs.js).
  setFavourite: (arg) => {
    if (shuttingDown || !prefs) return undefined;
    const done = favourites.applyFavourite(prefs, arg);
    if (!done || !done.changed) return undefined;
    pushApp(); // the new list goes to the page at once; the file is written behind
    return done.saving;
  },
  quit: () => app.quit(),
};

const HOTKEY_ACTIONS = {
  toggleFullScreen: actions.toggleFullScreen,
  cycle1: () => actions.cycle(1),
  cycle2: () => actions.cycle(2),
  cycle3: () => actions.cycle(3),
  toggleAll: actions.toggleAll,
  openSettings: actions.openSettings,
  quit: actions.quit,
  lyricsEarlier: () => home?.nudgeSongTiming('earlier'),
  lyricsLater: () => home?.nudgeSongTiming('later'),
  toggleFloating: () => actions.toggleFloating(),
  floatingClickThrough: () => actions.toggleFloatingClickThrough(),
};

function registerHotkeys() {
  failedHotkeys = [];
  for (const { accel, action } of appstate.HOTKEYS) {
    const fn = HOTKEY_ACTIONS[action];
    const ok = globalShortcut.register(accel, () => {
      log(`hotkey ${accel}`);
      Promise.resolve(fn()).catch((err) => log(`${accel} failed: ${err.message}`));
    });
    if (!ok) {
      failedHotkeys.push(accel);
      log(`could not register ${accel} (another app is using it)`);
    }
  }
}

function createTray() {
  tray = new Tray(IS_MAC ? createMenuBarIcon(nativeImage) : createTrayIcon(nativeImage));
  tray.setToolTip(MOCK ? `${CHANNEL.name} (mock feed, port ${PORT})` : CHANNEL.name);
  // Windows: click opens the flyout (the quick panel), right-click the menu
  // (Windows shows it by itself). macOS: a click opens the menu, as menu bar icons do.
  if (!IS_MAC) tray.on('click', () => (flyout ? flyout.toggle(tray.getBounds()) : showHome()));
  tray.on('balloon-click', () => showHome());
  updateTray(controller.getLayout());
}

function updateTray(layout) {
  if (!tray || tray.isDestroyed()) return;
  const header = MOCK ? `${CHANNEL.name} - mock feed :${PORT}` : `${CHANNEL.name} - port ${PORT}`;
  const upd = updater ? updates.updateText(updater.getState()) : null;
  const template = [
    { label: header, enabled: false },
    { type: 'separator' },
    ...(upd && upd.tray ? [{ label: upd.tray, click: () => actions.update() }, { type: 'separator' }] : []),
    { label: 'Open Afterglow', click: () => actions.showHome() },
    {
      label: fullScreen ? 'Stop full screen' : 'Start full screen',
      accelerator: 'Ctrl+Alt+F',
      registerAccelerator: false,
      click: () => actions.toggleFullScreen(),
    },
    floatingMenu(),
    ...(desktop ? [{
      label: 'Lyrics on the desktop',
      type: 'checkbox',
      checked: desktop.state().on,
      click: () => actions.toggleDesktop(),
    }] : []),
    { type: 'separator' },
    {
      label: 'All screens on',
      type: 'checkbox',
      checked: layout.allEnabled,
      accelerator: 'Ctrl+Alt+A',
      registerAccelerator: false,
      click: () => actions.toggleAll(),
    },
    { type: 'separator' },
  ];
  if (layout.entries.length === 0) {
    template.push({ label: 'Waiting for screens…', enabled: false });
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
        label: 'Next look',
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
    { label: 'Check for updates…', enabled: Boolean(upd && upd.canCheck), click: () => actions.checkForUpdates() },
    { label: "What's new…", click: () => actions.showWhatsNew() },
    { label: 'Report a problem…', click: () => actions.feedback('bug') },
    { label: 'Suggest an idea…', click: () => actions.feedback('idea') },
    { type: 'separator' },
    { label: 'Quit Afterglow', accelerator: 'Ctrl+Alt+Q', registerAccelerator: false, click: actions.quit },
  );
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

// The tray's "Floating lyrics" submenu: open it, click-through, and its settings.
function floatingMenu() {
  const st = floating ? floating.state() : { open: false, clickThrough: false, fontSize: 28, opacity: 0.6, openOnStart: false };
  const keys = appstate.FLOATING_KEYS;
  return {
    label: 'Floating lyrics',
    submenu: [
      { label: st.open ? 'Close floating lyrics' : 'Open floating lyrics', accelerator: keys.toggle, registerAccelerator: false, click: () => actions.toggleFloating() },
      { label: 'Click-through (clicks go to the window underneath)', type: 'checkbox', checked: st.clickThrough, accelerator: keys.clickThrough, registerAccelerator: false, click: () => actions.toggleFloatingClickThrough() },
      { type: 'separator' },
      {
        label: 'Text size',
        submenu: floatingRules.FONT_SIZES.map((f) => ({ label: f.label, type: 'radio', checked: st.fontSize === f.px, click: () => floating && floating.setFontSize(f.px) })),
      },
      {
        label: 'Background',
        submenu: floatingRules.OPACITIES.map((o) => ({ label: o.label, type: 'radio', checked: st.opacity === o.value, click: () => floating && floating.setOpacity(o.value) })),
      },
      { label: 'Open when Afterglow starts', type: 'checkbox', checked: st.openOnStart, click: () => floating && floating.setOpenOnStart(!st.openOnStart) },
      { label: 'Move back to the main screen', click: () => floating && floating.resetPosition() },
    ],
  };
}

// macOS application menu (the menu bar while an Afterglow window is in front).
function buildMacMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'Afterglow',
      submenu: [
        { role: 'about', label: 'About Afterglow' },
        { label: 'Check for Updates…', enabled: updates.updateMode({ platform: process.platform, packaged: app.isPackaged, mock: MOCK }) !== 'off', click: () => actions.checkForUpdates() },
        { label: "What's New…", click: () => actions.showWhatsNew() },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => actions.openSettings() },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Afterglow' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: 'Quit Afterglow', accelerator: 'Cmd+Q', click: () => actions.quit() },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Open Afterglow', click: () => actions.showHome() },
        { label: 'Start or Stop Full Screen', accelerator: 'Ctrl+Alt+F', registerAccelerator: false, click: () => actions.toggleFullScreen() },
        { label: 'Open or Close Floating Lyrics', accelerator: appstate.FLOATING_KEYS.toggle, registerAccelerator: false, click: () => actions.toggleFloating() },
        { label: 'Floating Lyrics Click-Through', accelerator: appstate.FLOATING_KEYS.clickThrough, registerAccelerator: false, click: () => actions.toggleFloatingClickThrough() },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Report a Problem…', click: () => actions.feedback('bug') },
        { label: 'Suggest an Idea…', click: () => actions.feedback('idea') },
      ],
    },
  ]);
}

// macOS: the backend can't capture system audio itself; the app does and sends
// it in (audio/, lib/audiofeed.js). Windows captures in the backend. A
// development copy started from a terminal runs the capture as a separate app
// so macOS can allow it (lib/audiohelper.js explains).
function startAudioCapture() {
  const url = `ws://127.0.0.1:${PORT}/audio-in`;
  const mode = audioHelper.captureMode({ platform: process.platform, packaged: app.isPackaged, ppid: process.ppid, env: process.env });
  if (mode === 'helper') audioHelperRun = audioHelper.startHelper({ url, log });
  else if (mode === 'in-process') audioCapture.start({ url, log });
}

// -- shutdown --------------------------------------------------------------------

async function stopForUpdate() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (await shutdown() === false) {
    shuttingDown = false;
    showHome();
    return false;
  }
  backendStopped = true;
}

// Restart now stopped the windows, the tray and the backend, and then the
// installer handoff failed: the app would sit there with nothing open. Start a
// fresh copy (which checks for updates as usual) and say what happened.
function restartAfterFailedUpdate(err) {
  log(`updates: the update did not install (${err && err.message ? err.message : err}); starting Afterglow again`);
  shuttingDown = false;
  notify('Afterglow updates', `Afterglow couldn't install the update. It is still on version ${app.getVersion()}.`);
  try {
    app.relaunch();
  } catch (relaunchErr) {
    log(`could not start Afterglow again: ${relaunchErr.message}`);
  }
  app.exit(0);
}

function stopKaraoke() {
  if (feed) feed.send({ v: 1, type: 'set_karaoke', enabled: false });
}

async function shutdown() {
  log('quitting');
  if (IS_MAC && !MOCK) stopKaraoke();
  if (wallpaperMode) {
    await wallpaperMode.stop();
    if (wallpaperMode.state().active) await wallpaperMode.stop();
    if (wallpaperMode.state().active) {
      log(wallpaperMode.state().error);
      return false; // Keep the live wallpaper running so Stop can be retried.
    }
  }
  globalShortcut.unregisterAll();
  if (updater) {
    updater.stop();
  }
  if (powerWatch) powerWatch.stop();
  if (lockScreen) lockScreen.stop();
  if (desktop) desktop.setOn(false);
  if (settings) settings.stop();
  if (home) home.stop();
  if (flyout) flyout.stop();
  if (floating) floating.stop();
  if (IS_MAC && !MOCK) {
    powerMonitor.removeListener('suspend', stopKaraoke);
  }
  if (feed) feed.stop();
  audioCapture.stop();
  if (audioHelperRun) audioHelperRun.stop();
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
