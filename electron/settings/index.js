'use strict';
// Settings window (main process). One window at most; a second request
// focuses it. The page (renderer/) is a local file, so it can't open the
// backend's WebSocket (the backend only accepts local http pages, on
// purpose): this module relays the feed's `settings`, `monitors`, `status`
// and `track` messages to it, and its changes back as `set_settings`.
// Also handles window.afterglow.openSettings() / cycleView() from view pages.
// See README.md in electron/.

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  CHANNELS, FORWARD_TYPES, snapshotMessage, openViewMessage, updatesMessage, connectionMessage, setSettingsMessage,
  layoutChanges, monitorsForWindow, centredBounds, settingsSize, loginItemSpec, senderAllowed,
} = require('../lib/settingsbridge');
const { lookView } = require('../lib/views');
const { updateText } = require('../lib/updates');
const { PreviewCache, slotName } = require('./previewcache');
const { LIGHTS_CHANNELS, subscribeMessage, actionMessage } = require('./lights');

// The shared Eclipse logo PNG as a data URL, for the page's title bar fallback.
let logoCache = null;
function logoUrl() {
  if (!logoCache) {
    const { logoDataUrl } = require('../lib/trayicon');
    logoCache = logoDataUrl(64);
  }
  return logoCache;
}

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const MODEL_URL = pathToFileURL(path.join(__dirname, 'renderer', 'model.mjs')).href;

// The page takes Esc itself and reports back here (preload.js: escape). Not in
// lib/settingsbridge.js's CHANNELS, which another session owns; this file and preload.js are
// the only two places that name it.
const ESCAPE = 'settings:escape';

// How long the page gets to answer an Esc before the window closes anyway. Only a page that
// never answers runs out of time: a slow one (the review measured 350 ms) still says whether it
// used the key. A page that hung is usually worse than slow, and Electron names it: the window
// closes the moment the renderer is reported unresponsive (see rendererUnresponsive).
const ESCAPE_GRACE_MS = 2000;

// Esc closes the Settings window only when the page had nothing open to close. A page that
// never loaded (or crashed) cannot take the key at all, so that counts as nothing open.
function escapeClosesWindow({ pageReady = false, handled = false } = {}) {
  return !(pageReady === true && handled === true);
}

// did-start-navigation: true for a new document in the main frame (the page reloading), false for
// a preview iframe or a same-document change. Newer Electron passes one details object, older
// separate arguments.
function mainFrameReload(ev, isInPlace, isMainFrame) {
  const main = ev && typeof ev.isMainFrame === 'boolean' ? ev.isMainFrame : Boolean(isMainFrame);
  const sameDoc = ev && typeof ev.isSameDocument === 'boolean' ? ev.isSameDocument : Boolean(isInPlace);
  return main && !sameDoc;
}

class SettingsWindow {
  // feed: FeedClient, controller: Controller, windows: WindowManager (view
  // windows), httpOrigin: the backend's origin (view pages), icon: nativeImage.
  // prefs: PrefsStore (lib/appprefs.js), the app's own settings ("Start in
  // full screen", what closing the home window does); onPrefsChanged(prefs)
  // after the page changed one. updater: lib/updates.js Updater (Settings >
  // General shows the version, "Check for updates" and what it is doing).
  constructor({ feed, controller, windows, httpOrigin, mock = false, icon = null, log = () => {}, prefs = null, onPrefsChanged = () => {}, updater = null }) {
    this.feed = feed;
    this.controller = controller;
    this.windows = windows;
    this.httpOrigin = httpOrigin;
    this.mock = mock;
    this.icon = icon;
    this.log = log;
    this.prefs = prefs;
    this.onPrefsChanged = onPrefsChanged;
    this.updater = updater;
    this.win = null;
    this.pageReady = false;
    this.escapeSeq = 0; // the last Esc the window gave the page a number
    this.escapeWait = null; // the press waiting for the page's answer: { seq, timer }
    this.rendererHung = false; // Electron says the page stopped answering
    this.last = { settings: null, monitors: null, status: null, track: null };
    this.offs = [];
    this.sanitize = null;
    this.viewOptionPatch = null;
    this.pendingView = null; // a look's options to show as soon as the page is ready
    this.previewUrl = null;
    this.snapshots = null;
    this.previewCache = null;
    this.cachedPreviews = null;
    this.lightsWanted = false; // the page's Lights page is open: the feed's `lights` topic is on
  }

