// Settings window: the dropdown's own Esc handling (select.mjs), on a stand-in page. A held-down
// key and an IME's Esc are the control's, not the list's: only a fresh Esc closes it, and the key
// it closes on still reaches the page that reports it to the main process.
import test from "node:test";
import assert from "node:assert/strict";

import { createSelectController, closesMenu } from "../settings/renderer/select.mjs";

// Just enough of an element for the controller: listeners, attributes and the two flags close()
// writes.
function fakeEl(extra = {}) {
  const listeners = new Map();
  return {
    hidden: false,
    inert: false,
    dataset: {},
    style: {},
    attrs: {},
    children: [],
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener() {},
    listener: (type) => listeners.get(type),
    setAttribute(k, v) { this.attrs[k] = String(v); },
    querySelectorAll: () => [],
    querySelector: () => null,
    contains: () => false,
    replaceChildren() { this.children = []; },
    append(...kids) { this.children.push(...kids); },
    focus() {},
    ...extra,
  };
}

// A Settings page showing one open dropdown: the menu, the document and the window it listens to.
function openMenu() {
  const menuEl = fakeEl();
  const doc = {
    activeElement: null,
    listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); },
    listener(type) { return this.listeners.get(type); },
    createElement: () => fakeEl(),
  };
  const win = {
    listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); },
    listener(type) { return this.listeners.get(type); },
    setTimeout: () => 0,
    clearTimeout() {},
    getComputedStyle: () => ({ opacity: "1", borderTopLeftRadius: "20px" }),
  };
  const motion = { animate: () => null, reduced: false };
  createSelectController({ doc, win, menuEl, scrollRoot: null, motion });
  menuEl.hidden = false;
  menuEl.inert = false;
  return { menuEl, doc, win };
}

// A key press as the page sees it, with only what the handler reads.
function key(over = {}) {
  const press = { key: "Escape", prevented: false, ...over };
  press.preventDefault = () => { press.prevented = true; };
  return press;
}

test("only a fresh Esc closes a dropdown: a repeat and an IME's key do not", () => {
  assert.equal(closesMenu({ key: "Escape" }), true, "a press of its own");
  assert.equal(closesMenu({ key: "Escape", repeat: true }), false, "a held-down key only repeats");
  assert.equal(closesMenu({ key: "Escape", isComposing: true }), false, "an IME is cancelling a composition");
  assert.equal(closesMenu({ key: "Escape", keyCode: 229 }), false, "the keyCode a composing press carries");
  assert.equal(closesMenu({ key: "Escape", repeat: true, isComposing: true }), false);
  for (const other of ["a", "Enter", "ArrowDown", "Tab", "Escape "]) {
    assert.equal(closesMenu({ key: other }), false, other);
  }
});

test("the list's own handler leaves a repeat and an IME's Esc alone", () => {
  const { menuEl, doc } = openMenu();
  const item = fakeEl();
  menuEl.querySelectorAll = () => [item];
  doc.activeElement = item;
  const onKey = menuEl.listener("keydown");
  assert.ok(onKey, "the menu takes the key");

  for (const press of [key({ repeat: true }), key({ isComposing: true }), key({ keyCode: 229 })]) {
    onKey(press);
    assert.equal(press.prevented, false, "the control keeps the key");
    assert.equal(menuEl.hidden, false, "the list stays open");
  }
  const fresh = key();
  onKey(fresh);
  assert.equal(fresh.prevented, true, "a fresh Esc is the list's");
  assert.equal(menuEl.hidden, true, "and closes it");
});

test("the page's own handler closes the list on a fresh Esc only, and lets the key through", () => {
  // A list whose items are not focusable yet: the menu handler does nothing, the page's does.
  for (const press of [key({ repeat: true }), key({ isComposing: true }), key({ keyCode: 229 })]) {
    const { menuEl, doc } = openMenu();
    const onDoc = doc.listener("keydown");
    assert.ok(onDoc, "the page takes the key");
    onDoc(press);
    assert.equal(press.prevented, false, "a repeat or an IME's key is not the list's");
    assert.equal(menuEl.hidden, false, "so the list is still open");
  }

  const { menuEl, doc } = openMenu();
  const onDoc = doc.listener("keydown");
  const fresh = key();
  onDoc(fresh);
  assert.equal(fresh.prevented, true, "a fresh Esc closes the list");
  assert.equal(menuEl.hidden, true, "which is what it was for");
  // No stopPropagation anywhere: the page's own Esc handler (settings.mjs) still sees the key and
  // tells the main process it was used, so Settings stays open.
  assert.equal(fresh.stopPropagation, undefined, "the key is not swallowed");
  // A list already on its way out is closed: its Esc has been used, so the next one is the page's.
  assert.equal(menuEl.hidden, true, "a closed list is hidden");
  const later = key();
  onDoc(later);
  assert.equal(later.prevented, false, "and no longer takes the key");
});
