// The tray flyout's page script runs end to end on a stand-in DOM: it must draw,
// tell the main process it is ready (or it never gets the app state and stays on
// "Starting…"), and draw the snapshot it then gets.
import test from "node:test";
import assert from "node:assert/strict";

// An element that accepts anything the page does to it.
function fakeElement(id = "") {
  const el = {
    id,
    hidden: false,
    textContent: "",
    className: "",
    title: "",
    dataset: {},
    children: [],
    style: { setProperty() {} },
    classList: { toggle() {}, add() {}, remove() {} },
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {},
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; },
    insertAdjacentHTML() {},
    querySelector() { return fakeElement(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { height: 300 }; },
    focus() {},
    clientHeight: 100,
    scrollHeight: 100,
  };
  return el;
}

test("flyout page draws, says it is ready, and shows the screens it is sent", async () => {
  const els = new Map();
  const byId = (id) => {
    if (!els.has(id)) els.set(id, fakeElement(id));
    return els.get(id);
  };
  let onMessage = null;
  let ready = 0;
  const errors = [];
  globalThis.document = {
    getElementById: byId,
    documentElement: fakeElement("html"),
    body: fakeElement("body"),
    activeElement: null,
    createElement: () => fakeElement(),
    querySelectorAll: () => [],
  };
  globalThis.window = {
    afterglowFlyout: {
      onMessage: (fn) => { onMessage = fn; },
      ready: () => { ready += 1; },
      action() {},
      size() {},
    },
  };
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.addEventListener = () => {};
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  try {
    await import("../flyout/renderer/flyout.mjs");
  } catch (err) {
    errors.push(err);
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  assert.deepEqual(errors, []);
  assert.equal(ready, 1, "the page must send ready, or it never gets the app state");
  assert.match(byId("title").textContent, /Starting/);

  onMessage({
    type: "snapshot",
    app: {
      backend: "running",
      screens: [
        { id: 1, number: 1, name: "Screen 1", displayName: "LG ULTRAGEAR", view: "aura", active: true },
        { id: 2, number: 2, name: "Screen 2", view: "map", active: false },
      ],
    },
    connected: true,
    status: null,
  });
  assert.doesNotMatch(byId("title").textContent, /Starting/);
  assert.equal(byId("go-title").textContent, "Show lyrics on screen 1");
  const rows = byId("rows").children;
  assert.equal(rows.length, 2);
  // Home's monitor names and look names, and the look's light on the row
  const text = (screen) => screen.children[0].children[1].children.map((el) => el.textContent);
  assert.deepEqual(text(rows[0]), ["LG ULTRAGEAR", "Aura"]);
  assert.deepEqual(text(rows[1]), ["Screen 2", "Map, off"]);
});