  // The still pictures kept on disk (userData/preview-cache), read once per window.
  diskCache() {
    if (!this.previewCache) {
      let dir = null;
      try {
        dir = path.join(this.app.getPath('userData'), 'preview-cache');
      } catch (err) {
        this.log(`settings: no folder for preview pictures: ${err.message}`);
        return null;
      }
      this.previewCache = new PreviewCache({ dir, version: this.app.getVersion() });
    }
    return this.previewCache;
  }

  loadCachedPreviews() {
    const cache = this.diskCache();
    this.cachedPreviews = cache
      ? cache.load().catch((err) => { this.log(`settings: could not read preview pictures: ${err.message}`); return []; })
      : Promise.resolve([]);
    return this.cachedPreviews;
  }

  start() {
    const { ipcMain, app } = require('electron');
    this.app = app;
    import(MODEL_URL).then((m) => {
      this.sanitize = m.sanitizePatch;
      this.viewOptionPatch = m.viewOptionPatch;
      this.previewUrl = m.previewUrl;
    })
      .catch((err) => this.log(`settings: could not load model.mjs: ${err.message}`));

    const onMessage = (msg) => {
      if (!FORWARD_TYPES.includes(msg.type)) return;
      if (msg.type === 'track') this.last.track = msg.track || null;
      else this.last[msg.type] = msg;
      // monitors: wait until main.js has given it to the controller.
      if (msg.type === 'monitors') setImmediate(() => this.sendMonitors());
      else this.send(msg);
    };
    // Lights (Settings > Lights): the backend sends `lights` only to a client that subscribed.
    const onLights = (msg) => this.send(msg);
    this.feed.on('lights', onLights);
    this.offs.push(() => this.feed.removeListener('lights', onLights));
    const onOpen = () => {
      this.send(connectionMessage(true));
      if (this.lightsWanted) this.feed.send(subscribeMessage(true)); // a new connection starts with no topics
    };
    const onClose = () => this.send(connectionMessage(false));
    const onLayout = () => this.sendMonitors();
    this.feed.on('message', onMessage);
    this.feed.on('open', onOpen);
    this.feed.on('close', onClose);
    this.controller.on('change', onLayout);
    this.offs.push(() => this.feed.removeListener('message', onMessage));
    this.offs.push(() => this.feed.removeListener('open', onOpen));
    this.offs.push(() => this.feed.removeListener('close', onClose));
    this.offs.push(() => this.controller.removeListener('change', onLayout));
    if (this.updater) {
      const onUpdates = () => this.send(updatesMessage(this.updater, updateText));
      this.updater.on('change', onUpdates);
      this.offs.push(() => this.updater.removeListener('change', onUpdates));
    }

    const fromPage = (ev) => this.win && !this.win.isDestroyed() && ev.sender === this.win.webContents;
    // A view window's own page: returns its monitor id, else null.
    const fromView = (ev) => {
      const id = this.windows ? this.windows.monitorIdFor(ev.sender) : null;
      if (id === null) return null;
      const frameUrl = ev.senderFrame && ev.senderFrame.url;
      return senderAllowed(frameUrl, { origins: [this.httpOrigin] }) ? id : null;
    };

    const on = (channel, fn) => {
      ipcMain.on(channel, fn);
      this.offs.push(() => ipcMain.removeListener(channel, fn));
    };
    on(CHANNELS.ready, async (ev) => {
      if (!fromPage(ev)) return;
      // Started when the window opened, so normally already read.
      const previews = await (this.cachedPreviews || this.loadCachedPreviews());
      this.cachedPreviews = null; // a reload reads them again (with the pictures made since)
      if (!fromPage(ev)) return;
      this.pageReady = true;
      this.send({ ...snapshotMessage({
        ...this.last,
        monitors: this.monitorsForPage(),
        connected: this.feed.connected,
        loginItem: this.loginItemState(),
        mock: this.mock,
        appPrefs: this.prefs ? this.prefs.get() : null,
        updates: updatesMessage(this.updater, updateText),
        previewOrigin: this.httpOrigin,
      }), logo: logoUrl(), platform: process.platform, previewActive: this.previewActive(), previewVisible: this.previewVisible(), previews });
      // A look's options asked for before the page was ready (the home window's Customise popover).
      this.showView(this.pendingView);
      this.pendingView = null;
    });
    ipcMain.handle('settings:preview-snapshot', async (ev, request) => {
      if (!fromPage(ev) || ev.senderFrame !== ev.sender.mainFrame || !this.previewVisible()
        || !this.feed.connected || !this.previewUrl || !request) return null;
      const { view, width, height, settings, clear, cacheKey } = request;
      const url = this.previewUrl(this.httpOrigin, view, { still: true, clear: clear === true });
      if (!url) return null;
      this.snapshots ??= new (require('./snapshot').PreviewSnapshot)();
      try {
        const src = await this.snapshots.capture(url, { width, height, settings: this.sanitize(settings).settings, clear: clear === true });
        const name = slotName(view, { width, height, clear: clear === true });
        if (src && name && typeof cacheKey === 'string') this.diskCache()?.put(name, cacheKey, src);
        return src;
      } catch (err) {
        if (this.previewVisible()) this.log(`settings preview capture failed: ${err.message}`);
        return null;
      }
    });
    this.offs.push(() => ipcMain.removeHandler('settings:preview-snapshot'));
    on('settings:stop-snapshots', (ev) => {
      if (fromPage(ev) && ev.senderFrame === ev.sender.mainFrame) this.snapshots?.stop();
    });
    // Esc, once the page has had it: it says whether it closed something (ESCAPE).
    on(ESCAPE, (ev, arg) => {
      if (!fromPage(ev)) return;
      this.escapeReply(arg);
    });
    ipcMain.handle(CHANNELS.appPrefs, async (ev, patch) => {
      if (!this.prefs) return null;
      if (!fromPage(ev)) return this.prefs.get();
      const ok = await this.prefs.set(patch);
      const prefs = this.prefs.get();
      // Even if saving failed: the value in memory (what the page shows) changed.
      this.onPrefsChanged(prefs);
      return { ...prefs, saved: ok };
    });
    this.offs.push(() => ipcMain.removeHandler(CHANNELS.appPrefs));
    // "Check for updates" and the button next to it (Restart now, Download update, Open download page).
    ipcMain.handle(CHANNELS.updates, async (ev, arg) => {
      if (!this.updater) return null;
      const action = arg && typeof arg === 'object' ? arg.action : null;
      if (fromPage(ev)) {
        if (action === 'check') this.updater.check({ manual: true });
        else if (action === 'act') this.updater.act();
      }
      return updatesMessage(this.updater, updateText);
    });
    this.offs.push(() => ipcMain.removeHandler(CHANNELS.updates));
    on(CHANNELS.set, (ev, patch) => {
      if (fromPage(ev)) this.apply(patch);
    });
    on(LIGHTS_CHANNELS.subscribe, (ev, wanted) => {
      if (fromPage(ev)) this.setLightsTopic(wanted === true);
    });
    on(LIGHTS_CHANNELS.action, (ev, arg) => {
      if (!fromPage(ev)) return;
      const msg = actionMessage(arg);
      if (!msg) return;
      // Never log the message: it is only an id or an address, but pairing is the user's business.
      if (!this.feed.send(msg)) this.log('settings: not connected; lights action not sent');
    });
    ipcMain.handle(CHANNELS.loginItem, (ev, arg) => {
      if (!fromPage(ev)) return this.loginItemState();
      return this.setLoginItem(Boolean(arg && arg.openAtLogin));
    });
    this.offs.push(() => ipcMain.removeHandler(CHANNELS.loginItem));
    on(CHANNELS.openSettings, (ev) => {
      if (fromView(ev) === null) return;
      this.open({ fromWebContents: ev.sender });
    });
    on(CHANNELS.cycleView, (ev) => {
      const id = fromView(ev);
      if (id === null) return;
      const entry = this.controller.getLayout().entries.find((e) => e.id === id);
      if (entry) Promise.resolve(this.controller.cycleView(entry.number)).catch((err) => this.log(`cycle view failed: ${err.message}`));
    });
  }

