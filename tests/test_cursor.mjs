import { test } from "node:test";
import assert from "node:assert/strict";
import { autoHideCursor } from "../web/shared/cursor.js";

function emitter() {
  return {
    l: {},
    addEventListener(t, f) { (this.l[t] ||= new Set()).add(f); },
    removeEventListener(t, f) { this.l[t]?.delete(f); },
    dispatchEvent(ev) { [...(this.l[ev.type] || [])].forEach((f) => f(ev)); return true; },
    count() { return Object.values(this.l).reduce((n, s) => n + s.size, 0); },
  };
}

function setup() {
  const timers = new Map();
  let id = 0;
  globalThis.setTimeout = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
  globalThis.clearTimeout = (i) => { timers.delete(i); };
  globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  const win = emitter();
  const doc = emitter();
  const classes = new Set();
  const styles = [];
  doc.defaultView = win;
  doc.getElementById = (i) => styles.find((s) => s.id === i) || null;
  doc.createElement = () => ({});
  doc.head = { appendChild: (s) => styles.push(s) };
  const root = {
    ownerDocument: doc,
    classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); } },
  };
  const events = [];
  win.addEventListener("afterglow:idle", (e) => events.push(e.detail.idle));
  const advance = () => { const [k, t] = [...timers.entries()][0]; timers.delete(k); t.fn(); };
  return { win, doc, root, classes, styles, events, timers, advance };
}
const move = (w) => w.dispatchEvent({ type: "mousemove" });

test("visible at start, 2 s default, one style rule injected", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  assert.equal(c.isIdle(), false);
  assert.equal(s.classes.has("cursor-idle"), false);
  assert.equal([...s.timers.values()][0].ms, 2000);
  autoHideCursor({ target: s.root, idleMs: 500 });
  assert.equal(s.styles.length, 1);
  assert.match(s.styles[0].textContent, /cursor: none !important/);
});

test("idle after timeout, visible on movement, event once per change", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  s.advance();
  assert.equal(c.isIdle(), true);
  assert.ok(s.classes.has("cursor-idle"));
  move(s.win);
  move(s.win);
  assert.equal(c.isIdle(), false);
  assert.ok(!s.classes.has("cursor-idle"));
  assert.deepEqual(s.events, [true, false]);
});

test("movement restarts the timer", () => {
  const s = setup();
  autoHideCursor({ target: s.root });
  for (const t of ["mousemove", "mousedown", "wheel"]) {
    s.win.dispatchEvent({ type: t });
    assert.equal(s.timers.size, 1);
  }
});

test("leaving the window goes idle at once (the bar hides) and movement wakes it", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  assert.equal(c.isIdle(), false);
  s.doc.dispatchEvent({ type: "mouseleave" });
  assert.equal(s.timers.size, 0);
  assert.equal(c.isIdle(), true);
  assert.deepEqual(s.events, [true]);
  move(s.win);
  assert.equal(c.isIdle(), false);
});

test("a mouseout with no target element counts as leaving; one into another element does not", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  s.doc.dispatchEvent({ type: "mouseout", relatedTarget: {} });
  assert.equal(c.isIdle(), false);
  s.doc.dispatchEvent({ type: "mouseout", relatedTarget: null });
  assert.equal(c.isIdle(), true);
});

test("leaving the window while a hold is active keeps it awake", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  s.win.dispatchEvent({ type: "afterglow:hold-awake", detail: { hold: true } });
  s.doc.dispatchEvent({ type: "mouseleave" });
  assert.equal(c.isIdle(), false);
});

test("hold released after leaving: timer re-arms and the bar hides", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  s.win.dispatchEvent({ type: "afterglow:hold-awake", detail: { hold: true } });
  s.win.dispatchEvent({ type: "afterglow:hold-awake", detail: { hold: false } });
  s.advance();
  assert.equal(c.isIdle(), true);
});

test("dispose removes listeners and timer", () => {
  const s = setup();
  const c = autoHideCursor({ target: s.root });
  s.advance();
  c.dispose();
  assert.equal(s.win.count(), 1); // only the test's own idle listener
  assert.equal(s.doc.count(), 0);
  assert.equal(s.timers.size, 0);
  assert.equal(c.isIdle(), false);
  move(s.win);
  assert.equal(s.timers.size, 0);
});

test("hold-awake keeps it awake until every hold is released", () => {
  const { win, root, events, timers, advance } = setup();
  autoHideCursor({ target: root });
  advance();
  assert.deepEqual(events, [true]);
  const hold = (h) => win.dispatchEvent({ type: "afterglow:hold-awake", detail: { hold: h } });
  hold(true);
  assert.deepEqual(events, [true, false]);
  assert.equal(timers.size, 0);
  hold(true);
  move(win);                       // activity while held does not arm the timer
  assert.equal(timers.size, 0);
  hold(false);
  assert.equal(timers.size, 0);    // one hold left
  hold(false);
  assert.equal(timers.size, 1);    // released: the idle timer runs again
  advance();
  assert.deepEqual(events, [true, false, true]);
  hold(false);                     // an extra release does not go negative
  hold(true);
  assert.equal(timers.size, 0);
});
