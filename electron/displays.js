'use strict';
// Public API of the main process for other main-process modules (the glow overlay).
//
//   const displays = require('../displays');       // from electron/overlay/
//   displays.getEnabledDisplays()
//     -> [{ monitorId, number, name, display, bounds, view }]
//        monitorId: backend monitor id (or "display-<electron id>" when the feed
//                   has no `monitors` message), display: Electron Display,
//                   bounds: DIP rect for BrowserWindow, view: backend view name.
//   const off = displays.onEnabledDisplaysChanged((list) => { ... });  // off() to stop
//   displays.getBackendInfo() -> { port, httpUrl, wsUrl, mock } (null before start)
//
// Only screens that are active (shown) and matched to a connected display are
// listed, and only while full screen is on (the home window shows none: the
// glow follows the lyric windows). Listeners run after the main process has
// updated its own windows.

let controller = null;
let backendInfo = null;
let lastSignature = '[]';
const listeners = new Set();

function getEnabledDisplays() {
  return controller ? controller.getEnabledDisplays() : [];
}

function onEnabledDisplaysChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getBackendInfo() {
  return backendInfo ? { ...backendInfo } : null;
}

function signature(list) {
  return JSON.stringify(list.map((d) => [d.monitorId, d.bounds, d.view, d.display && d.display.id]));
}

// Called by main.js after its own windows are updated.
function _notify() {
  const list = getEnabledDisplays();
  const sig = signature(list);
  if (sig === lastSignature) return;
  lastSignature = sig;
  for (const fn of [...listeners]) {
    try {
      fn(list);
    } catch (err) {
      console.error('[afterglow] display listener failed:', err);
    }
  }
}

function _attach(c, info) {
  controller = c;
  backendInfo = info;
}

module.exports = { getEnabledDisplays, onEnabledDisplaysChanged, getBackendInfo, _attach, _notify };
