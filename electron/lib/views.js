'use strict';
// View names, folders, URLs and the cycle order. Pure functions, no Electron.

// Order used by Ctrl+Alt+1..3 and the tray. Matches the backend's view names.
const VIEWS = ['kinetic', 'bubbles', 'constellation', 'ribbon', 'neon', 'cascade', 'lens', 'aura', 'glass', 'notifications', 'liquid', 'album_art', 'off'];

// Backend view name -> folder under web/views/. Anything not listed uses its own name.
const FOLDERS = { album_art: 'album' };

const LABELS = {
  kinetic: 'Kinetic',
  bubbles: 'Bubbles',
  constellation: 'Constellation',
  ribbon: 'Ribbon',
  neon: 'Neon',
  cascade: 'Cascade',
  lens: 'Lens',
  aura: 'Aura',
  glass: 'Glass',
  notifications: 'Notifications',
  liquid: 'Liquid',
  album_art: 'Album art',
  off: 'Off',
};

// A view name we are willing to put in a URL. Keeps a bad config value from
// turning into a path like "../../x".
function isSafeViewName(view) {
  return typeof view === 'string' && /^[a-z0-9_]{1,40}$/.test(view);
}

// A look the settings window can open on (its own options): a view, not "off";
// null for anything else (a value from a page, which is not trusted).
function lookView(view) {
  return typeof view === 'string' && view !== 'off' && VIEWS.includes(view) ? view : null;
}

function viewFolder(view) {
  return FOLDERS[view] || view;
}

// monitorId (optional): the monitor this window is on. It goes in the address (?monitor=<id>), which is how
// the view's player bar knows which monitor its view switcher changes (web/shared/controlbar.js).
function viewUrl(baseUrl, view, monitorId) {
  if (!isSafeViewName(view) || view === 'off') return null;
  const url = `${baseUrl.replace(/\/+$/, '')}/views/${viewFolder(view)}/`;
  return typeof monitorId === 'string' && monitorId ? `${url}?monitor=${encodeURIComponent(monitorId)}` : url;
}

// Next view in the cycle. An unknown view starts the cycle from the top.
function nextView(view) {
  const i = VIEWS.indexOf(view);
  return VIEWS[(i + 1) % VIEWS.length];
}

function viewLabel(view) {
  return LABELS[view] || String(view);
}

// Same defaults as the backend (afterglow/config.py default_view):
// main screen = kinetic, portrait = bubbles, any other = album_art.
function defaultViewForDisplay(display) {
  if (display.primary) return 'kinetic';
  const r = display.physical || display.bounds;
  if (r && r.height > r.width) return 'bubbles';
  return 'album_art';
}

module.exports = { VIEWS, isSafeViewName, lookView, viewFolder, viewUrl, nextView, viewLabel, defaultViewForDisplay };
