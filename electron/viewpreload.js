'use strict';
// Preload for the view pages (sandboxed, context-isolated). Exposes only:
//   window.afterglow.isDesktopApp     true
//   window.afterglow.openSettings()   open (or focus) the settings window
//   window.afterglow.cycleView()      next view on this page's monitor
//   window.afterglow.exitFullScreen() close the lyric windows, back to the home window
//   window.afterglow.power.get()      { onBattery, hot } this computer's power, or null
//                                     while the app hasn't said (the views' Quality
//                                     "Auto" reads it: web/shared/quality.js)
//   window.afterglow.power.onChange(fn)  fn(state) on every change; returns unsubscribe
// and adds, without any help from the view itself:
//   - Esc leaves full screen (back to the home window). A page that uses Esc
//     for itself keeps it: if, when the key goes down, the page has something
//     open (an element with aria-hidden="false", e.g. the album view's
//     expanded cover, or one marked data-afterglow-esc="open"), or the page
//     calls preventDefault() on that Esc, this press is the page's and the
//     next one exits. main.js makes the decision (lib/appstate.js escapeAction).
//   - Small "Exit full screen" and "Settings" buttons in the top-left corner
//     that fade in when the mouse moves and hide again with the page's cursor
//     idle timer (the .cursor-idle class from web/shared/cursor.js), or after 3 s.
//     Opacity leaves them in the tab order, so they also come up when the
//     keyboard's focus is in them and stay up while it is (a click focuses one
//     too, and that must not keep it on screen: the pointer ends the keyboard's
//     hold, and a hidden control takes the focus back to the page, so Space is
//     the player's again); their focus ring is the browser's own (no
//     outline: none). Their host carries data-afterglow-chrome, so the page can
//     tell a control from the lyrics.
// Channel names: see lib/settingsbridge.js and lib/power.js (repeated here: a
// sandboxed preload can't require local files).

const { contextBridge, ipcRenderer } = require('electron');

// -- power (lib/power.js: the main process owns the state and pushes changes) ----------

const POWER_READ = 'afterglow:power-read';
const POWER_STATE = 'afterglow:power';

let powerState = null; // null: the app hasn't reported yet (a browser, or too early)
const powerListeners = new Set();

function setPower(report) {
  const next = report && typeof report === 'object'
    ? { onBattery: report.onBattery === true, hot: report.hot === true }
    : null;
  const same = next === null ? powerState === null
    : Boolean(powerState) && powerState.onBattery === next.onBattery && powerState.hot === next.hot;
  powerState = next;
  if (same) return;
  for (const fn of [...powerListeners]) {
    try {
      fn(next);
    } catch (err) {
      console.error(err);
    }
  }
}

ipcRenderer.on(POWER_STATE, (_ev, report) => setPower(report));
ipcRenderer.send(POWER_READ); // the page asks for the quality before it is made: answer at once

contextBridge.exposeInMainWorld('afterglow', {
  isDesktopApp: true,
  openSettings() {
    ipcRenderer.send('afterglow:open-settings');
  },
  cycleView() {
    ipcRenderer.send('afterglow:cycle-view');
  },
  exitFullScreen() {
    ipcRenderer.send('afterglow:exit-full-screen');
  },
  power: {
    // A copy each call: the page can't reach into this context.
    get: () => (powerState ? { ...powerState } : null),
    onChange(fn) {
      if (typeof fn !== 'function') return () => {};
      powerListeners.add(fn);
      return () => powerListeners.delete(fn);
    },
  },
});

// -- Esc ---------------------------------------------------------------------------

const ESC_OPEN_SELECTOR = '[aria-hidden="false"], [data-afterglow-esc="open"]';

function plainEscape(e) {
  return e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.repeat;
}

// Capture phase on window: runs before any of the page's own key handlers,
// so "something was open" is read before the page closes it.
window.addEventListener('keydown', (e) => {
  if (!plainEscape(e)) return;
  let pageOpen = false;
  try {
    pageOpen = Boolean(document.querySelector(ESC_OPEN_SELECTOR));
  } catch {
    pageOpen = false;
  }
  // After every handler has run: did the page take it?
  setTimeout(() => {
    ipcRenderer.send('afterglow:escape', { pageOpen, defaultPrevented: Boolean(e.defaultPrevented) });
  }, 0);
}, true);

// -- exit control ---------------------------------------------------------------------

const HIDE_AFTER_MS = 3000;

