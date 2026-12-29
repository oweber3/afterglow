// Settings > Lights: the page's pure logic (lights.mjs) and how the settings keys are checked (model.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeLights, lightsScreen, lightsErrorText, ERROR_TEXT, bridgeStatus, cancelStillApplies, buttonSecondsLeft, countdownText,
  groupTargets, targetDetail, toggleTarget, selectedCount, targetsHint, parseBridgeAddress, lightsActions, LIGHTS_DEFAULTS, BUTTON_SECONDS,
  beatNote, BEAT_OPTIONS, LIGHTS_BEATS,
  normalizeGovee, goveeErrorText, GOVEE_ERROR_TEXT, GOVEE_LAN_HINT, goveeDetail, showSyncOptions,
  normalizeBluetooth, bluetoothErrorText, BLUETOOTH_ERROR_TEXT, BLUETOOTH_HINT, bluetoothDetail,
  stripName, matchText, ORDER_OPTIONS, ON_STOP_OPTIONS, STRIP_ORDERS, STRIP_ON_STOP,
} from "../settings/renderer/lights.mjs";
import { sanitizePatch, flattenState, PendingEdits, DEFAULTS, SETTING_KEYS } from "../settings/renderer/model.mjs";

// Fixture messages in the contract's shape (README.md, "Message format v1").
const bridge = { id: "001788fffe123456", name: "Hue Bridge" };
const targets = [
  { id: "room:abc", name: "Living room", kind: "room", lights: 4 },
  { id: "zone:z1", name: "TV wall", kind: "zone", lights: 3 },
  { id: "light:def", name: "Desk lamp", kind: "light", lights: 1 },
];
const msg = (o = {}) => ({ v: 1, type: "lights", provider: "hue", state: "off", bridges: [], bridge: null, targets: [], error: null, ...o });
const screen = (o, extra = {}) => lightsScreen({ lights: normalizeLights(msg(o)), ...extra });

test("normalizeLights: the contract's message, with missing or bad parts made safe", () => {
  const n = normalizeLights(msg({ state: "connected", bridge, targets, bridges: [{ id: "1788", name: "Hue Bridge", host: "192.168.1.20" }] }));
  assert.equal(n.state, "connected");
  assert.deepEqual(n.bridge, bridge);
  assert.equal(n.targets.length, 3);
  assert.deepEqual(n.bridges, [{ id: "1788", name: "Hue Bridge", host: "192.168.1.20" }]);
  assert.equal(n.error, null);
  const bare = normalizeLights({ type: "lights", state: "weird" });
  assert.deepEqual([bare.bridges, bare.targets, bare.bridge, bare.state], [[], [], null, "not_paired"]);
  assert.equal(normalizeLights({ type: "settings" }), null);
  assert.equal(normalizeLights(null), null);
  const odd = normalizeLights(msg({ targets: [null, { id: 5 }, { id: "light:x", name: "", kind: "banana", lights: -2 }], bridges: ["x", { name: "no id" }] }));
  assert.deepEqual(odd.targets, [{ id: "light:x", name: "Light", kind: "light", lights: 1 }]);
  assert.deepEqual(odd.bridges, []);
});

test("every state has a screen: off, searching and not_paired start the setup", () => {
  assert.deepEqual([screen({}).kind, screen({}).searching], ["setup", false]);
  const searching = screen({ state: "searching" });
  assert.deepEqual([searching.kind, searching.searching, searching.busy], ["setup", true, "Searching your network…"]);
  assert.equal(screen({ state: "not_paired", bridges: [{ id: "a", name: "Hue Bridge", host: "192.168.1.2" }] }).kind, "setup");
  assert.equal(screen({ state: "press_button" }).kind, "pairing");
  assert.equal(screen({ state: "connecting" }).kind, "setup", "pairing just finished, no bridge named yet");
  assert.equal(screen({ state: "connected", bridge, targets }).kind, "paired");
  assert.equal(screen({ state: "unreachable", bridge }).kind, "paired", "still paired: Forget and the options stay");
  assert.equal(screen({ state: "off", bridge }).kind, "paired", "paired but sync is off");
});

test("no backend, no message yet, and a backend that doesn't know lights", () => {
  assert.equal(lightsScreen({ lights: null, connected: false }).kind, "waiting");
  assert.equal(lightsScreen({ lights: null, connected: true }).kind, "loading");
  assert.equal(lightsScreen({ lights: null, connected: true, waited: true }).kind, "unavailable");
  const got = normalizeLights(msg({ state: "not_paired" }));
  assert.equal(lightsScreen({ lights: got, connected: true, waited: true }).kind, "setup", "a message beats waiting");
  assert.equal(lightsScreen({ lights: got, connected: false }).kind, "waiting");
});