  // fromWebContents: centre on that window's display; otherwise on the
  // display under the mouse pointer (tray, hotkey). view: show that look's
  // own options on the Screens page (a checked look, or null).
  open({ fromWebContents = null, view = null } = {}) {
    const { BrowserWindow, screen } = require('electron');
    const wanted = lookView(view);
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      this.showView(wanted);
      return this.win;
    }
    let display = null;
    const owner = fromWebContents && BrowserWindow.fromWebContents(fromWebContents);
    if (owner && !owner.isDestroyed()) display = screen.getDisplayMatching(owner.getBounds());
    if (!display) display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const bounds = centredBounds(display.workArea, settingsSize(display.workArea));

    const win = new BrowserWindow({
      ...bounds,
      minWidth: 760,
      minHeight: 560,
      show: false,
      title: 'Afterglow settings',
      backgroundColor: '#07090d', // settings.css --bg
      autoHideMenuBar: true,
      // The page draws the title bar; the system's own buttons stay, on top of it (as in the home window).
      titleBarStyle: 'hidden',
      ...(process.platform === 'darwin'
        ? { titleBarOverlay: true, trafficLightPosition: { x: 14, y: 19 } }
        : { titleBarOverlay: { color: '#00000000', symbolColor: '#cfc8d2', height: 52 } }),
      ...(this.icon ? { icon: this.icon } : {}),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.win = win;
    this.pageReady = false;
    this.escapeSeq = 0; // a new page answers from the first press again
    this.rendererHung = false;
    this.clearEscapeWait();
    this.pendingView = wanted;
    this.loadCachedPreviews(); // read while the page loads
    win.setMenu(null);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev) => ev.preventDefault());
    // A reload of the page itself, not a preview iframe loading (those start loads too).
    wc.on('did-start-navigation', (ev, _url, isInPlace, isMainFrame) => {
      if (mainFrameReload(ev, isInPlace, isMainFrame)) {
        this.pageReady = false;
        this.rendererHung = false;
        this.clearEscapeWait(); // the page that was going to answer is gone
        this.setLightsTopic(false);
        this.snapshots?.stop();
      }
    });
    // Esc: the page takes it first (it closes an open dropdown, then reports back on ESCAPE).
    // This handler is only for a page that cannot take it: it never loaded, or it crashed.
    // Taking the key here with preventDefault would close the window with a dropdown open, and
    // take it from a native control the system is using it for (an IME cancelling a composition).
    wc.on('before-input-event', (_ev, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.alt || input.control || input.shift || input.meta) return;
      // A key the system is using (an IME cancelling a composition), or one held down (the first
      // press is the one that counts), is not a fresh Esc: neither closes the window.
      if (input.isAutoRepeat || input.isComposing) return;
      this.pressEscape();
    });
    // Electron's own word for a page that stopped answering. An Esc the page is sitting on is one
    // it will never answer, so the window closes now; afterwards the next Esc closes it at once,
    // rather than looking like a key that does nothing.
    win.on('unresponsive', () => this.rendererUnresponsive());
    win.on('responsive', () => this.rendererResponding());
    wc.on('console-message', (ev) => {
      if (ev && ev.level === 'error') this.log(`settings page error: ${ev.message}`);
    });
    wc.on('render-process-gone', (_ev, details) => {
      this.log(`settings page crashed (${details.reason}); reloading`);
      // The crash took the page's ability to answer Esc with it: until it has loaded again, an
      // Esc is the main process's to close the window with.
      this.pageReady = false;
      this.rendererHung = false;
      this.clearEscapeWait();
      if (!win.isDestroyed()) win.loadFile(PAGE).catch(() => {});
    });
    const previewActivity = () => {
      const active = this.previewActive();
      if (!this.previewVisible()) this.snapshots?.stop();
      this.send({ type: 'preview_activity', active, visible: this.previewVisible() });
    };
    for (const event of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore']) win.on(event, previewActivity);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds(bounds); // again: across displays with different scaling the first try can be off
      win.show();
      win.focus();
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.setLightsTopic(false);
        this.snapshots?.stop();
        this.clearEscapeWait();
        this.win = null;
        this.pageReady = false;
        this.rendererHung = false;
        this.pendingView = null;
      }
    });
    win.loadFile(PAGE).catch((err) => this.log(`settings page failed to load: ${err.message}`));
    this.log('settings window opened');
    return win;
  }

  previewActive() {
    return this.previewVisible() && this.win.isFocused();
  }

  previewVisible() {
    const win = this.win;
    return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
  }

  // Back in front of the view windows (one just opened full screen), without
  // taking focus.
  raise() {
    const win = this.win;
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.moveTop();
  }

  // Take the page to a look's own options on the Screens page (the home
  // window's Customise popover). Waits for the page when it is still loading.
  showView(view) {
    const wanted = lookView(view);
    if (!wanted) return false;
    if (!this.pageReady) {
      this.pendingView = wanted;
      return false;
    }
    this.send(openViewMessage(wanted));
    this.pendingView = null;
    return true;
  }

  apply(patch) {
    if (!this.sanitize) return;
    const msg = setSettingsMessage(patch, this.sanitize);
    if (!msg) return;
    if (!this.feed.send(msg)) {
      this.log('settings: not connected; change not sent');
      return;
    }
    this.log(`settings: ${JSON.stringify(msg.settings)}`);
    this.controller.noteSent(layoutChanges(msg.settings));
  }

  // A look's option change from the home window ({ view, patch }): only that
  // look's options pass (model.mjs viewOptionPatch), then the change is saved
  // the way the page's own controls save it.
  setViewOptions(arg) {
    if (!this.viewOptionPatch || !arg || typeof arg !== 'object') return false;
    const settings = this.viewOptionPatch(arg.view, arg.patch);
    if (!settings) return false;
    this.apply(settings);
    return true;
  }

  // Turn the feed's `lights` topic on or off (the Lights page is open or not).
  setLightsTopic(wanted) {
    if (this.lightsWanted === wanted) return;
    this.lightsWanted = wanted;
    this.feed.send(subscribeMessage(wanted)); // not connected: onOpen subscribes when it is
  }

  monitorsForPage() {
    return monitorsForWindow(this.last.monitors, this.controller.getLayout());
  }

  sendMonitors() {
    const m = this.monitorsForPage();
    if (m) this.send({ ...m, type: 'monitors' });
  }

  send(msg) {
    if (!this.pageReady || !this.win || this.win.isDestroyed()) return;
    try {
      this.win.webContents.send(CHANNELS.msg, msg);
    } catch {
      // window going away
    }
  }

  loginSpec() {
    return loginItemSpec({
      platform: process.platform,
      isPackaged: this.app.isPackaged,
      execPath: process.execPath,
      appPath: this.app.getAppPath(),
      mock: this.mock,
    });
  }

  loginItemState() {
    const spec = this.loginSpec();
    const label = spec.label || null;
    const platform = process.platform;
    if (!spec.supported) return { supported: false, openAtLogin: false, note: spec.note, label, platform };
    let openAtLogin = false;
    try {
      openAtLogin = Boolean(this.app.getLoginItemSettings({ path: spec.path, args: spec.args }).openAtLogin);
      if (!openAtLogin && spec.legacyArgs && this.app.getLoginItemSettings({ path: spec.path, args: spec.legacyArgs }).openAtLogin) {
        // Registered by an earlier version (without --launched-at-login):
        // still on; switch it to the new command line so it starts in the tray.
        this.app.setLoginItemSettings({ openAtLogin: false, path: spec.path, args: spec.legacyArgs });
        this.app.setLoginItemSettings({ openAtLogin: true, path: spec.path, args: spec.args });
        this.log('launch at startup: updated to start quietly in the tray');
        openAtLogin = true;
      }
    } catch (err) {
      this.log(`could not read the startup setting: ${err.message}`);
    }
    return { supported: true, openAtLogin, note: spec.note, label, platform };
  }

  setLoginItem(openAtLogin) {
    const spec = this.loginSpec();
    if (spec.supported) {
      try {
        if (!openAtLogin && spec.legacyArgs) this.app.setLoginItemSettings({ openAtLogin: false, path: spec.path, args: spec.legacyArgs });
        this.app.setLoginItemSettings({ openAtLogin, path: spec.path, args: spec.args });
        this.log(`launch at startup ${openAtLogin ? 'on' : 'off'}`);
      } catch (err) {
        this.log(`could not change the startup setting: ${err.message}`);
      }
    }
    const state = this.loginItemState();
    this.send({ type: 'login_item', ...state });
    return state;
  }

  // One Esc from the window (before-input-event). A page that cannot take the key, or one
  // Electron has reported unresponsive, gets the window closed from here; a live page is asked,
  // and the wait below closes it if no answer ever comes.
  pressEscape() {
    if (!this.pageReady || this.rendererHung) this.closeWindow();
    else this.waitForEscapeReply();
  }

  // Esc the page has to answer. Every press gets a number, and the page answers with the number
  // it was given (settings.mjs, preload.js): a late answer to an earlier press says nothing about
  // this one, so it can neither close the window nor keep it open. A page that hung after loading
  // would hold the window open for ever, so a press that is never answered gets ESCAPE_GRACE_MS
  // and then the window closes anyway (rendererUnresponsive cuts that short).
  waitForEscapeReply() {
    this.clearEscapeWait();
    const seq = ++this.escapeSeq;
    this.send({ type: 'escape_press', seq });
    this.escapeWait = {
      seq,
      timer: setTimeout(() => {
        this.escapeWait = null;
        this.log('settings: Esc went unanswered; closing the window');
        this.closeWindow();
      }, ESCAPE_GRACE_MS),
    };
    if (typeof this.escapeWait.timer.unref === 'function') this.escapeWait.timer.unref();
    return seq;
  }

  // The page's answer to a press: { handled, seq }. Only the answer to the press that is waiting
  // counts; an answer to an earlier one is dropped.
  escapeReply(arg) {
    const wait = this.escapeWait;
    if (!wait) return false; // nothing is waiting for it (a reload took the wait with it)
    const seq = arg && Number.isInteger(arg.seq) ? arg.seq : null;
    // A page that names an older press is answering one already given up on. A page that names
    // none (an older build, or the press number still on its way) is answering the one it saw.
    if (seq !== null && seq !== wait.seq) return false;
    this.clearEscapeWait();
    if (escapeClosesWindow({ pageReady: this.pageReady, handled: Boolean(arg && arg.handled) })) this.closeWindow();
    return true;
  }

  // The renderer stopped answering (BrowserWindow 'unresponsive'): the Esc it was given will never
  // be answered, so the window closes instead of waiting the grace out.
  rendererUnresponsive() {
    this.rendererHung = true;
    this.log('settings: the page stopped responding');
    if (this.escapeWait) this.closeWindow();
  }

  rendererResponding() {
    this.rendererHung = false;
  }

  clearEscapeWait() {
    if (!this.escapeWait) return;
    clearTimeout(this.escapeWait.timer);
    this.escapeWait = null;
  }

  // Esc with nothing open (or a page that could not take the key): close the window.
  closeWindow() {
    this.clearEscapeWait();
    if (this.win && !this.win.isDestroyed()) this.win.close();
  }

  stop() {
    for (const off of this.offs.splice(0)) {
      try {
        off();
      } catch {
        // ignore
      }
    }
    this.setLightsTopic(false);
    this.snapshots?.stop();
    this.clearEscapeWait();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { SettingsWindow, PAGE, PRELOAD, mainFrameReload, escapeClosesWindow, ESCAPE_GRACE_MS };