function addExitControl() {
  if (!document.documentElement || document.getElementById('afterglow-exit-host')) return;
  const host = document.createElement('div');
  host.id = 'afterglow-exit-host';
  // A key pressed on a pill comes out of the closed shadow root retargeted to this host: the marker
  // lets the page see a control (web/shared/controlbar.js leaves Space and the arrow keys alone there).
  host.setAttribute('data-afterglow-chrome', 'corner-controls');
  // Inline styles (CSSOM), so a page's Content-Security-Policy can't block them.
  Object.assign(host.style, {
    position: 'fixed', top: '14px', left: '14px', zIndex: '2147483647',
    opacity: '0', transition: 'opacity .35s ease', pointerEvents: 'none',
  });
  const root = host.attachShadow({ mode: 'closed' });
  const pill = (label, title, channel) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.title = title;
    // The app windows' look (settings.css): flat grey, thin border, small corners. No
    // outline: none here: a keyboard focus must keep the browser's ring.
    Object.assign(btn.style, {
      font: '400 12px "Segoe UI", system-ui, sans-serif', color: '#d4d4d4',
      background: 'rgba(30, 30, 30, .92)', border: '1px solid #454545',
      borderRadius: '3px', padding: '5px 12px', cursor: 'pointer', marginRight: '6px',
    });
    btn.addEventListener('mouseenter', () => { btn.style.background = '#353535'; btn.style.color = '#f2f2f2'; hovering = true; show(); });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'rgba(30, 30, 30, .92)'; btn.style.color = '#d4d4d4'; hovering = false; arm(); });
    btn.addEventListener('click', () => ipcRenderer.send(channel));
    return btn;
  };
  root.append(
    pill('✕  Exit full screen', 'Back to the Afterglow window (Esc)', 'afterglow:exit-full-screen'),
    pill('⚙  Settings', 'Open Afterglow settings', 'afterglow:open-settings'),
  );
  // Keep clicks on the button away from the page (the album view's cover etc.).
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'wheel']) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  document.documentElement.append(host);

  let visible = false;
  let hovering = false;
  let focused = false;
  let timer = null;
  function setVisible(v) {
    if (visible === v) return;
    visible = v;
    host.style.opacity = v ? '1' : '0';
    host.style.pointerEvents = v ? 'auto' : 'none';
    // Gone from the screen, gone from the keyboard too: the focus a click left on a pill would keep
    // the page's Space with that button (pressing a control nobody can see) instead of the song.
    if (!v) dropFocus();
  }
  function dropFocus() {
    const active = root.activeElement;
    if (active && typeof active.blur === 'function') active.blur();
  }
  function arm() {
    clearTimeout(timer);
    if (!hovering && !focused) timer = setTimeout(() => setVisible(false), HIDE_AFTER_MS);
  }
  function show() {
    setVisible(true);
    arm();
  }
  window.addEventListener('mousemove', show, { passive: true, capture: true });
  document.addEventListener('mouseleave', () => { if (!hovering && !focused) setVisible(false); });
  // Tab reaches these buttons while they are transparent: show the control for the keyboard, and
  // keep it up for as long as the keyboard's focus is inside it. Only the keyboard's: a pointer click
  // focuses a pill too, and the control must go again with the mouse's own rules, not stay up for a
  // click long since made.
  let lastInput = 'pointer';
  window.addEventListener('keydown', () => { lastInput = 'keyboard'; }, true);
  window.addEventListener('pointerdown', () => {
    lastInput = 'pointer';
    // The keyboard's hold ends where the pointer takes over: Tab to a pill, then click the other one,
    // and the control must go with the mouse again instead of staying up for that old Tab.
    if (!focused) return;
    focused = false;
    arm();
  }, { capture: true, passive: true });
  root.addEventListener('focusin', () => {
    if (lastInput !== 'keyboard') return;
    focused = true;
    clearTimeout(timer);
    setVisible(true);
  });
  root.addEventListener('focusout', (e) => {
    if (e && e.relatedTarget && root.contains(e.relatedTarget)) return; // the other button
    focused = false;
    arm();
  });
  // Hide together with the cursor when the page's idle timer fires.
  new MutationObserver(() => {
    if (document.documentElement.classList.contains('cursor-idle') && !hovering && !focused) setVisible(false);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    addExitControl();
  } finally {
    ipcRenderer.send('afterglow:view-ready');
  }
});
