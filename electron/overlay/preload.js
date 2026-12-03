'use strict';
// Bridge for the glow page (sandboxed, context-isolated): feed messages in,
// a "ready" signal out. Nothing else is exposed.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowOverlay', {
  onMessage(fn) {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('overlay:msg', (_ev, msg) => fn(msg));
  },
  ready() {
    ipcRenderer.send('overlay:ready');
  },
});
