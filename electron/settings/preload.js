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
  setLaunchAtStartup(on) {
    return ipcRenderer.invoke('settings:login-item', { openAtLogin: Boolean(on) });
  },
  // The app's own settings (start in full screen, closing the home window quits).
  setAppPrefs(patch) {
    return ipcRenderer.invoke('settings:app-prefs', patch);
  },
  // 'check' (Check for updates) or 'act' (Restart now / Download update / Open download page).
  updates(action) {
    return ipcRenderer.invoke('settings:updates', { action: String(action) });
  },
});
