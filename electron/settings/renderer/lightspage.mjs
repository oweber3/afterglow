// Settings > Lights: the page's wiring. The model is lights.mjs; the static markup is in index.html
// (page-lights). While this page is open the main process keeps the feed's `lights` topic on, and
// the backend's `lights` messages arrive here through the preload bridge.

import { ACCENT_SWATCHES } from "./model.mjs";
import {
  LIGHTS_DEFAULTS, normalizeLights, lightsScreen, lightsErrorText, buttonSecondsLeft, countdownText, BUTTON_SECONDS,
  groupTargets, targetDetail, toggleTarget, targetsHint, parseBridgeAddress, lightsActions, cancelStillApplies,
  NOT_AVAILABLE_AFTER_MS, LIGHTS_BRIGHTNESS, goveeErrorText, goveeDetail, showSyncOptions, GOVEE_LAN_HINT,
  beatNote, bluetoothErrorText, bluetoothDetail, BLUETOOTH_HINT,
} from "./lights.mjs";

const SOURCE_NOTES = {
  album: "The cover's colors, each on its share of your lights",
  accent: "One color: your accent color",
  fixed: "One color you pick",
};

// ctx: { bridge, $, send, sendThrottled, scheduleRender, isConnected(), current() (the settings as shown) }
export function createLightsPage(ctx) {
  const { bridge, $ } = ctx;
  let lights = null; // the last `lights` message, cleaned
  let open = false;
  let askedAt = 0;
  let waitTimer = null;
  let pressStart = null; // when the button wait began (this page's clock)
  let tickTimer = null;
  let cancelled = false;
  let manualOpen = false;
  let manualError = "";
  const identifying = new Set();
  let targetsKey = "";
  let bridgesKey = "";
  let goveeKey = "";
  let bluetoothKey = "";

  const screen = () => lightsScreen({
    lights,
    connected: ctx.isConnected(),
    waited: open && askedAt > 0 && Date.now() - askedAt >= NOT_AVAILABLE_AFTER_MS,
    cancelled,
  });

  function setOpen(on) {
    if (open === on) return;
    open = on;
    bridge.lightsSubscribe(on);
    clearTimeout(waitTimer);
    if (on) {
      askedAt = Date.now();
      waitTimer = setTimeout(() => ctx.scheduleRender(), NOT_AVAILABLE_AFTER_MS + 50);
    } else {
      stopTick();
      pressStart = null;
    }
  }

  function onMessage(msg) {
    const next = normalizeLights(msg);
    if (!next) return;
    if (cancelled && !cancelStillApplies(next)) cancelled = false;
    if (next.state === "press_button" && (!lights || lights.state !== "press_button")) pressStart = Date.now();
    if (next.state !== "press_button") pressStart = null;
    lights = next;
    if (open) ctx.scheduleRender();
  }

  // The backend restarted or the feed came back: it sends `lights` again on its own after we subscribe.
  function onConnection(connected) {
    if (!connected) return;
    askedAt = Date.now();
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => ctx.scheduleRender(), NOT_AVAILABLE_AFTER_MS + 50);
  }

  const act = (a) => bridge.lightsAction(a);

  // -- the pairing countdown --------------------------------------------------------
  function paintCountdown() {
    const left = buttonSecondsLeft(pressStart ?? Date.now(), Date.now());
    $("lights-countdown").textContent = countdownText(left);
    $("lights-press-fill").style.transform = `scaleX(${Math.max(0, Math.min(1, left / BUTTON_SECONDS))})`;
  }
  function startTick() {
    if (tickTimer) return;
    tickTimer = setInterval(paintCountdown, 250);
  }
  function stopTick() {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  // -- drawing ----------------------------------------------------------------------
  function show(id, on) { $(id).hidden = !on; }

  function render(eff, live) {
    const s = screen();
    const notes = {
      waiting: "Waiting for the lyrics service. Lights show here once it's running.",
      loading: "Looking for your lights…",
      unavailable: "Not available in this version of Afterglow. Update Afterglow to use lights.",
    };
    show("lights-note", Object.hasOwn(notes, s.kind));
    $("lights-note").textContent = notes[s.kind] || "";
    const code = s.error;
    show("lights-error", Boolean(code) && ["setup", "paired"].includes(s.kind));
    $("lights-error").textContent = lightsErrorText(code);

    const setup = s.kind === "setup";
    show("lights-setup", setup);
    show("lights-pairing", s.kind === "pairing");
    show("lights-paired", s.kind === "paired");
    if (s.kind === "pairing") {
      paintCountdown();
      startTick();
    } else stopTick();
    if (setup) renderSetup(s, live);
    if (s.kind === "paired") renderPaired(s, eff, live);
    const govee = ["setup", "paired"].includes(s.kind);
    show("lights-govee", govee);
    if (govee) renderGovee(eff, live);
    show("lights-bluetooth", govee);
    if (govee) renderBluetooth(eff, live);
    const sync = showSyncOptions(s.kind, lights);
    show("lights-sync", sync);
    if (sync) renderSync(eff, live);
  }

  function renderGovee(eff, live) {
    const g = lights.govee;
    const scanning = g.state === "searching";
    const scan = $("lights-govee-scan");
    scan.textContent = scanning ? "Scanning…" : g.devices.length || g.error ? "Scan again" : "Scan";
    scan.disabled = !live || scanning;
    $("lights-govee-note").textContent = scanning ? "Looking on your home network…" : "Looks for them on your home network";
    show("lights-govee-error", Boolean(g.error) && !scanning);
    $("lights-govee-error").textContent = goveeErrorText(g.error);
    // Until a light turns up, say plainly what to switch on (the error already says it after a scan).
    show("lights-govee-hint", !g.devices.length && !g.error);
    $("lights-govee-hint").textContent = GOVEE_LAN_HINT;

    const selected = Array.isArray(eff.lights_targets) ? eff.lights_targets : [];
    const key = JSON.stringify([g.devices, selected, live]);
    if (key === goveeKey) return;
    goveeKey = key;
    deviceSwitches($("lights-govee-devices"), g.devices, selected, live, goveeDetail);
  }

  function renderBluetooth(eff, live) {
    const b = lights.bluetooth;
    const scanning = b.state === "searching";
    const scan = $("lights-bluetooth-scan");
    scan.textContent = scanning ? "Scanning…" : b.devices.length || b.error ? "Scan again" : "Scan";
    scan.disabled = !live || scanning;
    $("lights-bluetooth-note").textContent = scanning ? "Looking for strips nearby…" : "Looks for them over Bluetooth";
    show("lights-bluetooth-error", Boolean(b.error) && !scanning);
    $("lights-bluetooth-error").textContent = bluetoothErrorText(b.error);
    show("lights-bluetooth-hint", !b.devices.length && !b.error);
    $("lights-bluetooth-hint").textContent = BLUETOOTH_HINT;

    const selected = Array.isArray(eff.lights_targets) ? eff.lights_targets : [];
    const key = JSON.stringify([b.devices, selected, live]);
    if (key === bluetoothKey) return;
    bluetoothKey = key;
    deviceSwitches($("lights-bluetooth-devices"), b.devices, selected, live, bluetoothDetail);
  }

  // One row per Govee light or Bluetooth strip, with its "Follow the music" switch (data-target).
  function deviceSwitches(box, devices, selected, live, detail) {
    const hadFocus = box.contains(document.activeElement) ? document.activeElement.dataset.target : null;
    box.replaceChildren(...devices.map((d) => {
      const row = document.createElement("label");
      row.className = "setting";
      row.classList.toggle("govee-off", d.online === false);
      const words = document.createElement("span");
      words.className = "text";
      words.textContent = d.name;
      const small = document.createElement("small");
      small.textContent = detail(d);
      words.append(small);
      const control = document.createElement("span");
      control.className = "control end";
      const follow = document.createElement("span");
      follow.className = "follow";
      follow.textContent = "Follow the music";
      follow.setAttribute("aria-hidden", "true");
      const sw = document.createElement("input");
      sw.type = "checkbox";
      sw.setAttribute("role", "switch");
      sw.className = "switch";
      sw.checked = selected.includes(d.id);
      sw.disabled = !live;
      sw.dataset.target = d.id;
      sw.setAttribute("aria-label", `${d.name}: follow the music`);
      control.append(follow, sw);
      row.append(words, control);
      return row;
    }));
    if (hadFocus) box.querySelector(`[data-target="${CSS.escape(hadFocus)}"]`)?.focus();
  }

  function renderSetup(s, live) {
    const search = $("lights-search");
    search.textContent = s.searching ? "Searching…" : lights && (lights.bridges.length || s.error) ? "Search again" : "Search for Hue Bridge";
    search.disabled = !live || s.searching || s.state === "connecting";
    search.classList.toggle("primary", !(lights && lights.bridges.length));
    $("lights-search-note").textContent = s.busy || "Looks for it on your home network";

    const bridges = lights ? lights.bridges : [];
    const key = JSON.stringify([bridges, live, s.state]);
    if (key !== bridgesKey) {
      bridgesKey = key;
      const box = $("lights-bridges");
      box.replaceChildren(...bridges.map((b) => {
        const row = document.createElement("div");
        row.className = "setting";
        const text = document.createElement("div");
        text.className = "text";
        text.textContent = b.name;
        const small = document.createElement("small");
        small.textContent = b.host ? `${b.host} · found on your network` : "Found on your network";
        text.append(small);
        const control = document.createElement("span");
        control.className = "control end";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn small primary";
        btn.textContent = "Pair";
        btn.disabled = !live || s.state === "connecting";
        btn.setAttribute("aria-label", `Pair with ${b.name}${b.host ? ` at ${b.host}` : ""}`);
        btn.addEventListener("click", () => act(lightsActions.pairBridge(b.id)));
        control.append(btn);
        row.append(text, control);
        return row;
      }));
    }

    $("lights-manual-toggle").setAttribute("aria-expanded", String(manualOpen));
    const manualForm = $("lights-manual-form");
    const manualWasHidden = manualForm.hidden;
    show("lights-manual-form", manualOpen);
    if (manualWasHidden && manualOpen) ctx.animateReveal?.(manualForm);
    $("lights-host-pair").disabled = !live;
    if (manualError) {
      show("lights-error", true);
      $("lights-error").textContent = manualError;
    }
  }

  function renderPaired(s, eff, live) {
    $("lights-bridge-name").textContent = s.bridge.name;
    const st = $("lights-bridge-status");
    st.textContent = s.status.text;
    st.dataset.tone = s.status.tone;
    $("lights-forget").disabled = !live;

    const selected = Array.isArray(eff.lights_targets) ? eff.lights_targets : [];
    const hint = $("lights-targets-hint");
    hint.textContent = targetsHint({ targets: lights.targets, selected, enabled: eff.lights_enabled, state: s.state });
    const key = JSON.stringify([lights.targets, selected, live, [...identifying]]);
    if (key !== targetsKey) {
      targetsKey = key;
      renderTargets(selected, live);
    }
  }

  function renderSync(eff, live) {
    const on = eff.lights_enabled === true;
    $("lights-enabled").checked = on;
    $("lights-enabled").disabled = !live;
    $("lights-options").classList.toggle("dim", !on);
    const source = eff.lights_source || LIGHTS_DEFAULTS.lights_source;
    for (const r of document.querySelectorAll('input[name="lights-source"]')) {
      r.checked = r.value === source;
      r.disabled = !live;
    }
    $("lights-source-note").textContent = SOURCE_NOTES[source] || "";
    const fixed = source === "fixed";
    const pickEl = $("lights-pick");
    const wasHidden = pickEl.hidden;
    show("lights-pick", fixed);
    if (wasHidden && fixed) ctx.animateReveal?.(pickEl);
    const picker = $("lights-color");
    const color = eff.lights_color || LIGHTS_DEFAULTS.lights_color;
    if (picker.value !== color) picker.value = color;
    picker.disabled = !live || !fixed;
    for (const b of $("lights-swatches").children) {
      b.disabled = !live || !fixed;
      b.setAttribute("aria-pressed", String(fixed && color === b.dataset.color));
    }
    const range = $("lights-brightness");
    range.disabled = !live;
    const level = eff.lights_brightness ?? LIGHTS_DEFAULTS.lights_brightness;
    if (!range.matches(":active") && String(range.value) !== String(level)) range.value = level;
    $("lights-brightness-value").textContent = `${Math.round(level * 100)}%`;
    const beat = eff.lights_beat || LIGHTS_DEFAULTS.lights_beat;
    for (const r of document.querySelectorAll('input[name="lights-beat"]')) {
      r.checked = r.value === beat;
      r.disabled = !live;
    }
    $("lights-beat-note").textContent = beatNote(beat, { reducedMotion: eff.reduced_motion === true });
    for (const r of document.querySelectorAll('input[name="lights-speed"]')) {
      r.checked = r.value === (eff.lights_speed || LIGHTS_DEFAULTS.lights_speed);
      r.disabled = !live;
    }
    $("lights-dim").checked = eff.lights_dim_on_pause !== false;
    $("lights-dim").disabled = !live;
  }

  function renderTargets(selected, live) {
    const box = $("lights-targets");
    const hadFocus = box.contains(document.activeElement) ? document.activeElement.dataset.target : null;
    box.replaceChildren(...groupTargets(lights.targets).flatMap((g) => {
      const title = document.createElement("h4");
      title.className = "tgt-title";
      title.id = `lights-g-${g.kind}`;
      title.textContent = g.title;
      const group = document.createElement("div");
      group.className = "group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-labelledby", title.id);
      for (const t of g.items) {
        const row = document.createElement("div");
        row.className = "setting tgt";
        const label = document.createElement("label");
        label.className = "text tgt-pick";
        const box2 = document.createElement("input");
        box2.type = "checkbox";
        box2.className = "check";
        box2.checked = selected.includes(t.id);
        box2.disabled = !live;
        box2.dataset.target = t.id;
        const words = document.createElement("span");
        words.textContent = t.name;
        const small = document.createElement("small");
        small.textContent = targetDetail(t);
        words.append(small);
        label.append(box2, words);
        const id = document.createElement("button");
        id.type = "button";
        id.className = "btn small";
        const busy = identifying.has(t.id);
        id.textContent = busy ? "Blinking…" : "Identify";
        id.disabled = !live || busy;
        id.setAttribute("aria-label", `Identify ${t.name}: make it blink once`);
        id.dataset.identify = t.id;
        row.append(label, id);
        group.append(row);
      }
      return [title, group];
    }));
    if (hadFocus) box.querySelector(`[data-target="${CSS.escape(hadFocus)}"]`)?.focus();
  }

  // -- controls ---------------------------------------------------------------------
  $("lights-search").addEventListener("click", () => {
    cancelled = false;
    manualError = "";
    act(lightsActions.discover());
  });
  $("lights-manual-toggle").addEventListener("click", () => {
    manualOpen = !manualOpen;
    manualError = "";
    ctx.scheduleRender();
    if (manualOpen) setTimeout(() => $("lights-host").focus(), 0);
  });
  $("lights-manual-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const r = parseBridgeAddress($("lights-host").value);
    if (!r.ok) {
      manualError = r.text;
      ctx.scheduleRender();
      return;
    }
    manualError = "";
    cancelled = false;
    act(lightsActions.pairHost(r.host));
    ctx.scheduleRender();
  });
  $("lights-host").addEventListener("input", () => {
    if (!manualError) return;
    manualError = "";
    ctx.scheduleRender();
  });
  // `cancel` stops the backend's button wait without touching an existing pairing. The page goes
  // back to its start screen at once and ignores the rest of the wait (a late button_timeout too).
  $("lights-cancel").addEventListener("click", () => {
    cancelled = true;
    act(lightsActions.cancel());
    ctx.scheduleRender();
    requestAnimationFrame(() => requestAnimationFrame(() => $("lights-search").focus()));
  });
  $("lights-forget").addEventListener("click", () => {
    cancelled = false;
    act(lightsActions.forget());
  });
  $("lights-targets").addEventListener("change", (e) => {
    const id = e.target.dataset && e.target.dataset.target;
    if (!id) return;
    const current = ctx.current().lights_targets;
    ctx.send({ lights_targets: toggleTarget(current, id, e.target.checked) });
  });
  $("lights-targets").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-identify]");
    if (!btn) return;
    const id = btn.dataset.identify;
    act(lightsActions.identify(id));
    identifying.add(id);
    setTimeout(() => { identifying.delete(id); ctx.scheduleRender(); }, 1800);
    ctx.scheduleRender();
  });
  $("lights-govee-scan").addEventListener("click", () => act(lightsActions.goveeScan()));
  $("lights-bluetooth-scan").addEventListener("click", () => act(lightsActions.bluetoothScan()));
  for (const box of ["lights-govee-devices", "lights-bluetooth-devices"]) {
    $(box).addEventListener("change", (e) => {
      const id = e.target.dataset && e.target.dataset.target;
      if (!id) return;
      ctx.send({ lights_targets: toggleTarget(ctx.current().lights_targets, id, e.target.checked) });
    });
  }
  $("lights-enabled").addEventListener("change", (e) => ctx.send({ lights_enabled: e.target.checked }));
  $("lights-source").addEventListener("change", (e) => {
    if (e.target.name === "lights-source") ctx.send({ lights_source: e.target.value });
  });
  const picker = $("lights-color");
  picker.addEventListener("input", () => ctx.sendThrottled("lights-color", { lights_color: picker.value }));
  picker.addEventListener("change", () => ctx.sendThrottled("lights-color", { lights_color: picker.value }, true));
  for (const sw of ACCENT_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.color = sw.value;
    b.title = sw.label;
    b.setAttribute("aria-label", sw.label);
    b.style.background = sw.value;
    b.addEventListener("click", () => ctx.send({ lights_color: sw.value }));
    $("lights-swatches").append(b);
  }
  const range = $("lights-brightness");
  range.min = LIGHTS_BRIGHTNESS.min;
  range.max = LIGHTS_BRIGHTNESS.max;
  range.step = LIGHTS_BRIGHTNESS.step;
  const level = () => Math.round(Number(range.value) * 100) / 100;
  range.addEventListener("input", () => ctx.sendThrottled("lights-brightness", { lights_brightness: level() }));
  range.addEventListener("change", () => ctx.sendThrottled("lights-brightness", { lights_brightness: level() }, true));
  $("lights-beat").addEventListener("change", (e) => {
    if (e.target.name === "lights-beat") ctx.send({ lights_beat: e.target.value });
  });
  $("lights-speed").addEventListener("change", (e) => {
    if (e.target.name === "lights-speed") ctx.send({ lights_speed: e.target.value });
  });
  $("lights-dim").addEventListener("change", (e) => ctx.send({ lights_dim_on_pause: e.target.checked }));

  return {
    setOpen,
    onMessage,
    onConnection,
    render,
    // What the page's drawing depends on, for render()'s "nothing changed" check.
    stateKey: () => JSON.stringify([lights, screen().kind, cancelled, manualOpen, manualError, [...identifying]]),
  };
}
