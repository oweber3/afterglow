'use strict';
// Settings > Lights, main-process side (pure, no Electron): the IPC channels and the feed messages.
// The page asks for the `lights` topic while its Lights page is open and sends `lights_action`s;
// everything it sends is checked here first. The preload repeats the channel names (a sandboxed
// preload can't require local files); test/lights.test.js checks they match.

const LIGHTS_CHANNELS = Object.freeze({
  subscribe: 'settings:lights-subscribe', // page -> main: true while the Lights page is open
  action: 'settings:lights-action',       // page -> main: {action, ...}
});

// The `subscribe` message (it replaces the client's topic list, so [] ends the subscription).
function subscribeMessage(on) {
  return { v: 1, type: 'subscribe', topics: on ? ['lights'] : [] };
}

const BRIDGE_ID = /^[0-9a-f]{6,32}$/i;
const TARGET_ID = /^[\w.:\-]{1,128}$/;
const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
const STRIP_ID = /^ble:([0-9A-F]{2}(:[0-9A-F]{2}){5}|[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12})$/;
const unit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1;

// A Bluetooth strip's options, keeping only the valid ones (the backend checks again).
function stripPrefs(arg) {
  const out = {};
  if (typeof arg.label === 'string' && arg.label.length <= 40) out.label = arg.label;
  if (['rgb', 'rbg', 'grb'].includes(arg.order)) out.order = arg.order;
  if (['keep', 'off'].includes(arg.on_stop)) out.on_stop = arg.on_stop;
  if (unit(arg.warmth)) out.warmth = arg.warmth;
  if (unit(arg.tint)) out.tint = arg.tint;
  return out;
}

// A home network address (RFC1918, link-local) or a .local name. The backend checks again.
function isHomeHost(host) {
  if (typeof host !== 'string' || host.length > 120) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const p = host.split('.').map(Number);
    if (p.some((n) => n > 255)) return false;
    return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
  }
  const labels = host.split('.');
  return labels.length >= 2 && labels[labels.length - 1].toLowerCase() === 'local' && labels.every((l) => LABEL.test(l));
}

// The `lights_action` message for the page's request, or null if it isn't one we send.
function actionMessage(arg) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return null;
  const base = { v: 1, type: 'lights_action' };
  switch (arg.action) {
    case 'discover':
    case 'cancel':
    case 'forget':
    case 'govee_scan':
    case 'bluetooth_scan':
      return { ...base, action: arg.action };
    case 'pair':
      if (typeof arg.bridge_id === 'string' && BRIDGE_ID.test(arg.bridge_id)) return { ...base, action: 'pair', bridge_id: arg.bridge_id };
      if (isHomeHost(arg.host)) return { ...base, action: 'pair', host: arg.host };
      return null;
    case 'bluetooth_identify':
    case 'bluetooth_forget':
      return typeof arg.target === 'string' && STRIP_ID.test(arg.target) ? { ...base, action: arg.action, target: arg.target } : null;
    case 'bluetooth_match':
      return typeof arg.target === 'string' && STRIP_ID.test(arg.target) && typeof arg.on === 'boolean'
        ? { ...base, action: 'bluetooth_match', target: arg.target, on: arg.on } : null;
    case 'bluetooth_set': {
      if (typeof arg.target !== 'string' || !STRIP_ID.test(arg.target)) return null;
      const prefs = stripPrefs(arg);
      return Object.keys(prefs).length ? { ...base, action: 'bluetooth_set', target: arg.target, ...prefs } : null;
    }
    case 'identify':
      return typeof arg.target === 'string' && TARGET_ID.test(arg.target) ? { ...base, action: 'identify', target: arg.target } : null;
    default:
      return null;
  }
}

module.exports = { LIGHTS_CHANNELS, subscribeMessage, actionMessage, isHomeHost };
