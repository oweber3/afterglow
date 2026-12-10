// Settings > Lights: the page's pure logic (no DOM). The backend's `lights` message
// (README.md, "Message format v1") says what the Hue connection, the Govee lights and the Bluetooth strips are doing; this turns it into
// what the page shows: which screen, the plain words for each state and error, the pairing
// countdown, the targets in groups, and the check of a hand-typed bridge address.

export const LIGHTS_SOURCES = ["album", "accent", "fixed"];
export const LIGHTS_SPEEDS = ["slow", "medium", "fast"];
export const LIGHTS_BEATS = ["off", "pulse", "shift"];
export const LIGHTS_BRIGHTNESS = { min: 0.1, max: 1, step: 0.05 };
export const LIGHTS_MAX_TARGETS = 50;
export const BUTTON_SECONDS = 30; // how long the backend waits for the bridge's button
export const NOT_AVAILABLE_AFTER_MS = 4000; // no `lights` message this long after asking: an older backend

export const LIGHTS_DEFAULTS = Object.freeze({
  lights_enabled: false,
  lights_source: "album",
  lights_color: "#ff8a3d",
  lights_brightness: 0.7,
  lights_speed: "medium",
  lights_dim_on_pause: true,
  lights_targets: Object.freeze([]),
  lights_beat: "off",
});

export const SOURCE_OPTIONS = [["album", "Album"], ["accent", "Accent"], ["fixed", "Fixed"]];
export const SPEED_OPTIONS = [["slow", "Slow"], ["medium", "Medium"], ["fast", "Fast"]];
export const BEAT_OPTIONS = [["off", "Off"], ["pulse", "Pulse"], ["shift", "Color shift"]];

// The note under "Follow the beat": what the picked choice does, or why the lights stay still.
export function beatNote(beat, { reducedMotion = false } = {}) {
  if ((beat === "pulse" || beat === "shift") && reducedMotion) return "Reduce Motion is on, so your lights stay still";
  if (beat === "pulse") return "Your lights flash on every beat, together with the screen's glow";
  if (beat === "shift") return "The colors move from light to light on every bar";
  return "Your lights hold the song's colors";
}

const STATES = ["off", "searching", "not_paired", "press_button", "connecting", "connected", "unreachable"];
const KINDS = ["room", "zone", "light"];
const KIND_TITLES = { room: "Rooms", zone: "Zones", light: "Lights" };
const KIND_NAMES = { room: "Room", zone: "Zone", light: "Light" };

const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

const GOVEE_ID = /^govee:[0-9A-F]{2}(:[0-9A-F]{2}){5,7}$/;

// The `govee` part of a `lights` message (added; an older backend sends none): { state, error, devices }.
// `online` is true, false (not answering right now) or null (not checked yet).
export function normalizeGovee(g) {
  const src = g && typeof g === "object" ? g : {};
  const devices = (Array.isArray(src.devices) ? src.devices : [])
    .filter((d) => d && typeof d === "object" && typeof d.id === "string" && GOVEE_ID.test(d.id))
    .map((d) => ({
      id: d.id,
      name: text(d.name, 80) || "Govee light",
      sku: text(d.sku, 12),
      ip: text(d.ip, 40),
      online: d.online === true ? true : d.online === false ? false : null,
    }));
  return {
    state: src.state === "searching" ? "searching" : "idle",
    error: typeof src.error === "string" && src.error ? src.error : null,
    devices,
  };
}

const BLUETOOTH_ID = /^ble:([0-9A-F]{2}(:[0-9A-F]{2}){5}|[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12})$/;
const BLUETOOTH_PROBLEMS = ["unsupported", "no_bluetooth"];
const BLUETOOTH_SIGNALS = ["strong", "fair", "weak"];
export const STRIP_ORDERS = ["rgb", "rbg", "grb"];
export const STRIP_ON_STOP = ["keep", "off"];
export const ORDER_OPTIONS = [["rgb", "Right"], ["rbg", "Swap green and blue"], ["grb", "Swap red and green"]];
export const ON_STOP_OPTIONS = [["keep", "Keep its color"], ["off", "Turn off"]];
export const STRIP_NAME_MAX = 40;
const unit = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

