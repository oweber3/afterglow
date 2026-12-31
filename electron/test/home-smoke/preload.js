'use strict';
// The Home page's bridge (home/preload.js) with a made-up app state instead of main.js.
const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--home-smoke='));
const { platform, lockActive } = JSON.parse(arg.slice('--home-smoke='.length));
const app = {
  fullScreen: false, backend: 'running', setup: false, introOpen: false, closeQuits: false, favourites: [],
  canOpenPlayer: true, mock: false, port: 8765, notice: null, platform, channel: 'dev', logo: '', update: null,
  floating: { open: false }, lockScreenMode: platform === 'darwin' ? { active: lockActive, busy: false, error: '' } : null,
  version: '1.0.0', whatsNew: null, hotkeys: [],
  screens: [{ id: 'm1', number: 1, name: 'Screen', displayName: 'Built-in Display', primary: true, view: 'off',
    active: false, x: 0, y: 0, width: 1512, height: 982 }],
};

window.addEventListener('error', (e) => ipcRenderer.send('smoke:error', `${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => ipcRenderer.send('smoke:error', `rejection: ${e.reason?.stack || e.reason}`));

let handler;
// Let the hidden-window checks deliver the same updates as the desktop bridge.
contextBridge.exposeInMainWorld('sendHomeMessage', (msg) => handler(msg));
contextBridge.exposeInMainWorld('afterglowHome', {
  onMessage(fn) { handler = fn; },
  ready() {
    setTimeout(() => handler?.({ type: 'snapshot', app, connected: false, status: null, track: null, playback: null, settings: null }), 50);
    // the lyrics service answers a moment later, as it does at start-up
    setTimeout(() => handler?.({ type: 'connection', connected: true }), 400);
  },
  action(action, a) { ipcRenderer.send('smoke:action', [String(action), a === undefined ? null : a]); },
});
