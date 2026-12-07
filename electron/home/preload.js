'use strict';
// Preload for the home page (sandboxed, context-isolated). Messages in from
// the main process, button actions out. Channel names: see
// lib/settingsbridge.js (repeated here: a sandboxed preload can't require
// local files).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowHome', {
  onMessage(fn) {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('home:msg', (_ev, msg) => fn(msg));
  },
  ready() {
    ipcRenderer.send('home:ready');
  },
  // 'toggleFullScreen' | 'openSettings' ({view}: open that look's options in Settings)
  // | 'quit' | 'setView' ({number, view})
  // | 'setViewOptions' ({view, patch}: one of that look's options changed in Customise)
  // | 'finishSetup' ({fullScreen}) | 'runSetup' | 'update' (the update note's button)
  // | 'control' ({command, ms?}) | 'songTiming' ({key, direction}) | 'toggleFloating'
  // | 'whatsNew' (show the whole history) | 'whatsNewSeen' ({id}: the What's new dialog closed)
  // | 'openRelease' ({version}: "See everything that changed", the GitHub release page)
  // | 'openPlayer' (open Apple Music) | 'setFavourite' ({view, on}: star or unstar a look)
  action(action, arg) {
    ipcRenderer.send('home:action', { action: String(action), arg: arg === undefined ? null : arg });
  },
});
