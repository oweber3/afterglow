'use strict';
// The view preload needs Electron, so its corner control is run here in a small fake DOM: the
// buttons must not sit invisible in the tab order with their focus ring taken away.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const PRELOAD = path.join(__dirname, '..', 'viewpreload.js');

function makeEmitter() {
  const handlers = new Map();
  return {
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
    },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    dispatch(type, event = {}) {
      for (const fn of [...(handlers.get(type) || [])]) fn({ type, ...event });
    },
    listenerCount(type) { return handlers.get(type)?.size || 0; },
  };
}

function makeElement(tagName) {
  const classes = new Set();
  const el = {
    ...makeEmitter(),
    tagName: String(tagName).toUpperCase(),
    id: '',
    type: '',
    title: '',
    textContent: '',
    style: {},
    attrs: {},
    children: [],
    parentNode: null,
    setAttribute(name, value) { el.attrs[String(name)] = String(value); },
    getAttribute(name) { return Object.hasOwn(el.attrs, String(name)) ? el.attrs[String(name)] : null; },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    append(...nodes) {
      for (const n of nodes) {
        n.parentNode = el;
        el.children.push(n);
      }
    },
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === el) return true;
      return false;
    },
    blurCalled: 0,
    blur() {
      el.blurCalled++;
      if (el.parentNode && el.parentNode.activeElement === el) el.parentNode.activeElement = null;
    },
    attachShadow() {
      const root = makeElement('#shadow-root');
      root.host = el;
      el.shadowRoot = root;
      return root;
    },
  };
  return el;
}

// Load viewpreload.js with a fake window, document and timers; the corner control is added on
// DOMContentLoaded, as in the app.
function loadPreload() {
  const timers = new Map();
  let timerSeq = 0;
  const sent = [];
  let mutationCallback = null;

  const documentElement = makeElement('html');
  const document = {
    ...makeEmitter(),
    documentElement,
    getElementById: (id) => documentElement.children.find((c) => c.id === id) || null,
    createElement: (tag) => makeElement(tag),
    querySelector: () => null,
  };
  const window = { ...makeEmitter(), document };

  const electron = {
    contextBridge: { exposeInMainWorld() {} },
    ipcRenderer: {
      on() {},
      send(channel, payload) { sent.push({ channel, payload }); },
    },
  };

  class MutationObserver {
    constructor(fn) { mutationCallback = fn; }
    observe() {}
  }

  runInNewContext(readFileSync(PRELOAD, 'utf8'), {
    require: (name) => {
      if (name === 'electron') return electron;
      throw new Error(`unexpected require: ${name}`);
    },
    window,
    document,
    MutationObserver,
    console,
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });

  window.dispatch('DOMContentLoaded');
  const host = documentElement.children.find((c) => c.id === 'afterglow-exit-host');
  return {
    documentElement,
    window,
    host,
    shadow: host?.shadowRoot || null,
    buttons: host?.shadowRoot?.children || [],
    sent,
    runTimers() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.fn();
      }
      return timers.size;
    },
    pendingTimers: () => timers.size,
    // The page's cursor timer went idle (web/shared/cursor.js sets this class).
    idle() {
      documentElement.classList.add('cursor-idle');
      mutationCallback?.();
    },
  };
}

test('the full-screen corner buttons appear when the keyboard focuses them', () => {
  const s = loadPreload();
  assert.ok(s.host, 'the corner control is added');
  assert.deepEqual(s.buttons.map((b) => b.textContent), ['✕  Exit full screen', '⚙  Settings']);
  assert.equal(s.host.style.opacity, '0', 'hidden until the mouse or the keyboard asks for it');
  assert.equal(s.host.style.pointerEvents, 'none');
  // The page sees a key from a pill as one from this host (a closed shadow root), so it has to be
  // able to tell the control from the lyrics.
  assert.equal(s.host.getAttribute('data-afterglow-chrome'), 'corner-controls');

  // The pills keep the browser's focus ring: opacity hides them, not the outline.
  for (const btn of s.buttons) {
    assert.notEqual(btn.style.outline, 'none', `${btn.textContent} does not suppress its focus ring`);
  }

  // Tab lands on a pill: the control comes up for the keyboard, at once.
  const [exit, settings] = s.buttons;
  s.window.dispatch('keydown', { key: 'Tab', target: exit });
  s.shadow.dispatch('focusin', { target: exit });
  assert.equal(s.host.style.opacity, '1', 'a focused, invisible button would be a trap');
  assert.equal(s.host.style.pointerEvents, 'auto');

  // …and it stays up while focus is inside, past the mouse's 3 s hide and the cursor's idle.
  s.runTimers();
  assert.equal(s.host.style.opacity, '1', 'the 3 s hide does not take it from the keyboard');
  s.idle();
  assert.equal(s.host.style.opacity, '1', 'nor does the cursor going idle');

  // Focus leaves: the usual hide comes back.
  s.shadow.dispatch('focusout', { target: exit, relatedTarget: null });
  s.runTimers();
  assert.equal(s.host.style.opacity, '0');
  assert.equal(s.host.style.pointerEvents, 'none');

  // Moving from one pill to the other is still inside the control.
  s.shadow.dispatch('focusin', { target: exit });
  s.shadow.dispatch('focusout', { target: exit, relatedTarget: settings });
  s.runTimers();
  assert.equal(s.host.style.opacity, '1', 'focus moved to the other pill');
});

