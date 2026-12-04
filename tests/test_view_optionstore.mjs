// Run: node --test tests/test_view_optionstore.mjs
// The option store shared (as copies) by the Kinetic, Neon and Ribbon views: where each option's
// value comes from, and the local bridge until the backend knows the keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { AfterglowClient } from "../web/shared/client.js";
import { validValue, resolveOptions, splitPatch, createOptionStore } from "../web/views/kinetic/optionstore.js";

const SPECS = [
  { key: "demo_card", label: "Card", kind: "choice", values: [{ value: "always" }, { value: "start" }, { value: "off" }], default: "always" },
  { key: "demo_blur", label: "Blur", kind: "toggle", default: true },
];

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}
function client() {
  const ag = new AfterglowClient({ autoConnect: false });
  ag.sent = [];
  ag._send = (o) => { ag.sent.push(o); return true; };
  return ag;
}
const settingsMsg = (fields) => ({ v: 1, type: "settings", lyrics_offset_ms: 0, ...fields });

test("the copies in kinetic, neon and ribbon are the same file", () => {
  const read = (v) => readFileSync(new URL(`../web/views/${v}/optionstore.js`, import.meta.url), "utf8");
  const base = read("kinetic");
  for (const v of ["neon", "ribbon"]) {
    if (!existsSync(new URL(`../web/views/${v}/optionstore.js`, import.meta.url))) continue;
    assert.equal(read(v), base, `${v}/optionstore.js differs from kinetic's`);
  }
});

test("valid values: choices from the list, switches from booleans or URL words", () => {
  assert.equal(validValue(SPECS[0], "start"), "start");
  assert.equal(validValue(SPECS[0], "Start"), undefined);
  assert.equal(validValue(SPECS[0], 3), undefined);
  for (const v of [true, "1", "on", "true"]) assert.equal(validValue(SPECS[1], v), true);
  for (const v of [false, "0", "off", "false"]) assert.equal(validValue(SPECS[1], v), false);
  assert.equal(validValue(SPECS[1], "yes"), undefined);
});

test("URL over backend (only for keys it knows) over local over default", () => {
  const params = new URLSearchParams("demo_card=off&demo_blur=bogus");
  assert.deepEqual(resolveOptions(SPECS), { demo_card: "always", demo_blur: true });
  assert.deepEqual(resolveOptions(SPECS, { local: { demo_card: "start", demo_blur: false } }), { demo_card: "start", demo_blur: false });
  // the backend's value is used only once it has shown it knows the key
  assert.deepEqual(resolveOptions(SPECS, { settings: { demo_card: "off" }, local: { demo_card: "start" } }).demo_card, "start");
  assert.deepEqual(resolveOptions(SPECS, { settings: { demo_card: "off" }, known: new Set(["demo_card"]), local: { demo_card: "start" } }).demo_card, "off");
  // a known key with a bad value falls back to the default, not the local copy
  assert.equal(resolveOptions(SPECS, { settings: { demo_card: "x" }, known: new Set(["demo_card"]), local: { demo_card: "start" } }).demo_card, "always");
  const r = resolveOptions(SPECS, { params, local: { demo_card: "start", demo_blur: false } });
  assert.deepEqual(r, { demo_card: "off", demo_blur: false }, "a bad URL value is ignored");
});

test("a patch splits into backend keys and this view's unknown keys", () => {
  assert.deepEqual(splitPatch(SPECS, { demo_card: "off", accent_color: "album" }, new Set()),
    { backend: { accent_color: "album" }, local: { demo_card: "off" } });
  assert.deepEqual(splitPatch(SPECS, { demo_card: "off" }, new Set(["demo_card"])), { backend: { demo_card: "off" }, local: null });
  assert.deepEqual(splitPatch(SPECS, { demo_card: "nope" }, new Set()), { backend: null, local: null });
});

