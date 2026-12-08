'use strict';
// Home window vs full screen: the pure rules (no Electron). main.js applies
// what these return.
//
// "Full screen" = the lyric windows (one per active monitor) and the glow are
// showing. Otherwise the app shows the home window, or nothing (tray only).

// Added to the command line Windows runs at sign-in (see settingsbridge.js
// loginItemSpec), so the app knows it was started by "Launch at Windows startup".
const LOGIN_ARG = '--launched-at-login';

// macOS passes no arguments to login items: there `wasOpenedAtLogin` (from
// app.getLoginItemSettings()) says it instead.
function launchedAtLogin(argv, { wasOpenedAtLogin = false } = {}) {
  return Boolean(wasOpenedAtLogin) || (Array.isArray(argv) && argv.includes(LOGIN_ARG));
}

// AFTERGLOW_START=home|fullscreen forces the first screen (tests, screenshots).
function parseStartOverride(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'home') return 'home';
  if (v === 'fullscreen' || v === 'full-screen' || v === 'full_screen') return 'fullscreen';
  return null;
}

// The first-time setup (the home window's welcome steps): shown until it is
// finished or skipped once. An install from before the setup existed (the
// "How it works" panel was already seen) counts as set up.
function setupNeeded({ setupDone = false, introSeen = false } = {}) {
  return !setupDone && !introSeen;
}

// What to show when the app starts.
//   launchedAtLogin: started by "Launch at Windows startup" -> quietly, in the
//                    tray (no home window); full screen only if that setting is on.
//   startFullScreen: the "Start in full screen when Afterglow opens" setting.
//   setup:           the first-time setup is still to do -> the home window
//                    (where it runs), never straight into full screen.
// Returns { fullScreen, showHome }.
function startupMode({ launchedAtLogin: atLogin = false, startFullScreen = false, override = null, setup = false } = {}) {
  if (override === 'fullscreen') return { fullScreen: true, showHome: false };
  if (override === 'home') return { fullScreen: false, showHome: true };
  if (setup && !atLogin) return { fullScreen: false, showHome: true };
  const fullScreen = Boolean(startFullScreen) && !setup;
  if (atLogin) return { fullScreen, showHome: false };
  return { fullScreen, showHome: !fullScreen };
}

// Start / stop / toggle full screen.
//   current:     is full screen on now
//   action:      'start' | 'stop' | 'toggle'
//   enabledCount: screens that would show a lyric window
//   layoutKnown: the app knows its monitors yet (before that, starting is
//                allowed: windows open when the monitors arrive)
// Returns { fullScreen, showHome, refused } where refused is null or
// 'no-screens' (every screen is off: nothing would show, stay home and say so).
function fullScreenTransition({ current = false, action = 'toggle', enabledCount = 0, layoutKnown = true } = {}) {
  const want = action === 'start' ? true : action === 'stop' ? false : !current;
  if (!want) return { fullScreen: false, showHome: true, refused: null };
  if (layoutKnown && enabledCount === 0) return { fullScreen: false, showHome: true, refused: 'no-screens' };
  return { fullScreen: true, showHome: false, refused: null };
}

// What happens to the home window after a full-screen change.
//   showHome: from fullScreenTransition
//   keepHome: the "Keep the Afterglow window open with the lyrics" setting
// Returns 'show' (back home), 'keep' (full screen on, the home window stays
// as it is) or 'hide' (full screen on, the home window goes away).
function homeAfterTransition({ showHome = false, keepHome = false } = {}) {
  if (showHome) return 'show';
  return keepHome ? 'keep' : 'hide';
}

// Esc pressed on a lyric window. The view preload reports, for that key press:
//   pageOpen:         at the moment the key went down (before the page saw it),
//                     the page had something open that Esc closes (the album
//                     view's expanded cover: its overlay has aria-hidden="false",
//                     or any element marked data-afterglow-esc="open")
//   defaultPrevented: the page called preventDefault() on the Esc keydown
// So the album view collapses its cover first and a second Esc exits.
// Returns 'exit' (back to the home window) or 'page' (the page handled it).
function escapeAction({ pageOpen = false, defaultPrevented = false } = {}) {
  return pageOpen || defaultPrevented ? 'page' : 'exit';
}