test('a click focuses a pill without keeping the corner control on screen', () => {
  const s = loadPreload();
  const [exit] = s.buttons;
  // The pointer goes down on a pill and the browser focuses it. A control already hidden that way
  // must not then stay up for it: only the keyboard's focus holds it.
  s.window.dispatch('pointerdown', { target: exit });
  s.shadow.dispatch('focusin', { target: exit });
  assert.equal(s.host.style.opacity, '0', 'a click does not hold the control up');
  s.runTimers();
  assert.equal(s.host.style.opacity, '0');

  // The keyboard does, as before.
  s.window.dispatch('keydown', { key: 'Tab', target: exit });
  s.shadow.dispatch('focusin', { target: exit });
  assert.equal(s.host.style.opacity, '1');
  s.runTimers();
  assert.equal(s.host.style.opacity, '1', 'the keyboard holds it past the 3 s hide');
});

test('a click ends the keyboard’s hold on the corner control', () => {
  const s = loadPreload();
  const [exit, settings] = s.buttons;
  // Tab reaches Exit and the keyboard holds the control up…
  s.window.dispatch('keydown', { key: 'Tab', target: exit });
  s.shadow.dispatch('focusin', { target: exit });
  s.runTimers();
  assert.equal(s.host.style.opacity, '1', 'the keyboard holds it up');

  // …then the mouse clicks the other pill: the control is the pointer's again, and goes with it.
  s.window.dispatch('pointerdown', { target: settings });
  s.shadow.dispatch('focusout', { target: exit, relatedTarget: settings });
  s.shadow.dispatch('focusin', { target: settings });
  settings.dispatch('mouseleave'); // the pointer leaves the pill
  assert.equal(s.pendingTimers(), 1, 'the mouse’s 3 s hide is armed');
  s.runTimers();
  assert.equal(s.host.style.opacity, '0', 'the old Tab does not keep it on screen');
});

test('a hidden corner control gives the keyboard back to the page', () => {
  const s = loadPreload();
  const [exit, settings] = s.buttons;
  // Pointer only: the mouse brings the control up, and the click on a pill focuses it.
  s.window.dispatch('mousemove');
  s.window.dispatch('pointerdown', { target: settings });
  s.shadow.dispatch('focusin', { target: settings });
  s.shadow.activeElement = settings;
  assert.equal(s.host.style.opacity, '1', 'a click does not hold it up, but the mouse has it up');

  settings.dispatch('mouseleave');
  s.runTimers();
  assert.equal(s.host.style.opacity, '0', 'the 3 s hide still takes it');
  assert.equal(settings.blurCalled, 1, 'and the pill loses the focus the click gave it');
  assert.equal(s.shadow.activeElement, null, 'so the page has it again: Space plays and pauses');

  // The keyboard’s own focus is left alone: the control only hides once focus is out of it.
  s.window.dispatch('keydown', { key: 'Tab', target: exit });
  s.shadow.dispatch('focusin', { target: exit });
  s.shadow.activeElement = exit;
  s.runTimers();
  assert.equal(exit.blurCalled, 0, 'a pill the keyboard is on keeps its focus');
});

test('the corner control still fades in with the mouse and reports its clicks once', () => {
  const s = loadPreload();
  const [exit] = s.buttons;
  exit.dispatch('mouseenter');
  assert.equal(s.host.style.opacity, '1');
  exit.dispatch('mouseleave');
  s.runTimers();
  assert.equal(s.host.style.opacity, '0', 'the mouse gets the old 3 s hide');

  exit.dispatch('click');
  assert.deepEqual(
    s.sent.filter((m) => m.channel === 'afterglow:exit-full-screen').map((m) => m.channel),
    ['afterglow:exit-full-screen'],
  );
  assert.equal(s.sent.filter((m) => m.channel === 'afterglow:view-ready').length, 1, 'the page still reports ready');
});
