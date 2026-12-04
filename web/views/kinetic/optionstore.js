// This view's own options (the list is in options.js) and where their values come from.
// The same file sits in kinetic/, neon/ and ribbon/ (tests/test_view_optionstore.mjs checks
// the copies match).
//
// A value comes from, in order: a URL parameter named like the setting (?kinetic_card=off, for
// testing), the backend's `settings` message once the backend knows the key, a choice saved in
// this browser (localStorage) while it does not, then the option's default.
// The local store is a bridge: the backend ignores set_settings keys it does not know, so until
// the keys are added there (afterglow/config.py) a change made in the quick panel is kept here.
// As soon as a `settings` message carries a key, the backend owns it and the local copy goes.
//
// Option spec: { key, label, kind: "choice" | "toggle", values: [{value, label}], default }.

// The value of one option from a raw source value, or undefined when it is not valid.
export function validValue(spec, v) {
  if (spec.kind === "toggle") {
    if (typeof v === "boolean") return v;
    if (v === "1" || v === "on" || v === "true") return true;
    if (v === "0" || v === "off" || v === "false") return false;
    return undefined;
  }
  return spec.values.some((x) => x.value === v) ? v : undefined;
}

// Every option's value: URL, then backend (only for keys it knows), then local, then default.
export function resolveOptions(specs, { params = null, settings = {}, known = new Set(), local = {} } = {}) {
  const out = {};
  for (const s of specs) {
    const url = params && params.get ? params.get(s.key) : undefined;
    let v = url == null ? undefined : validValue(s, url);
    if (v === undefined && known.has(s.key)) v = validValue(s, settings[s.key]);
    if (v === undefined && !known.has(s.key)) v = validValue(s, local[s.key]);
    out[s.key] = v === undefined ? s.default : v;
  }
  return out;
}

// Split a set_settings patch: { backend: {...} | null, local: {...} | null } (local = this view's
// keys the backend does not know yet, valid values only; an invalid value is dropped).
export function splitPatch(specs, patch, known) {
  const byKey = new Map(specs.map((s) => [s.key, s]));
  const backend = {}, local = {};
  for (const [k, v] of Object.entries(patch || {})) {
    const s = byKey.get(k);
    if (!s || known.has(k)) { backend[k] = v; continue; }
    const ok = validValue(s, v);
    if (ok !== undefined) local[k] = ok;
  }
  return { backend: Object.keys(backend).length ? backend : null, local: Object.keys(local).length ? local : null };
}

function readLocal(storage, storageKey) {
  try {
    const raw = storage && storage.getItem(storageKey);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function writeLocal(storage, storageKey, obj) {
  try {
    if (!storage) return;
    if (Object.keys(obj).length) storage.setItem(storageKey, JSON.stringify(obj));
    else storage.removeItem(storageKey);
  } catch { /* storage full or unavailable: kept for this window only */ }
}

// The store. `ag` is the view's client (AfterglowClient or the demo client).
//   store.values      every option's current value (recomputed on each change)
//   store.on(fn)      fn(values) after any change; returns an unsubscribe function
//   store.panelClient a stand-in for `ag` to give mountQuickPanel: it shows and saves these
//                     options as if they were ordinary settings
export function createOptionStore(ag, specs, { view, params = null, storage = null } = {}) {
  const storageKey = `afterglow.${view}.options`;
  const keys = specs.map((s) => s.key);
  const known = new Set();
  let local = readLocal(storage, storageKey);
  const listeners = new Set();
  const store = { values: {} };
  const recompute = () => {
    const next = resolveOptions(specs, { params, settings: ag.settings || {}, known, local });
    if (keys.every((k) => next[k] === store.values[k])) return;   // nothing changed
    store.values = next;
    for (const fn of [...listeners]) {
      try { fn(store.values); } catch (e) { console.error(e); }
    }
  };
  store.on = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  store.set = (patch) => {
    const { backend, local: mine } = splitPatch(specs, patch, known);
    if (mine) {
      local = { ...local, ...mine };
      writeLocal(storage, storageKey, local);
      recompute();
    }
    return backend ? ag.setSettings(backend) : true;
  };
  // The settings the quick panel reads: the backend's, plus this view's options as they stand.
  store.settings = () => ({ ...(ag.settings || {}), ...store.values });
  const panelListeners = new Set();
  store.on(() => { for (const fn of [...panelListeners]) fn(store.settings()); });
  store.panelClient = new Proxy(ag, {
    get(target, prop) {
      if (prop === "settings") return store.settings();
      if (prop === "setSettings") return (patch) => store.set(patch);
      if (prop === "on") {
        return (event, fn) => {
          if (event !== "settings") return target.on(event, fn);
          panelListeners.add(fn);
          const off = target.on("settings", () => fn(store.settings()));
          return () => { panelListeners.delete(fn); off(); };
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  // A `settings` message names the keys the backend knows. The client emits "settings" before
  // "message", so the values are worked out again once a key is newly known.
  ag.on("message", (msg) => {
    if (!msg || msg.type !== "settings") return;
    let learned = false, dropped = false;
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(msg, k) && !known.has(k)) {
        known.add(k);
        learned = true;
        if (k in local) { delete local[k]; dropped = true; }
      }
    }
    if (dropped) writeLocal(storage, storageKey, local);
    if (learned) recompute();
  });
  ag.on("settings", recompute);
  // another window of this view (another monitor) changed a choice: follow it
  const win = typeof window !== "undefined" ? window : null;
  if (storage && win && win.addEventListener) {
    win.addEventListener("storage", (e) => {
      if (e.key !== storageKey) return;
      local = readLocal(storage, storageKey);
      for (const k of known) delete local[k];
      recompute();
    });
  }
  recompute();
  return store;
}