// The home window's close button.
//   closeQuits:  the "Closing the home window quits Afterglow" setting
//   noticeShown: the one-time "still running in the tray" notice was shown
// Returns { action: 'quit' | 'hide', showNotice }.
function closeHomeAction({ closeQuits = false, noticeShown = false } = {}) {
  if (closeQuits) return { action: 'quit', showNotice: false };
  return { action: 'hide', showNotice: !noticeShown };
}

// The "How it works" panel: open on the first run, closed afterwards.
function introOpen({ introSeen = false } = {}) {
  return !introSeen;
}

// Hotkeys, for registration (main.js), the tray and the home window's
// "How it works" panel. Ctrl+Alt+F does not clash with the older S/A/1/2/3/Q.
const HOTKEYS = Object.freeze([
  { accel: 'Ctrl+Alt+F', action: 'toggleFullScreen', label: 'Start or stop full screen' },
  { accel: 'Ctrl+Alt+1', action: 'cycle1', label: 'Next view on monitor 1 (2, 3 the same)' },
  { accel: 'Ctrl+Alt+2', action: 'cycle2', label: null },
  { accel: 'Ctrl+Alt+3', action: 'cycle3', label: null },
  { accel: 'Ctrl+Alt+A', action: 'toggleAll', label: 'All monitors on or off' },
  { accel: 'Ctrl+Alt+S', action: 'openSettings', label: 'Open settings' },
  // Comma and period: [ and ] are typed with AltGr (= Ctrl+Alt) on many layouts,
  // and Ctrl+Alt+arrows rotate the screen on some graphics drivers.
  { accel: 'Ctrl+Alt+,', action: 'lyricsEarlier', label: 'This song: lyrics a bit earlier' },
  { accel: 'Ctrl+Alt+.', action: 'lyricsLater', label: 'This song: lyrics a bit later' },
  // L for lyrics, T for click-through: free in Windows and the other hotkeys.
  { accel: 'Ctrl+Alt+L', action: 'toggleFloating', label: 'Open or close floating lyrics' },
  { accel: 'Ctrl+Alt+T', action: 'floatingClickThrough', label: 'Floating lyrics: click-through on or off' },
  { accel: 'Ctrl+Alt+Q', action: 'quit', label: 'Quit Afterglow' },
]);
const FLOATING_KEYS = Object.freeze({ toggle: 'Ctrl+Alt+L', clickThrough: 'Ctrl+Alt+T' });

// An accelerator as the user's keyboard names it: "Ctrl+Alt+F" on Windows,
// "⌃⌥F" (Control, Option) on a Mac.
function keyLabel(accel, platform = process.platform) {
  if (platform !== 'darwin') return accel;
  const sym = { Ctrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Cmd: '⌘', Command: '⌘' };
  return String(accel).split('+').map((p) => sym[p] || p).join('');
}

// The rows the home window lists: [{ keys, label, ok }] (ok: registered).
// failed: accelerators that could not be registered (another app has them).
function hotkeyRows(failed = [], platform = process.platform) {
  const bad = new Set(failed);
  const rows = [];
  for (const h of HOTKEYS) {
    if (!h.label) continue;
    if (h.action === 'cycle1') {
      const keys = ['Ctrl+Alt+1', 'Ctrl+Alt+2', 'Ctrl+Alt+3'];
      rows.push({ keys: `${keyLabel('Ctrl+Alt+1', platform)} / 2 / 3`, label: 'Next view on monitor 1, 2 or 3', ok: keys.every((k) => !bad.has(k)) });
      continue;
    }
    rows.push({ keys: keyLabel(h.accel, platform), label: h.label, ok: !bad.has(h.accel) });
  }
  rows.push({ keys: 'Esc', label: 'On a lyric screen: back to this window (album view: closes the big cover first)', ok: true });
  return rows;
}

module.exports = {
  LOGIN_ARG,
  launchedAtLogin,
  parseStartOverride,
  setupNeeded,
  startupMode,
  fullScreenTransition,
  homeAfterTransition,
  escapeAction,
  closeHomeAction,
  introOpen,
  HOTKEYS,
  FLOATING_KEYS,
  keyLabel,
  hotkeyRows,
};
