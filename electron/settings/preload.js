'use strict';
// Preload for the settings page (sandboxed, context-isolated). The page
// can't open the backend's WebSocket itself (it is a file:// page and the
// backend only accepts local http pages), so the main process relays: feed
// messages in, `set_settings` patches out. Channel names: see
// lib/settingsbridge.js.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowSettings', {
  onMessage(fn) {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('settings:msg', (_ev, msg) => fn(msg));
  },
  ready() {
    ipcRenderer.send('settings:ready');
  },
  setSettings(patch) {
    ipcRenderer.send('settings:set', patch);
  },
  previewSnapshot(request) {
    return ipcRenderer.invoke('settings:preview-snapshot', request);
  },
  stopSnapshots() {
    ipcRenderer.send('settings:stop-snapshots');
  },
  // Esc with nothing open on the page: ask the main process to close the window.
  escape() {
    ipcRenderer.send('settings:escape');
  },
  // Esc the page used itself (a dropdown closed, or another handler took the key): the press is
  // answered, so the window stays open even if the page hangs afterwards.
  escapeHandled() {
    ipcRenderer.send('settings:escape-handled');
  },
  setLaunchAtStartup(on) {
    return ipcRenderer.invoke('settings:login-item', { openAtLogin: Boolean(on) });
  },
  // The app's own settings (start in full screen, closing the home window quits).
  setAppPrefs(patch) {
    return ipcRenderer.invoke('settings:app-prefs', patch);
  },
  // Lights page (settings/lights.js): true while it is open turns the feed's `lights` topic on;
  // `lights` messages then arrive through onMessage. An action is {action: 'discover' | 'pair' | 'cancel' | 'forget' | 'identify' | 'govee_scan' | 'bluetooth_scan', ...}.
  lightsSubscribe(on) {
    ipcRenderer.send('settings:lights-subscribe', Boolean(on));
  },
  lightsAction(action) {
    ipcRenderer.send('settings:lights-action', action);
  },
  // 'check' (Check for updates) or 'act' (Restart now / Download update / Open download page).
  updates(action) {
    return ipcRenderer.invoke('settings:updates', { action: String(action) });
  },
  // Credits (General): the third-party notices that ship with the app, opened by the main
  // process in the user's own viewer. The page names no path: the app's one file is all it can
  // open. Resolves to '' when it opened, or to what went wrong.
  openNotices() {
    return ipcRenderer.invoke('settings:open-notices');
  },
});
