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
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { this.listeners.click?.(); },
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
  const actions = [];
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
      action(...args) { actions.push(args); },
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

  onMessage({ type: "track", track: { id: "one", duration_ms: 100000, art_url: "http://127.0.0.1:8873/art/one.jpg" } });
  onMessage({ type: "playback", track_id: "one", position_ms: 14000, playing: true });
  onMessage({ type: "status", track_title: "Night Flight" });
  assert.equal(byId("art-img").hidden, false);
  assert.equal(byId("bar").hidden, false);
  onMessage({ type: "connection", connected: false });
  onMessage({ type: "connection", connected: true });
  onMessage({ type: "status", track_title: "Silver River" });
  assert.equal(byId("art-img").hidden, true, "an old cover never appears on a new connection");
  assert.equal(byId("bar").hidden, true, "wait for a fresh position");

  byId("rows").children[0].children[0].click();
  const choices = byId("rows").children[0].children[1].children;
  assert.deepEqual(choices.filter((el) => el.tabIndex === 0).map((el) => el.dataset.key), ["look-1-aura"]);
  const group = byId("rows").children[0].children[1];
  group.querySelectorAll = () => choices;
  let focused;
  for (const choice of choices) choice.focus = () => { focused = choice; };
  for (const key of ["ArrowLeft", "End"]) {
    group.listeners.keydown({ target: choices[0], key, preventDefault() {} });
    assert.equal(focused.dataset.key, "look-1-off");
    assert.deepEqual(actions, [], "browsing to Off must not close a lyric window");
  }
  focused.click();
  assert.deepEqual(actions, [["setView", { number: 1, view: "off" }]]);

  onMessage({ type: "app", screens: [{ id: 1, number: 1, active: false, view: "off" }] });
  assert.equal(byId("go").disabled, true, "an unavailable start action stays in the panel");
  onMessage({ type: "app", screens: [], hotkeys: [{ ok: true, keys: "Ctrl+Alt+F", label: "Full screen" }] });
  assert.equal(byId("go").disabled, true);
  assert.equal(byId("go-sub").textContent, "", "no start shortcut while looking for screens");
  onMessage({ type: "app", fullScreen: true });
  assert.equal(byId("go").disabled, false);
  assert.equal(byId("go-title").textContent, "Stop lyrics");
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
