'use strict';
// Preload for the view pages (sandboxed, context-isolated). Exposes only:
//   window.afterglow.isDesktopApp   true
//   window.afterglow.openSettings() open (or focus) the settings window
//   window.afterglow.cycleView()    next view on this page's monitor
// Channel names: see lib/settingsbridge.js (repeated here: a sandboxed
// preload can't require local files).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglow', {
  isDesktopApp: true,
  openSettings() {
    ipcRenderer.send('afterglow:open-settings');
  },
  cycleView() {
    ipcRenderer.send('afterglow:cycle-view');
  },
});