test("errors: friendly text for each code, a calm default for unknown ones", () => {
  for (const code of ["button_timeout", "not_found", "unauthorized", "bad_host", "failed"]) {
    assert.ok(lightsErrorText(code).length > 20, code);
    assert.equal(screen({ state: "not_paired", error: code }).error, code);
  }
  assert.equal(lightsErrorText("something_new"), ERROR_TEXT.failed);
  assert.equal(lightsErrorText(null), "");
  assert.match(lightsErrorText("button_timeout"), /round button/);
  assert.match(lightsErrorText("bad_host"), /192\.168\.1\.20/);
  assert.match(lightsErrorText("unauthorized"), /Pair it again/);
  // an error alongside a paired bridge (it keeps trying) shows with the bridge
  assert.equal(screen({ state: "unreachable", bridge, error: "failed" }).error, "failed");
});

test("bridge status lines", () => {
  assert.deepEqual(bridgeStatus({ state: "connected" }), { text: "Connected", tone: "ok" });
  assert.equal(bridgeStatus({ state: "unreachable" }).tone, "warn");
  assert.match(bridgeStatus({ state: "off" }).text, /Turn on Sync lights/);
  assert.equal(bridgeStatus({ state: "connecting" }).text, "Connecting…");
});

test("Cancel: the start screen shows until the backend says something else", () => {
  const waiting = normalizeLights(msg({ state: "press_button" }));
  assert.equal(cancelStillApplies(waiting), true);
  assert.equal(lightsScreen({ lights: waiting, cancelled: true }).kind, "setup");
  const timedOut = normalizeLights(msg({ state: "not_paired", error: "button_timeout" }));
  assert.equal(cancelStillApplies(timedOut), true);
  const s = lightsScreen({ lights: timedOut, cancelled: true });
  assert.deepEqual([s.kind, s.error], ["setup", null], "the late timeout isn't shown after Cancel");
  assert.equal(cancelStillApplies(normalizeLights(msg({ state: "not_paired" }))), false);
  assert.equal(cancelStillApplies(normalizeLights(msg({ state: "searching" }))), false);
  assert.equal(cancelStillApplies(null), false);
  assert.equal(lightsScreen({ lights: waiting }).kind, "pairing", "without Cancel nothing changes");
});

test("the button countdown runs 30 down to 0", () => {
  assert.equal(BUTTON_SECONDS, 30);
  assert.equal(buttonSecondsLeft(1000, 1000), 30);
  assert.equal(buttonSecondsLeft(1000, 1001), 30, "a millisecond in is still 30");
  assert.equal(buttonSecondsLeft(1000, 11000), 20);
  assert.equal(buttonSecondsLeft(1000, 30999), 1);
  assert.equal(buttonSecondsLeft(1000, 31000), 0);
  assert.equal(buttonSecondsLeft(1000, 99999), 0);
  assert.equal(buttonSecondsLeft(5000, 1000), 30, "a clock that went back never shows more than 30");
  assert.equal(buttonSecondsLeft(NaN, 1000), 30);
  assert.deepEqual([countdownText(30), countdownText(1), countdownText(0)], ["30 seconds left", "1 second left", "Time's up"]);
});

test("targets: rooms, zones, then lights; ticking keeps order and the 50 limit", () => {
  const mixed = [targets[2], targets[0], targets[1]];
  assert.deepEqual(groupTargets(mixed).map((g) => [g.title, g.items.map((t) => t.id)]),
    [["Rooms", ["room:abc"]], ["Zones", ["zone:z1"]], ["Lights", ["light:def"]]]);
  assert.deepEqual(groupTargets([targets[2]]).map((g) => g.title), ["Lights"], "no empty groups");
  assert.deepEqual(groupTargets(null), []);
  assert.equal(targetDetail(targets[0]), "Room · 4 lights");
  assert.equal(targetDetail({ kind: "room", lights: 1 }), "Room · 1 light");
  assert.equal(targetDetail(targets[2]), "Light");
  assert.deepEqual(toggleTarget(["a"], "b", true), ["a", "b"]);
  assert.deepEqual(toggleTarget(["a", "b"], "a", false), ["b"]);
  assert.deepEqual(toggleTarget(["a"], "a", true), ["a"], "no repeats");
  assert.deepEqual(toggleTarget(undefined, "a", true), ["a"]);
  const full = Array.from({ length: 50 }, (_, i) => `t${i}`);
  assert.equal(toggleTarget(full, "extra", true).length, 50);
  assert.equal(selectedCount(["room:abc", "gone"], targets), 1);
});

