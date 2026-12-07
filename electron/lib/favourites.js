'use strict';
// The looks a user starred in the home window's gallery: a list of view ids,
// saved in the app's own preferences (lib/appprefs.js, `favourite_views`).
// Pure functions, no Electron.
//
// The ids are the backend's view names (lib/views.js VIEWS). "Off" is a switch,
// not a look, so it is never a favourite. Anything else found in config.json
// (an older build's id, a hand-edited name) is dropped when it is read.

const { VIEWS } = require('./views');

const FAVOURITE_VIEWS = VIEWS.filter((v) => v !== 'off');

function isFavouriteView(view) {
  return typeof view === 'string' && FAVOURITE_VIEWS.includes(view);
}

// Any value from config.json as a list of favourites: known views only, no
// repeats, in the order they were added. Never throws.
function sanitizeFavourites(value) {
  const out = [];
  if (!Array.isArray(value)) return out;
  for (const view of value) {
    if (isFavouriteView(view) && !out.includes(view)) out.push(view);
  }
  return out;
}

// The list with `view` starred (`on`) or unstarred, everything else in place.
// An unknown view leaves the list as it is. Always returns a new list.
function withFavourite(list, view, on) {
  const cur = sanitizeFavourites(list);
  if (!isFavouriteView(view)) return cur;
  const starred = cur.includes(view);
  if (on && !starred) return [...cur, view];
  if (!on && starred) return cur.filter((v) => v !== view);
  return cur;
}

// Are these the same favourites, in the same order?
function sameFavourites(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// The home page's 'setFavourite' argument ({ view, on }) -> { view, on }, or
// null when it names no known look or `on` isn't a boolean.
function favouriteChange(arg) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return null;
  if (!isFavouriteView(arg.view) || typeof arg.on !== 'boolean') return null;
  return { view: arg.view, on: arg.on };
}

// main.js's 'setFavourite': the page's argument against the saved list (a
// PrefsStore, lib/appprefs.js). Returns { favourites, changed, saving } — saving
// is the store's promise when the list was written, null when it didn't change —
// or null when the argument names no known look.
function applyFavourite(prefs, arg) {
  const change = favouriteChange(arg);
  if (!change || !prefs) return null;
  const current = sanitizeFavourites(prefs.get().favourite_views);
  const next = withFavourite(current, change.view, change.on);
  if (sameFavourites(current, next)) return { favourites: current, changed: false, saving: null };
  return { favourites: next, changed: true, saving: prefs.set({ favourite_views: next }) };
}

module.exports = {
  FAVOURITE_VIEWS, isFavouriteView, sanitizeFavourites, withFavourite, sameFavourites, favouriteChange, applyFavourite,
};
