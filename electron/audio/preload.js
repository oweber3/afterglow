'use strict';
// Bridge for the hidden audio capture page (sandboxed, context-isolated):
// sample blocks, state changes and log lines out. Nothing comes in.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('afterglowAudio', {
  samples(buf) {
    if (buf instanceof ArrayBuffer) ipcRenderer.send('audio:samples', buf);
  },
  state(name) {
    ipcRenderer.send('audio:state', String(name));
  },
  log(text) {
    ipcRenderer.send('audio:log', String(text));
  },
});
