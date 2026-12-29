// The tray flyout's page script runs end to end on a stand-in DOM: it must draw,
// tell the main process it is ready (or it never gets the app state and stays on
// "Starting…"), and draw the snapshot it then gets.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
  let visibility;
  globalThis.document = {
    hidden: false,
    addEventListener(type, fn) { if (type === "visibilitychange") visibility = fn; },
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
  let tick;
  globalThis.setInterval = fn => { tick = fn; return 0; };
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

  const bar = byId("bar");
  document.hidden = true;
  bar.hidden = "unchanged";
  onMessage({ type: "playback", playing: true, position_ms: 4000 });
  tick?.();
  assert.equal(bar.hidden, "unchanged", "a hidden flyout receives state without painting");
  document.hidden = false;
  globalThis.setInterval = () => 0;
  try { visibility(); } finally { globalThis.setInterval = realSetInterval; }
  assert.equal(bar.hidden, true, "refresh immediately on return");
});

test("the screens list fades its bottom edge while a look row is cut off below", () => {
  const read = (file) => readFileSync(new URL(`../flyout/renderer/${file}`, import.meta.url), "utf8");
  const css = read("flyout.css");
  const page = read("index.html");
  const js = read("flyout.mjs");
  // The list the page reaches, the room under its last row, and the cue itself.
  assert.match(page, /<section class="screens" id="screens"/, "an id the page can find it by");
  assert.match(css, /\.screens \{[^}]*scroll-padding-block-end: var\(--ag-space-18\)/);
  assert.match(css, /\.screens\.has-more \{\s*-webkit-mask-image: linear-gradient\(var\(--ag-black\)/, "in tokens, not a raw colour");
  assert.match(css, /\.screens\.has-more \{[^}]*var\(--ag-space-24\)/, "the fade covers the last row's height");
  // Set from the real measurement (Home's hasMoreBelow), on scroll and whenever the rows change.
  assert.match(js, /const scroller = \$\("screens"\)/);
  assert.match(js, /classList\.toggle\("has-more", hasMoreBelow\(scroller\)\)/);
  assert.match(js, /scroller\.addEventListener\("scroll", syncScrollCue/);
  assert.match(js, /syncScrollCue\(\);\r?\n\}/, "once the rows are built");
});
