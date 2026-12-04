'use strict';
// Preload for the tray flyout page (sandboxed, context-isolated). Messages in from
// the main process, button actions and the page's height out. Channel names: see
// lib/settingsbridge.js (repeated here: a sandboxed preload can't require local files).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowFlyout', {
  onMessage(fn) {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('flyout:msg', (_ev, msg) => fn(msg));
  },
  ready() {
    ipcRenderer.send('flyout:ready');
  },
  // 'toggleFullScreen' | 'setView' ({number, view}) | 'openHome' | 'openSettings' | 'quit' | 'close' | 'toggleFloating'
  action(action, arg) {
    ipcRenderer.send('flyout:action', { action: String(action), arg: arg === undefined ? null : arg });
  },
  // The page's content height, so the window fits it.
  size(height) {
    ipcRenderer.send('flyout:size', { height: Number(height) });
  },
});