test("the line under the targets says what to do next", () => {
  const h = (o) => targetsHint({ targets: [], selected: [], enabled: false, state: "off", ...o });
  assert.match(h({}), /Turn on Sync lights/);
  assert.match(h({ state: "connecting" }), /Loading/);
  assert.match(h({ state: "connected" }), /No color lights/);
  assert.match(h({ state: "unreachable" }), /answers again/);
  assert.match(h({ targets, selected: [], enabled: true, state: "connected" }), /Nothing picked yet/);
  assert.match(h({ targets, selected: [], enabled: false, state: "connected" }), /Tick the rooms/);
  assert.equal(h({ targets, selected: ["room:abc", "light:def"], state: "connected" }), "2 picked");
});

test("a typed bridge address: home network only, as on the backend", () => {
  for (const ok of ["192.168.1.20", "10.0.0.5", "172.16.0.9", "172.31.255.1", "169.254.10.10", "hue.local", "Philips-hue.local", " 192.168.0.2 ", "http://192.168.1.20/", "https://192.168.1.20/api"]) {
    assert.equal(parseBridgeAddress(ok).ok, true, ok);
  }
  assert.equal(parseBridgeAddress("http://192.168.1.20/api").host, "192.168.1.20");
  for (const bad of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.1.1", "11.0.0.1", "999.1.1.1", "example.com", "hue.local.evil.com", "hue..local", "-hue.local", "192.168.1", "127.0.0.1", "", "   "]) {
    const r = parseBridgeAddress(bad);
    assert.equal(r.ok, false, bad);
    assert.ok(r.text.length > 10);
  }
  assert.equal(parseBridgeAddress(undefined).ok, false);
  assert.equal(parseBridgeAddress("8.8.8.8").text, ERROR_TEXT.bad_host);
});

test("the actions the page asks for", () => {
  assert.deepEqual(lightsActions.discover(), { action: "discover" });
  assert.deepEqual(lightsActions.pairBridge("001788fffe123456"), { action: "pair", bridge_id: "001788fffe123456" });
  assert.deepEqual(lightsActions.pairHost("192.168.1.20"), { action: "pair", host: "192.168.1.20" });
  assert.deepEqual(lightsActions.forget(), { action: "forget" });
  assert.deepEqual(lightsActions.cancel(), { action: "cancel" });
  assert.deepEqual(lightsActions.identify("room:abc"), { action: "identify", target: "room:abc" });
});

// -- the new settings keys (set_settings and the settings message) ---------------------

test("lights settings: defaults match the contract", () => {
  assert.deepEqual({ ...LIGHTS_DEFAULTS }, {
    lights_enabled: false, lights_source: "album", lights_color: "#ff8a3d", lights_brightness: 0.7,
    lights_speed: "medium", lights_dim_on_pause: true, lights_targets: [], lights_beat: "off",
  });
  for (const k of Object.keys(LIGHTS_DEFAULTS)) {
    assert.ok(SETTING_KEYS.includes(k), `${k} is a setting key`);
    assert.ok(k in DEFAULTS, `${k} has a default`);
  }
});

test("sanitizePatch: lights values are checked like the backend does", () => {
  const ok = sanitizePatch({
    lights_enabled: true, lights_source: "fixed", lights_color: "#12ab34", lights_brightness: 0.1,
    lights_speed: "fast", lights_dim_on_pause: false, lights_targets: ["room:abc", "light:def"],
  });
  assert.deepEqual(ok.settings, {
    lights_enabled: true, lights_source: "fixed", lights_color: "#12ab34", lights_brightness: 0.1,
    lights_speed: "fast", lights_dim_on_pause: false, lights_targets: ["room:abc", "light:def"],
  });
  assert.deepEqual(ok.rejected, []);
  const bad = sanitizePatch({
    lights_enabled: "yes", lights_source: "rainbow", lights_color: "#FF0000", lights_brightness: 0.05,
    lights_speed: "warp", lights_dim_on_pause: 1, lights_targets: "room:abc", lights_color2: "x",
  });
  assert.equal(bad.settings, null);
  assert.equal(bad.rejected.length, 8);
  assert.equal(sanitizePatch({ lights_brightness: 1.01 }).settings, null);
  assert.deepEqual(sanitizePatch({ lights_brightness: 1 }).settings, { lights_brightness: 1 });
  assert.equal(sanitizePatch({ lights_targets: [1] }).settings, null);
  assert.equal(sanitizePatch({ lights_targets: [""] }).settings, null);
  assert.equal(sanitizePatch({ lights_targets: Array.from({ length: 51 }, (_, i) => `t${i}`) }).settings, null);
  assert.equal(sanitizePatch({ lights_targets: Array.from({ length: 50 }, (_, i) => `t${i}`) }).settings.lights_targets.length, 50);
  assert.deepEqual(sanitizePatch({ lights_targets: [] }).settings, { lights_targets: [] });
  // Pairing data is the backend's secret: the page can't send it
  assert.equal(sanitizePatch({ hue: { app_key: "x" } }).settings, null);
});

