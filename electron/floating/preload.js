'use strict';
// Preload for the floating lyrics page (sandboxed, context-isolated). Exposes only:
//   window.afterglowFloating.onState(fn)   fn({fontSize, opacity, clickThrough, keys}) on every change
//   window.afterglowFloating.action(name)  'close' | 'clickThrough' | 'fontSmaller' | 'fontBigger'
//                                          | 'dragStart' | 'dragEnd' | 'resizeStart' | 'resizeEnd'
// Channel names: see floating/index.js (repeated here: a sandboxed preload
// can't require local files).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowFloating', {
  onState(fn) {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('floating:state', (_ev, state) => fn(state));
    ipcRenderer.send('floating:ready');
  },
  action(name) {
    ipcRenderer.send('floating:action', { action: String(name) });
  },
});
