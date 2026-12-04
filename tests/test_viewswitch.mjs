// The view button shared by the player bar and the Album screen (mountViewSwitch in web/shared/controlbar.js),
// and that the Album screen uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountViewSwitch, VIEW_CYCLE } from "../web/shared/controlbar.js";

function makeEl(tag) {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(), nodeType: 1, children: [], dataset: {}, hidden: false, textContent: "", innerHTML: "", parentNode: null,
    style: new Proxy({}, { get: (t, k) => (k === "setProperty" ? () => {} : t[k]), set: (t, k, v) => { t[k] = v; return true; } }),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    get className() { return [...classes].join(" "); },
    set title(v) { attrs.title = String(v); },
    get title() { return attrs.title || ""; },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k.startsWith("data-")) el.dataset[k.slice(5)] = String(v);
    },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    append(...ns) { for (const n of ns) { n.parentNode = el; el.children.push(n); } },
    appendChild(n) { n.parentNode = el; el.children.push(n); return n; },
    addEventListener(t, fn) { (listeners[t] ||= new Set()).add(fn); },
    removeEventListener(t, fn) { listeners[t]?.delete(fn); },
    dispatchEvent(ev) { for (const fn of [...(listeners[ev.type] || [])]) fn(ev); },
    listenerCount: () => Object.values(listeners).reduce((n, s) => n + s.size, 0),
    focus() { el.focused = true; },
    blur() { el.blurred = (el.blurred || 0) + 1; },
    getBoundingClientRect: () => ({ left: 0, right: 10, width: 10, top: 0, height: 10 }),
  };
  return el;
}

function setup({ monitors = [{ id: "M1", view: "neon" }], monitorId = "M1" } = {}) {
  const win = makeEl("win");
  const doc = { createElement: makeEl, getElementById: () => ({}), head: makeEl("head"), documentElement: makeEl("html"), body: makeEl("body"), defaultView: win };
  win.document = doc;
  win.location = { search: "" };
  win.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
  const holds = [];
  win.addEventListener("afterglow:hold-awake", (e) => holds.push(e.detail.hold));
  const sent = [];
  const monitorListeners = new Set();
  const ag = {
    monitors: { monitors },
    setSettings: (p) => { sent.push(p); return true; },
    on: (ev, fn) => { if (ev === "monitors") monitorListeners.add(fn); return () => monitorListeners.delete(fn); },
  };
  const wrap = makeEl("div");
  const button = makeEl("button");
  wrap.appendChild(button);
  const timers = [];
  const sw = mountViewSwitch(ag, button, {
    document: doc, window: win, monitorId,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
  });
  return { win, doc, ag, wrap, button, sw, sent, holds, timers, monitorListeners };
}

test("shows only with a monitor entry, titled with the next view", () => {
  const s = setup();
  assert.equal(s.wrap.hidden, false);
  assert.equal(s.button.title, "Next view: Cascade (right-click for all views)");
  assert.equal(s.button.getAttribute("aria-label"), "Next view: Cascade");
  assert.equal(s.button.getAttribute("aria-haspopup"), "menu");
  assert.equal(s.button.getAttribute("aria-expanded"), "false");
  // the view changes under it: the title follows
  s.ag.monitors = { monitors: [{ id: "M1", view: "cascade" }] };
  for (const fn of s.monitorListeners) fn();
  assert.equal(s.button.title, "Next view: Lens (right-click for all views)");
  s.sw.destroy();
  const none = setup({ monitorId: null });
  assert.equal(none.wrap.hidden, true);
  const unknown = setup({ monitorId: "NOPE" });
  assert.equal(unknown.wrap.hidden, true);
  // a client that cannot change settings (no desktop app, no backend) shows nothing
  const noSet = setup();
  delete noSet.ag.setSettings;
  noSet.sw.render();
  assert.equal(noSet.wrap.hidden, true);
});

test("a click goes to the next view of its own monitor, wrapping around", () => {
  const s = setup();
  s.button.dispatchEvent({ type: "click", detail: 1 });
  assert.deepEqual(s.sent, [{ monitors: { M1: { view: "cascade" } } }]);
  assert.equal(s.button.blurred, 1, "a mouse click does not leave the button focused");
  const last = setup({ monitors: [{ id: "M1", view: VIEW_CYCLE[VIEW_CYCLE.length - 1] }] });
  last.button.dispatchEvent({ type: "click", detail: 0 });
  assert.deepEqual(last.sent, [{ monitors: { M1: { view: VIEW_CYCLE[0] } } }]);
  assert.equal(last.button.blurred, undefined, "a keyboard click keeps focus");
});