test("a list setting is confirmed by the backend's echo (pending edits compare lists)", () => {
  const p = new PendingEdits({ timeoutMs: 3000 });
  p.add({ lights_targets: ["a", "b"] }, 0);
  const echo = (list) => flattenState({ type: "settings", lights_targets: list }, null);
  assert.deepEqual(p.reconcile(echo(["a"]), 100), { confirmed: [], failed: [] });
  assert.deepEqual(p.effective(echo(["a"])).lights_targets, ["a", "b"], "shows the pending list meanwhile");
  assert.deepEqual(p.reconcile(echo(["a", "b"]), 200), { confirmed: ["lights_targets"], failed: [] });
  p.add({ lights_targets: ["a"] }, 0);
  assert.deepEqual(p.reconcile(echo(["x"]), 3000), { confirmed: [], failed: ["lights_targets"] });
});

// -- Govee ---------------------------------------------------------------------------
const lamp = { id: "govee:1F:80:C5:32:32:36:72:4E", name: "Govee Floor Lamp", sku: "H6076", ip: "192.168.1.23", online: true };

test("govee: the added part of the message, made safe; an older backend sends none", () => {
  const n = normalizeLights(msg({ govee: { state: "searching", error: null, devices: [lamp] } }));
  assert.deepEqual(n.govee, { state: "searching", error: null, devices: [lamp] });
  assert.deepEqual(normalizeLights(msg()).govee, { state: "idle", error: null, devices: [] });
  const odd = normalizeGovee({ state: "weird", error: "", devices: [null, { id: "light:x" }, { id: "govee:zz" }, { ...lamp, name: "", online: "yes" }] });
  assert.deepEqual(odd, { state: "idle", error: null, devices: [{ ...lamp, name: "Govee light", online: null }] });
});

test("govee: the LAN Control hint and the errors", () => {
  assert.match(GOVEE_LAN_HINT, /LAN Control/);
  assert.match(GOVEE_LAN_HINT, /Govee Home app/);
  assert.match(goveeErrorText("not_found"), /LAN Control/);
  assert.match(goveeErrorText("port_busy"), /Another app/);
  assert.equal(goveeErrorText("something_new"), GOVEE_ERROR_TEXT.failed);
  assert.equal(goveeErrorText(null), "");
});

test("govee: the line under a light, and when the Sync options show", () => {
  assert.equal(goveeDetail(lamp), "H6076 · 192.168.1.23");
  assert.match(goveeDetail({ ...lamp, online: false }), /Not answering/);
  const withLamp = normalizeLights(msg({ govee: { devices: [lamp] } }));
  const without = normalizeLights(msg());
  assert.equal(showSyncOptions("setup", withLamp), true, "Govee only: no Hue Bridge needed");
  assert.equal(showSyncOptions("setup", without), false);
  assert.equal(showSyncOptions("paired", without), true);
  assert.equal(showSyncOptions("pairing", withLamp), false);
  assert.deepEqual(lightsActions.goveeScan(), { action: "govee_scan" });
  // Following a Govee light is a target like any other.
  assert.deepEqual(toggleTarget(["room:abc"], lamp.id, true), ["room:abc", lamp.id]);
});

// -- Bluetooth strips -----------------------------------------------------------------
const opts = { label: null, order: "rgb", on_stop: "keep", warmth: 0, tint: 0, matching: false };
const strip = { id: "ble:BE:59:82:01:37:65", name: "ELK-BLEDOM", online: true, problem: null, signal: "strong", ...opts };
const macStrip = { id: "ble:5D6B1C1E-3B2A-4C6F-9E1D-0A1B2C3D4E5F", name: "Triones:B302", online: null, problem: null, signal: null, ...opts };