test("store: a choice the backend does not know is kept locally and announced", () => {
  const ag = client();
  const storage = memoryStorage();
  const store = createOptionStore(ag, SPECS, { view: "demo", storage });
  ag._handle(settingsMsg({ accent_color: "album" }));   // an older backend: no demo_ keys
  const seen = [];
  store.on((v) => seen.push(v.demo_card));
  store.panelClient.setSettings({ demo_card: "start", accent_color: "#ff0000" });
  assert.equal(store.values.demo_card, "start");
  assert.deepEqual(seen, ["start"]);
  assert.deepEqual(JSON.parse(storage.dump()["afterglow.demo.options"]), { demo_card: "start" });
  assert.deepEqual(ag.sent, [{ type: "set_settings", settings: { accent_color: "#ff0000" } }], "only the backend's key is sent");
  // a new window reads the saved choice
  const again = createOptionStore(client(), SPECS, { view: "demo", storage });
  assert.equal(again.values.demo_card, "start");
});

test("store: once the backend sends a key it owns it, and the local copy goes", () => {
  const ag = client();
  const storage = memoryStorage({ "afterglow.demo.options": JSON.stringify({ demo_card: "start", demo_blur: false }) });
  const store = createOptionStore(ag, SPECS, { view: "demo", storage });
  assert.equal(store.values.demo_card, "start");
  ag._handle(settingsMsg({ demo_card: "off" }));
  assert.equal(store.values.demo_card, "off", "the backend's value wins at once");
  assert.equal(store.values.demo_blur, false, "a key the backend still lacks stays local");
  assert.deepEqual(JSON.parse(storage.dump()["afterglow.demo.options"]), { demo_blur: false });
  store.panelClient.setSettings({ demo_card: "always" });
  assert.deepEqual(ag.sent.at(-1), { type: "set_settings", settings: { demo_card: "always" } });
  assert.equal(store.values.demo_card, "off", "unchanged until the backend answers");
  ag._handle(settingsMsg({ demo_card: "always" }));
  assert.equal(store.values.demo_card, "always");
});

test("store: the quick panel sees the options as settings and hears local changes", () => {
  const ag = client();
  const store = createOptionStore(ag, SPECS, { view: "demo", storage: memoryStorage() });
  ag._handle(settingsMsg({ accent_color: "#00ff00" }));
  const pc = store.panelClient;
  assert.equal(pc.settings.accent_color, "#00ff00");
  assert.equal(pc.settings.demo_card, "always");
  const heard = [];
  const off = pc.on("settings", (s) => heard.push(s.demo_card));
  pc.setSettings({ demo_card: "off" });
  assert.equal(pc.settings.demo_card, "off");
  ag._handle(settingsMsg({ accent_color: "#0000ff" }));
  assert.deepEqual(heard, ["off", "off"]);
  off();
  pc.setSettings({ demo_card: "start" });
  assert.equal(heard.length, 2, "unsubscribed");
  // anything else is the client itself
  assert.equal(pc.lyricsOffsetMs, 0);
  assert.equal(typeof pc.nudgeSongTiming, "function");
});

test("store: broken or missing storage is survived", () => {
  const bad = { getItem: () => "{not json", setItem: () => { throw new Error("full"); }, removeItem: () => {} };
  const store = createOptionStore(client(), SPECS, { view: "demo", storage: bad });
  assert.equal(store.values.demo_card, "always");
  store.set({ demo_card: "off" });
  assert.equal(store.values.demo_card, "off", "kept for this window");
  const none = createOptionStore(client(), SPECS, { view: "demo", storage: null });
  none.set({ demo_blur: false });
  assert.equal(none.values.demo_blur, false);
});

test("store: a choice made in another window of the view is followed", () => {
  const target = new EventTarget();
  globalThis.window = target;
  try {
    const storage = memoryStorage();
    const store = createOptionStore(client(), SPECS, { view: "demo", storage });
    storage.setItem("afterglow.demo.options", JSON.stringify({ demo_card: "off" }));   // the other window saved
    const ev = new Event("storage");
    ev.key = "afterglow.other";
    target.dispatchEvent(ev);
    assert.equal(store.values.demo_card, "always", "another key is ignored");
    const mine = new Event("storage");
    mine.key = "afterglow.demo.options";
    target.dispatchEvent(mine);
    assert.equal(store.values.demo_card, "off");
  } finally {
    delete globalThis.window;
  }
});