// The `bluetooth` part of a `lights` message (added; an older backend sends none): { state, error, devices }.
// `online` as for Govee; `problem` says why a strip isn't answering, when that's known.
export function normalizeBluetooth(b) {
  const src = b && typeof b === "object" ? b : {};
  const devices = (Array.isArray(src.devices) ? src.devices : [])
    .filter((d) => d && typeof d === "object" && typeof d.id === "string" && BLUETOOTH_ID.test(d.id))
    .map((d) => ({
      id: d.id,
      name: text(d.name, 80) || "Bluetooth strip",
      online: d.online === true ? true : d.online === false ? false : null,
      problem: BLUETOOTH_PROBLEMS.includes(d.problem) ? d.problem : null,
      signal: BLUETOOTH_SIGNALS.includes(d.signal) ? d.signal : null,
      label: text(d.label, STRIP_NAME_MAX) || null,
      order: STRIP_ORDERS.includes(d.order) ? d.order : "rgb",
      on_stop: STRIP_ON_STOP.includes(d.on_stop) ? d.on_stop : "keep",
      warmth: unit(d.warmth),
      tint: unit(d.tint),
      matching: d.matching === true,
    }));
  return {
    state: src.state === "searching" ? "searching" : "idle",
    error: typeof src.error === "string" && src.error ? src.error : null,
    devices,
  };
}

// A `lights` message cleaned up: known shape or null. Lists are never missing; unknown states
// are kept as "not_paired" so the page still offers a way forward.
export function normalizeLights(msg) {
  if (!msg || typeof msg !== "object" || msg.type !== "lights") return null;
  const bridges = (Array.isArray(msg.bridges) ? msg.bridges : [])
    .filter((b) => b && typeof b === "object" && typeof b.id === "string" && b.id)
    .map((b) => ({ id: text(b.id, 64), name: text(b.name, 80) || "Hue Bridge", host: text(b.host, 80) }));
  const bridge = msg.bridge && typeof msg.bridge === "object" && typeof msg.bridge.id === "string"
    ? { id: text(msg.bridge.id, 64), name: text(msg.bridge.name, 80) || "Hue Bridge" }
    : null;
  const targets = (Array.isArray(msg.targets) ? msg.targets : [])
    .filter((t) => t && typeof t === "object" && typeof t.id === "string" && t.id)
    .map((t) => ({
      id: text(t.id, 128),
      name: text(t.name, 80) || "Light",
      kind: KINDS.includes(t.kind) ? t.kind : "light",
      lights: Number.isInteger(t.lights) && t.lights >= 0 ? t.lights : 1,
    }));
  return {
    provider: text(msg.provider, 20) || "hue",
    state: STATES.includes(msg.state) ? msg.state : "not_paired",
    bridges,
    bridge,
    targets,
    error: typeof msg.error === "string" && msg.error ? msg.error : null,
    govee: normalizeGovee(msg.govee),
    bluetooth: normalizeBluetooth(msg.bluetooth),
  };
}

// What each error code says. Plain, calm, with the way forward.
export const ERROR_TEXT = Object.freeze({
  button_timeout: "The button wasn't pressed in time. Try again, and press the round button on top of your Hue Bridge as soon as Afterglow asks.",
  not_found: "No Hue Bridge turned up. Check that it's plugged in and on the same Wi-Fi or network as this computer, or enter its address yourself.",
  unauthorized: "Your Hue Bridge no longer lets Afterglow control it. Pair it again to carry on.",
  bad_host: "That address isn't on your home network. Use something like 192.168.1.20.",
  failed: "Something went wrong talking to the Hue Bridge. Please try again.",
});
export const lightsErrorText = (code) => (!code ? "" : Object.hasOwn(ERROR_TEXT, code) ? ERROR_TEXT[code] : ERROR_TEXT.failed);

// -- Govee ----------------------------------------------------------------------------

// Shown whenever no Govee light has been found: the one setting people miss.
export const GOVEE_LAN_HINT = "Turn on LAN Control for your lamp first: in the Govee Home app, open the lamp, tap the settings icon and switch on LAN Control. Keep the lamp on the same Wi-Fi as this computer.";

export const GOVEE_ERROR_TEXT = Object.freeze({
  not_found: "No Govee lights turned up. " + GOVEE_LAN_HINT + " Then scan again.",
  port_busy: "Another app on this computer is using the port Govee lights answer on, so Afterglow can't hear them. Close other Govee or home-automation apps and scan again.",
  failed: "Something went wrong looking for Govee lights. Please try again.",
});
export const goveeErrorText = (code) => (!code ? "" : Object.hasOwn(GOVEE_ERROR_TEXT, code) ? GOVEE_ERROR_TEXT[code] : GOVEE_ERROR_TEXT.failed);

// The small line under a Govee light: "H6076 · 192.168.1.23", or that it isn't answering.
export function goveeDetail(d) {
  if (!d) return "";
  if (d.online === false) return "Not answering right now. Afterglow keeps trying";
  return [d.sku, d.ip].filter(Boolean).join(" · ");
}