test("bluetooth: the added part of the message, made safe; an older backend sends none", () => {
  const n = normalizeLights(msg({ bluetooth: { state: "searching", error: null, devices: [strip, macStrip] } }));
  assert.deepEqual(n.bluetooth, { state: "searching", error: null, devices: [strip, macStrip] });
  assert.deepEqual(normalizeLights(msg()).bluetooth, { state: "idle", error: null, devices: [] });
  const odd = normalizeBluetooth({ state: "x", error: "", devices: [null, { id: "govee:AA" }, { id: "ble:zz" },
    { ...strip, name: "", online: "yes", problem: "<b>", signal: "loud" }] });
  assert.deepEqual(odd, { state: "idle", error: null, devices: [{ ...strip, name: "Bluetooth strip", online: null, problem: null, signal: null }] });
});

test("bluetooth: the hint, the errors and the line under a strip", () => {
  assert.match(BLUETOOTH_HINT, /Lotus Lantern/);
  assert.match(bluetoothErrorText("not_found"), /Close the strip's app/);
  assert.match(bluetoothErrorText("no_bluetooth"), /Turn Bluetooth on/);
  assert.equal(bluetoothErrorText("new_code"), BLUETOOTH_ERROR_TEXT.failed);
  assert.equal(bluetoothErrorText(null), "");
  assert.equal(bluetoothDetail(strip), "Connected · ID …37:65");
  assert.equal(bluetoothDetail({ ...strip, online: null }), "Close by · ID …37:65");
  assert.equal(bluetoothDetail({ ...strip, online: null, signal: "weak" }), "Far away · ID …37:65");
  assert.equal(bluetoothDetail(macStrip), "ID …D4E5F");
  assert.match(bluetoothDetail({ ...strip, online: false }), /Not answering/);
  assert.match(bluetoothDetail({ ...strip, online: false, problem: "unsupported" }), /can't control this strip/);
  const withStrip = normalizeLights(msg({ bluetooth: { devices: [strip] } }));
  assert.equal(showSyncOptions("setup", withStrip), true, "a strip alone: no Hue Bridge needed");
  assert.deepEqual(lightsActions.bluetoothScan(), { action: "bluetooth_scan" });
  assert.deepEqual(sanitizePatch({ lights_targets: [strip.id, macStrip.id] }).settings, { lights_targets: [strip.id, macStrip.id] });
});

test("bluetooth: a strip's options, made safe, and the actions that change them", () => {
  const set = { ...strip, label: "Desk", order: "grb", on_stop: "off", warmth: 0.4, tint: -0.25, matching: true };
  assert.deepEqual(normalizeBluetooth({ devices: [set] }).devices, [set]);
  const odd = normalizeBluetooth({ devices: [{ ...strip, label: 7, order: "bgr", on_stop: "explode", warmth: 9, tint: NaN, matching: "yes" }] });
  assert.deepEqual(odd.devices, [{ ...strip, warmth: 1 }]);
  assert.equal(stripName(set), "Desk");
  assert.equal(stripName(strip), "ELK-BLEDOM");
  assert.deepEqual(ORDER_OPTIONS.map(([v]) => v), STRIP_ORDERS);
  assert.deepEqual(ON_STOP_OPTIONS.map(([v]) => v), STRIP_ON_STOP);
  assert.equal(matchText("warmth", 0), "Neutral");
  assert.equal(matchText("warmth", 0.35), "Warmer 35");
  assert.equal(matchText("warmth", -1), "Cooler 100");
  assert.equal(matchText("tint", 0.2), "Pinker 20");
  assert.equal(matchText("tint", -0.05), "Greener 5");
  assert.deepEqual(lightsActions.bluetoothIdentify(strip.id), { action: "bluetooth_identify", target: strip.id });
  assert.deepEqual(lightsActions.bluetoothForget(strip.id), { action: "bluetooth_forget", target: strip.id });
  assert.deepEqual(lightsActions.bluetoothMatch(strip.id, 1), { action: "bluetooth_match", target: strip.id, on: true });
  assert.deepEqual(lightsActions.bluetoothSet(strip.id, { warmth: 0.2 }), { action: "bluetooth_set", target: strip.id, warmth: 0.2 });
});

test("follow the beat: the choices, the backend's rules and the note under them", () => {
  assert.deepEqual(BEAT_OPTIONS.map(([v]) => v), LIGHTS_BEATS);
  assert.deepEqual(sanitizePatch({ lights_beat: "pulse" }).settings, { lights_beat: "pulse" });
  assert.equal(sanitizePatch({ lights_beat: "strobe" }).settings, null);
  assert.match(beatNote("off"), /hold the song's colors/);
  assert.match(beatNote("pulse"), /flash on every beat/);
  assert.match(beatNote("shift"), /move from light to light/);
  assert.match(beatNote("pulse", { reducedMotion: true }), /Reduce Motion/);
  assert.match(beatNote("off", { reducedMotion: true }), /hold the song's colors/);
});