test("right-click, long press and Up/Down open the list of all views; Esc and a pick close it", () => {
  const s = setup();
  const menu = s.sw.menu;
  assert.equal(menu.hidden, true);
  let prevented = 0;
  s.button.dispatchEvent({ type: "contextmenu", preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(menu.hidden, false);
  assert.equal(s.button.getAttribute("aria-expanded"), "true");
  assert.equal(menu.dataset.afterglowEsc, "open");
  assert.deepEqual(s.holds, [true], "the screen stays awake while it is open");
  assert.deepEqual(menu.children.map((i) => i.dataset.view), VIEW_CYCLE);
  assert.equal(menu.children.find((i) => i.dataset.view === "neon").getAttribute("aria-checked"), "true");
  assert.equal(menu.children[VIEW_CYCLE.indexOf("neon")].focused, true, "focus starts on the current view");
  s.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {}, target: menu.children[0] });
  assert.equal(menu.hidden, true);
  assert.equal(s.button.focused, true, "focus returns to the button");
  assert.deepEqual(s.holds, [true, false]);
  // keyboard: ArrowDown opens, then a pick switches and closes
  s.button.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {} });
  assert.equal(menu.hidden, false);
  menu.children.find((i) => i.dataset.view === "glass").dispatchEvent({ type: "click" });
  assert.deepEqual(s.sent, [{ monitors: { M1: { view: "glass" } } }]);
  assert.equal(menu.hidden, true);
  // the view already on screen changes nothing
  s.button.dispatchEvent({ type: "contextmenu", preventDefault() {} });
  menu.children.find((i) => i.dataset.view === "neon").dispatchEvent({ type: "click" });
  assert.equal(s.sent.length, 1);
  // a long press opens it and the click that follows does not also switch
  s.button.dispatchEvent({ type: "pointerdown", button: 0 });
  const press = s.timers.find((t) => t.fn && t.ms === 500);
  assert.ok(press);
  press.fn();
  assert.equal(menu.hidden, false);
  s.button.dispatchEvent({ type: "pointerup" });
  s.button.dispatchEvent({ type: "click", detail: 1 });
  assert.equal(s.sent.length, 1);
});

test("the menu closes by itself when the window loses its monitor, and destroy cleans up", () => {
  const s = setup();
  s.button.dispatchEvent({ type: "contextmenu", preventDefault() {} });
  s.ag.monitors = { monitors: [] };
  for (const fn of s.monitorListeners) fn();
  assert.equal(s.sw.menu.hidden, true);
  assert.equal(s.wrap.hidden, true);
  s.sw.destroy();
  assert.equal(s.button.listenerCount(), 0);
  assert.equal(s.monitorListeners.size, 0);
  assert.equal(s.win.listenerCount(), 1, "only the test's own hold-awake listener is left");
});

test("onOpen and onChange tell the player bar about the menu", () => {
  const calls = [];
  const s = setup();
  s.sw.destroy();
  const win = s.win;
  const button = makeEl("button");
  const wrap = makeEl("div");
  wrap.appendChild(button);
  const sw = mountViewSwitch(s.ag, button, { document: s.doc, window: win, monitorId: "M1", onOpen: () => calls.push("open"), onChange: (o) => calls.push(o) });
  sw.open();
  sw.close(false);
  assert.deepEqual(calls, ["open", true, false]);
});

test("the Album screen uses it: one view button, in the toolbar, the shared one", () => {
  const html = readFileSync(new URL("../web/views/album/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../web/views/album/album.js", import.meta.url), "utf8");
  assert.equal(html.match(/id="tView"/g).length, 1);
  assert.match(html, /<div id="toolbar"[^>]*>\s*<div class="ag-cb-wrap" id="tViewWrap" hidden><button type="button" class="tb" id="tView"/);
  assert.match(js, /import \{ mountViewSwitch \} from "\.\.\/\.\.\/shared\/controlbar\.js"/);
  assert.match(js, /mountViewSwitch\(ag, \$\("tView"\), \{ icon: true \}\)/);
  assert.doesNotMatch(js, /cycleView/, "no second, desktop-only view button");
});