// -- Bluetooth strips -------------------------------------------------------------------

// Shown until a strip turns up: a strip hides while its phone app is connected to it.
export const BLUETOOTH_HINT = "For LED strips you control with a phone app over Bluetooth (such as Lotus Lantern, duoCo Strip, HappyLighting or MohuanLED). Turn the strip on, close its app on your phone, and keep it within a few meters of this computer.";

export const BLUETOOTH_ERROR_TEXT = Object.freeze({
  not_found: "No strips turned up. Close the strip's app on your phone (a strip hides while the app is connected), move closer, and scan again.",
  no_bluetooth: "Bluetooth is off, or Afterglow isn't allowed to use it. Turn Bluetooth on (on a Mac, also allow Afterglow in System Settings → Privacy & Security → Bluetooth) and scan again.",
  failed: "Something went wrong looking for Bluetooth strips. Please try again.",
});
export const bluetoothErrorText = (code) => (!code ? "" : Object.hasOwn(BLUETOOTH_ERROR_TEXT, code) ? BLUETOOTH_ERROR_TEXT[code] : BLUETOOTH_ERROR_TEXT.failed);

const SIGNAL_TEXT = { strong: "Close by", fair: "In the room", weak: "Far away" };

// The name a strip goes by on the page: the user's own, else the one it advertises.
export const stripName = (d) => (d && (d.label || d.name)) || "Bluetooth strip";

// The words beside the Warmth and Tint sliders.
export function matchText(kind, v) {
  const n = Math.round(Math.abs(unit(v)) * 100);
  if (!n) return "Neutral";
  if (kind === "warmth") return `${v > 0 ? "Warmer" : "Cooler"} ${n}`;
  return `${v > 0 ? "Pinker" : "Greener"} ${n}`;
}

// The small line under a strip: why it isn't following, or which strip it is. Neighbors' strips
// turn up too, often with the same name, so it says how close each one is and how its ID ends.
export function bluetoothDetail(d) {
  if (!d) return "";
  if (d.problem === "unsupported") return "Afterglow can't control this strip yet";
  if (d.problem === "no_bluetooth") return "Bluetooth is off or not allowed";
  if (d.online === false) return "Not answering. Close its phone app; Afterglow keeps trying";
  const ends = typeof d.id === "string" ? `ID …${d.id.slice(-5)}` : "";
  return [d.online === true ? "Connected" : SIGNAL_TEXT[d.signal], ends].filter(Boolean).join(" · ");
}

// The Sync options show once there is something to sync: a paired Hue Bridge, a found Govee light
// or a found Bluetooth strip.
export const showSyncOptions = (screenKind, lights) =>
  screenKind === "paired" || (screenKind === "setup" && Boolean(lights && (
    (lights.govee && lights.govee.devices.length) || (lights.bluetooth && lights.bluetooth.devices.length))));

// The one line about the connection of a paired bridge: { text, tone } (tone: ok, warn, idle).
export function bridgeStatus(lights) {
  switch (lights && lights.state) {
    case "connected": return { text: "Connected", tone: "ok" };
    case "connecting": return { text: "Connecting…", tone: "idle" };
    case "unreachable": return { text: "Can't reach it right now. Afterglow keeps trying", tone: "warn" };
    case "searching": return { text: "Searching…", tone: "idle" };
    default: return { text: "Paired. Turn on Sync lights to connect", tone: "idle" };
  }
}

// After Cancel the backend stops waiting and reports its next state; until it does (or if an older
// backend still runs its 30 seconds and reports button_timeout) the page shows the plain start screen. `cancelled`: the page's own flag.
export const cancelStillApplies = (lights) => Boolean(lights) && (lights.state === "press_button" || lights.error === "button_timeout");

// Which screen the page shows:
//   waiting      no backend connection yet
//   loading      asked for the lights, nothing back yet
//   unavailable  the backend doesn't know lights (an older one): "Not available"
//   pairing      press the bridge's button
//   setup        no bridge paired: search, the found bridges, the address
//   paired       a bridge: its status, the lights to use, the options
// error: the code to show, or null. busy: a short line while something runs.
export function lightsScreen({ lights, connected = true, waited = false, cancelled = false } = {}) {
  if (!connected) return { kind: "waiting", error: null };
  if (!lights) return { kind: waited ? "unavailable" : "loading", error: null };
  let { state, error } = lights;
  if (cancelled && cancelStillApplies(lights)) {
    state = "not_paired";
    error = null;
  }
  if (lights.bridge) return { kind: "paired", error, state, bridge: lights.bridge, status: bridgeStatus({ ...lights, state }) };
  if (state === "press_button") return { kind: "pairing", error: null, state };
  const busy = state === "searching" ? "Searching your network…" : state === "connecting" ? "Connecting…" : "";
  return { kind: "setup", error, state, searching: state === "searching", busy };
}

// Seconds left of the button wait (whole seconds, rounded up, 30 down to 0).
export function buttonSecondsLeft(startedAt, now, total = BUTTON_SECONDS) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return total;
  return Math.max(0, Math.min(total, Math.ceil(total - (now - startedAt) / 1000)));
}
export const countdownText = (s) => (s <= 0 ? "Time's up" : `${s} second${s === 1 ? "" : "s"} left`);

// The targets in the order the page lists them: rooms, zones, lights (each as the backend sorted
// them): [{ kind, title, items }] without the empty groups.
export function groupTargets(targets) {
  const list = Array.isArray(targets) ? targets : [];
  return KINDS.map((kind) => ({ kind, title: KIND_TITLES[kind], items: list.filter((t) => t.kind === kind) }))
    .filter((g) => g.items.length);
}

// "Room · 4 lights", "Light".
export function targetDetail(t) {
  if (!t) return "";
  const n = Number.isInteger(t.lights) ? t.lights : 1;
  return t.kind === "light" ? KIND_NAMES.light : `${KIND_NAMES[t.kind] || "Light"} · ${n} light${n === 1 ? "" : "s"}`;
}

// The new `lights_targets` after ticking or unticking one. Keeps the order, no repeats, at most 50.
export function toggleTarget(selected, id, on) {
  const list = (Array.isArray(selected) ? selected : []).filter((x) => typeof x === "string");
  const rest = list.filter((x) => x !== id);
  if (!on) return rest;
  return [...rest, id].slice(0, LIGHTS_MAX_TARGETS);
}

// How many of the selected ids exist among the targets (the rest are lights that went away).
export function selectedCount(selected, targets) {
  const ids = new Set((targets || []).map((t) => t.id));
  return (Array.isArray(selected) ? selected : []).filter((id) => ids.has(id)).length;
}

// The line under "Lights to use".
export function targetsHint({ targets, selected, enabled, state }) {
  if (!targets.length) {
    if (state === "connecting") return "Loading your rooms and lights…";
    if (state === "connected") return "No color lights found on this bridge.";
    if (state === "unreachable") return "Your rooms and lights show here once the bridge answers again.";
    return "Your rooms and lights show here once Afterglow is connected. Turn on Sync lights below.";
  }
  const n = selectedCount(selected, targets);
  if (!n) return enabled ? "Nothing picked yet, so your lights won't change. Tick the rooms or lights that should follow the music." : "Tick the rooms or lights that should follow the music.";
  return `${n} picked`;
}

// A bridge address typed by hand: a home network address (10.x, 172.16-31.x, 192.168.x, 169.254.x)
// or a name ending in .local. Same rule as the backend, so a wrong one is caught here, kindly.
// Returns { ok: true, host } or { ok: false, text }.
export function parseBridgeAddress(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return { ok: false, text: "Type the address of your Hue Bridge first." };
  const host = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const p = host.split(".").map(Number);
    if (p.some((n) => n > 255)) return { ok: false, text: ERROR_TEXT.bad_host };
    const [a, b] = p;
    const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    return home ? { ok: true, host } : { ok: false, text: ERROR_TEXT.bad_host };
  }
  if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.local$/i.test(host) && host.length <= 120) return { ok: true, host };
  return { ok: false, text: ERROR_TEXT.bad_host };
}

// What the page asks the main process to send as a `lights_action` (settings/lights.js checks it
// and adds the envelope: README.md, "Message format v1").
export const lightsActions = Object.freeze({
  discover: () => ({ action: "discover" }),
  pairBridge: (bridgeId) => ({ action: "pair", bridge_id: bridgeId }),
  pairHost: (host) => ({ action: "pair", host }),
  cancel: () => ({ action: "cancel" }),
  forget: () => ({ action: "forget" }),
  identify: (target) => ({ action: "identify", target }),
  goveeScan: () => ({ action: "govee_scan" }),
  bluetoothScan: () => ({ action: "bluetooth_scan" }),
  bluetoothIdentify: (target) => ({ action: "bluetooth_identify", target }),
  bluetoothForget: (target) => ({ action: "bluetooth_forget", target }),
  bluetoothMatch: (target, on) => ({ action: "bluetooth_match", target, on: Boolean(on) }),
  // prefs: any of { label, order, on_stop, warmth, tint }
  bluetoothSet: (target, prefs) => ({ action: "bluetooth_set", target, ...prefs }),
});
