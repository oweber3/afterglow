// Settings page. Feed messages arrive from the main process through the
// preload bridge (window.afterglowSettings); every change goes straight back
// as a `set_settings` patch. Nothing is saved here: the backend saves and
// echoes the result, which turns the "Saving…" note into "Saved".

import {
  VIEW_CHOICES, OFFSET_SLIDER, DEFAULTS, PendingEdits, flattenState, diagramLayout, sortMonitors,
  viewLabel, formatOffset, percent, statusParts, accentColor, monitorOn, monitorSwitchPatch, monitorViewPatch,
  TEXT_SCALE, ACCENT_ALBUM, ACCENT_SWATCHES, GLOW_PRESETS, glowPresetOf, isHexColor, updatesView,
  alignRow, VIEW_GROUPS, groupSummary, screensShowing, onScreensLabel,
} from "./model.mjs";
import { previewEl } from "../../home/renderer/previews.mjs";

const bridge = window.afterglowSettings;
const $ = (id) => document.getElementById(id);

const server = { settings: null, monitors: null, status: null, track: null, connected: false, loginItem: null, appPrefs: null, updates: null };
const pending = new PendingEdits({ timeoutMs: 3000 });
const lastViews = new Map(); // monitor id -> last view other than "off"
let selectedId = null;

// -- sending -----------------------------------------------------------------------

function send(patch) {
  pending.add(patch, Date.now());
  bridge.setSettings(patch);
  showSaved("saving");
  render();
}

// Sliders send at most every 120 ms while dragging, and once more when let go.
const throttles = new Map();
function sendThrottled(key, patch, final = false) {
  let t = throttles.get(key);
  if (!t) throttles.set(key, (t = { timer: null, last: 0, patch: null, sent: "" }));
  t.patch = patch;
  pending.add(patch, Date.now()); // show the value at once
  render();
  const go = () => {
    clearTimeout(t.timer);
    t.timer = null;
    t.last = Date.now();
    const json = JSON.stringify(t.patch);
    if (t.patch && json !== t.sent) {
      t.sent = json;
      send(t.patch);
    }
    t.patch = null;
  };
  if (final) {
    go();
    t.sent = ""; // only skip repeats within one drag
  } else if (Date.now() - t.last >= 120) go();
  else if (!t.timer) t.timer = setTimeout(go, 120 - (Date.now() - t.last));
}

let savedTimer = null;
function showSaved(state) {
  const el = $("saved");
  clearTimeout(savedTimer);
  el.classList.remove("fade", "ok", "err");
  if (state === "saving") el.textContent = "Saving…";
  else if (state === "ok") {
    el.textContent = "✓ Saved";
    el.classList.add("ok");
    savedTimer = setTimeout(() => el.classList.add("fade"), 1500);
  } else if (state === "err") {
    el.textContent = server.connected ? "Not saved (the backend didn't accept it)" : "Not saved (backend not connected)";
    el.classList.add("err");
    savedTimer = setTimeout(() => el.classList.add("fade"), 4000);
  }
}

function reconcile() {
  if (!pending.size) return;
  const { confirmed, failed } = pending.reconcile(flattenState(server.settings, server.monitors), Date.now());
  if (failed.length) showSaved("err");
  else if (confirmed.length && !pending.size) showSaved("ok");
  if (confirmed.length || failed.length) render();
}
setInterval(reconcile, 500);

// -- incoming ----------------------------------------------------------------------

bridge.onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "snapshot":
      Object.assign(server, {
        settings: msg.settings, monitors: msg.monitors, status: msg.status,
        track: msg.track, connected: msg.connected, loginItem: msg.loginItem,
        appPrefs: msg.appPrefs || null, updates: msg.updates || null,
      });
      break;
    case "settings": server.settings = msg; break;
    case "monitors": server.monitors = msg; break;
    case "status": server.status = msg; break;
    case "track": server.track = msg.track || null; break;
    case "connection": server.connected = msg.connected; break;
    case "login_item": server.loginItem = msg; break;
    case "updates": server.updates = msg; break;
    default: return;
  }
  reconcile();
  render();
});

// -- rendering ---------------------------------------------------------------------

function render() {
  const eff = { ...DEFAULTS, ...pending.effective(flattenState(server.settings, server.monitors)) };
  const live = server.connected && Boolean(server.settings);

  renderScreens(eff, live && Boolean(server.monitors));

  // Lyrics offset
  const off = $("offset");
  setRange(off, Math.max(OFFSET_SLIDER.min, Math.min(OFFSET_SLIDER.max, eff.lyrics_offset_ms)));
  off.disabled = !live;
  $("offset-value").textContent = formatOffset(eff.lyrics_offset_ms);
  $("offset-reset").disabled = !live || eff.lyrics_offset_ms === 0;

  // Lyric text size
  setRange($("text-scale"), eff.lyrics_text_scale, !live);
  $("text-scale-value").textContent = percent(eff.lyrics_text_scale);
  $("text-scale-reset").disabled = !live || Math.abs(eff.lyrics_text_scale - 1) < 1e-6;

  // Accent colour
  const fixed = isHexColor(eff.accent_color);
  if (fixed) lastFixed = eff.accent_color;
  for (const r of document.querySelectorAll('input[name="accent-mode"]')) {
    r.checked = r.value === (fixed ? "fixed" : "album");
    r.disabled = !live;
  }
  const picker = $("accent-color");
  const shown = fixed ? eff.accent_color : lastFixed || accentColor(server.track);
  if (picker.value !== shown) picker.value = shown;
  picker.disabled = !live || !fixed;
  $("accent-pick").hidden = !fixed;
  for (const b of $("accent-swatches").children) {
    b.disabled = !live || !fixed;
    b.setAttribute("aria-pressed", String(fixed && eff.accent_color === b.dataset.color));
  }

  // Glow
  setChecked($("glow-on"), eff.glow_enabled, !live);
  for (const r of document.querySelectorAll('input[name="glow-style"]')) {
    r.checked = r.value === eff.glow_style;
    r.disabled = !live;
  }
  setRange($("glow-border"), eff.glow_border_px, !live);
  $("glow-border-value").textContent = `${eff.glow_border_px} px`;
  setRange($("glow-brightness"), eff.glow_brightness, !live);
  $("glow-brightness-value").textContent = percent(eff.glow_brightness);
  setRange($("glow-beat"), eff.glow_beat_sensitivity, !live);
  $("glow-beat-value").textContent = percent(eff.glow_beat_sensitivity);
  const preset = glowPresetOf(eff);
  for (const r of document.querySelectorAll('input[name="glow-preset"]')) {
    r.checked = r.value === preset;
    r.disabled = !live;
  }
  $("glow-preset-note").textContent = preset ? "Sets the three sliders below together" : "Custom: the sliders below are not on a preset";
  $("glow-group").classList.toggle("dim", !eff.glow_enabled);

  // Lyrics, all screens
  for (const [name, key] of [["lyrics-font", "lyrics_font"], ["lyrics-align", "lyrics_align"]]) {
    for (const r of document.querySelectorAll(`input[name="${name}"]`)) {
      r.checked = r.value === eff[key];
      r.disabled = !live;
    }
  }

  // Each look's own options
  renderViewGroups(eff, live);

  // Lyric alignment: off when no screen shows a view it applies to
  const ar = alignRow(eff);
  for (const r of document.querySelectorAll('input[name="lyrics-align"]')) r.disabled = !live || ar.disabled;
  $("lyrics-align").classList.toggle("disabled", ar.disabled);
  $("lyrics-align-note").textContent = ar.note;

  // General
  setChecked($("reduced-motion"), eff.reduced_motion, !live);
  const li = server.loginItem || { supported: false, openAtLogin: false, note: "" };
  setChecked($("startup"), li.openAtLogin, !li.supported);
  $("startup").closest(".setting").classList.toggle("disabled", !li.supported);
  if (li.label) $("startup-label").textContent = li.label;
  $("startup-note").textContent = li.note || "Starts Afterglow when you sign in to Windows";
  if (li.platform === "darwin") $("close-quits-note").textContent = "Otherwise it keeps running in the menu bar";
  const ap = server.appPrefs;
  setChecked($("start-full-screen"), ap && ap.start_full_screen, !ap);
  setChecked($("close-quits"), ap && ap.close_quits, !ap);
  renderUpdates(ap);

  renderStatus();
}

// Version, "Check for updates", the button for what comes next, and the
// "Install updates automatically" switch (Windows only: a Mac can't install by itself).
function renderUpdates(ap) {
  const u = updatesView(server.updates);
  $("app-version").textContent = u.version;
  $("update-line").textContent = u.line;
  const act = $("update-action");
  act.hidden = !u.actionLabel;
  act.textContent = u.actionLabel || "";
  const check = $("update-check");
  check.disabled = !u.canCheck || u.busy;
  $("auto-update-row").hidden = !u.showAutoInstall;
  setChecked($("auto-update"), ap ? ap.auto_update !== false : true, !ap || !u.canCheck);
  $("auto-update-row").classList.toggle("disabled", !ap || !u.canCheck);
}

function setChecked(el, value, disabled) {
  el.checked = Boolean(value);
  if (disabled !== undefined) el.disabled = disabled;
}

// Don't move a slider under the user's pointer.
function setRange(el, value, disabled) {
  if (disabled !== undefined) el.disabled = disabled;
  if (dragging === el) return;
  if (String(el.value) !== String(value)) el.value = value;
}
let dragging = null;
let lastFixed = null; // the last fixed accent colour (kept for the greyed-out picker)
document.addEventListener("pointerdown", (e) => { if (e.target.matches('input[type="range"]')) dragging = e.target; });
document.addEventListener("pointerup", () => { dragging = null; });

function renderScreens(eff, live) {
  setChecked($("all-monitors"), eff.all_monitors_enabled, !live);
  const mons = sortMonitors(server.monitors ? server.monitors.monitors : []);
  $("no-monitors").hidden = mons.length > 0;
  $("monitor").hidden = mons.length === 0;
  for (const m of mons) {
    const v = eff[`monitors.${m.id}.view`];
    if (v && v !== "off") lastViews.set(m.id, v);
  }
  if (!mons.some((m) => m.id === selectedId)) {
    const main = mons.find((m) => m.primary) || mons[0];
    selectedId = main ? main.id : null;
  }
  renderDiagram(mons, eff);
  const sel = mons.find((m) => m.id === selectedId);
  if (!sel) return;

  const view = eff[`monitors.${sel.id}.view`];
  const enabled = eff[`monitors.${sel.id}.enabled`];
  $("mon-name").textContent = `${mons.indexOf(sel) + 1}: ${sel.name || sel.id}`;
  $("mon-detail").textContent = [
    `${sel.width}×${sel.height}`, sel.orientation, sel.primary ? "main monitor" : null,
    eff.all_monitors_enabled ? null : "all monitors are off",
  ].filter(Boolean).join(" · ");
  setChecked($("mon-on"), monitorOn(enabled, view), !live);

  const box = $("mon-view-tiles");
  if (!box.querySelector("input")) {
    for (const c of VIEW_CHOICES) {
      const label = document.createElement("label");
      label.innerHTML = `<input type="radio" name="mon-view"><span class="tile"><em></em></span>`;
      label.querySelector("input").value = c.value;
      label.querySelector("em").textContent = c.label;
      label.querySelector(".tile").prepend(previewEl(c.value));
      box.append(label);
    }
  }
  for (const r of box.querySelectorAll("input")) {
    r.checked = r.value === view;
    r.disabled = !live;
  }
}

let diagramKey = "";
function renderDiagram(mons, eff) {
  const box = $("diagram");
  const { width, height } = box.getBoundingClientRect();
  const key = JSON.stringify([width, height, mons.map((m) => [m.id, m.x, m.y, m.width, m.height, m.name])]);
  if (key !== diagramKey) {
    diagramKey = key;
    const focusedId = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    const { rects } = diagramLayout(mons, width, height, { padding: 14, gap: 3 });
    box.replaceChildren(...rects.map((r) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mon";
      b.dataset.id = r.id;
      Object.assign(b.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      b.innerHTML = `<span class="num"></span><b></b><span class="view"></span>`;
      b.addEventListener("click", () => { selectedId = r.id; render(); });
      return b;
    }));
    if (focusedId) box.querySelector(`[data-id="${CSS.escape(focusedId)}"]`)?.focus();
  }
  for (const b of box.querySelectorAll(".mon")) {
    const i = mons.findIndex((m) => m.id === b.dataset.id);
    const m = mons[i];
    const view = eff[`monitors.${m.id}.view`];
    const active = eff.all_monitors_enabled && monitorOn(eff[`monitors.${m.id}.enabled`], view);
    b.querySelector(".num").textContent = String(i + 1);
    b.querySelector("b").textContent = m.name || m.id;
    b.querySelector(".view").textContent = active ? viewLabel(view) : "Off";
    b.classList.toggle("active", active);
    b.classList.toggle("off", !active);
    b.classList.toggle("selected", m.id === selectedId);
    b.setAttribute("aria-pressed", String(m.id === selectedId));
    b.setAttribute("aria-label", `Monitor ${i + 1}, ${m.name || m.id}${m.primary ? " (main)" : ""}: ${active ? viewLabel(view) : "off"}`);
  }
}
new ResizeObserver(() => render()).observe($("diagram"));

function renderStatus() {
  const p = statusParts(server);
  $("conn-dot").classList.toggle("ok", p.connected);
  $("conn-dot").classList.toggle("wait", !p.connected);
  $("st-backend").textContent = `Backend ${p.backend}`;
  $("st-source").textContent = p.source;
  $("st-track").textContent = p.track;
  $("st-track").title = p.track;
  $("st-lyrics").textContent = p.lyrics;
}

// -- controls ----------------------------------------------------------------------

$("all-monitors").addEventListener("change", (e) => send({ all_monitors_enabled: e.target.checked }));
$("mon-on").addEventListener("change", (e) => {
  if (!selectedId) return;
  const flat = pending.effective(flattenState(server.settings, server.monitors));
  send(monitorSwitchPatch(selectedId, e.target.checked, flat[`monitors.${selectedId}.view`], lastViews.get(selectedId)));
});
$("mon-views").addEventListener("change", (e) => {
  if (selectedId && e.target.name === "mon-view") send(monitorViewPatch(selectedId, e.target.value));
});

const offset = $("offset");
offset.addEventListener("input", () => sendThrottled("offset", { lyrics_offset_ms: Number(offset.value) }));
offset.addEventListener("change", () => sendThrottled("offset", { lyrics_offset_ms: Number(offset.value) }, true));
$("offset-reset").addEventListener("click", () => send({ lyrics_offset_ms: 0 }));

$("glow-on").addEventListener("change", (e) => send({ glow_enabled: e.target.checked }));
$("glow-style").addEventListener("change", (e) => {
  if (e.target.name === "glow-style") send({ glow_style: e.target.value });
});
for (const [id, key] of [["glow-border", "glow_border_px"], ["glow-brightness", "glow_brightness"], ["glow-beat", "glow_beat_sensitivity"]]) {
  const el = $(id);
  const value = () => (key === "glow_border_px" ? Math.round(Number(el.value)) : Math.round(Number(el.value) * 100) / 100);
  el.addEventListener("input", () => sendThrottled(key, { [key]: value() }));
  el.addEventListener("change", () => sendThrottled(key, { [key]: value() }, true));
}

for (const [name, key] of [["lyrics-font", "lyrics_font"], ["lyrics-align", "lyrics_align"]]) {
  $(name).addEventListener("change", (e) => {
    if (e.target.name === name) send({ [key]: e.target.value });
  });
}

const scale = $("text-scale");
const scaleValue = () => Math.round(Number(scale.value) * 100) / 100;
scale.min = TEXT_SCALE.min;
scale.max = TEXT_SCALE.max;
scale.step = TEXT_SCALE.step;
scale.addEventListener("input", () => sendThrottled("scale", { lyrics_text_scale: scaleValue() }));
scale.addEventListener("change", () => sendThrottled("scale", { lyrics_text_scale: scaleValue() }, true));
$("text-scale-reset").addEventListener("click", () => send({ lyrics_text_scale: 1 }));

$("accent-mode").addEventListener("change", (e) => {
  if (e.target.name !== "accent-mode") return;
  send({ accent_color: e.target.value === "fixed" ? lastFixed || accentColor(server.track) : ACCENT_ALBUM });
});
const accentPicker = $("accent-color");
accentPicker.addEventListener("input", () => sendThrottled("accent", { accent_color: accentPicker.value }));
accentPicker.addEventListener("change", () => sendThrottled("accent", { accent_color: accentPicker.value }, true));
for (const sw of ACCENT_SWATCHES) {
  const b = document.createElement("button");
  b.type = "button";
  b.dataset.color = sw.value;
  b.title = sw.label;
  b.setAttribute("aria-label", sw.label);
  b.style.background = sw.value;
  b.addEventListener("click", () => send({ accent_color: sw.value }));
  $("accent-swatches").append(b);
}

$("glow-preset").addEventListener("change", (e) => {
  const p = GLOW_PRESETS[e.target.value];
  if (e.target.name === "glow-preset" && p) send({ ...p });
});
$("reduced-motion").addEventListener("change", (e) => send({ reduced_motion: e.target.checked }));
$("startup").addEventListener("change", async (e) => {
  const want = e.target.checked;
  showSaved("saving");
  try {
    server.loginItem = await bridge.setLaunchAtStartup(want);
    showSaved(server.loginItem && server.loginItem.openAtLogin === want ? "ok" : "err");
  } catch {
    showSaved("err");
  }
  render();
});

// The app's own settings: kept by the main process (config.json "desktop_app"), not the backend.
async function setAppPref(key, value) {
  showSaved("saving");
  try {
    const res = await bridge.setAppPrefs({ [key]: value });
    if (res) server.appPrefs = res;
    showSaved(res && res.saved && res[key] === value ? "ok" : "err");
  } catch {
    showSaved("err");
  }
  render();
}
$("start-full-screen").addEventListener("change", (e) => setAppPref("start_full_screen", e.target.checked));
$("close-quits").addEventListener("change", (e) => setAppPref("close_quits", e.target.checked));
$("auto-update").addEventListener("change", (e) => setAppPref("auto_update", e.target.checked));
async function updatesAction(action) {
  try {
    const res = await bridge.updates(action);
    if (res) server.updates = res;
  } catch { /* the main process answers with an updates message anyway */ }
  render();
}
$("update-check").addEventListener("click", () => updatesAction("check"));
$("update-action").addEventListener("click", () => updatesAction("act"));

// -- Customize: one folding group per look, built from VIEW_GROUPS (model.mjs) ----------
// A choice row's radios are named and id'd after its key (e.g. "album_background"); a switch is
// the checkbox with that id. Open groups are remembered.
const OPEN_KEY = "afterglow.settings.openLooks";
let openLooks = new Set();
try { openLooks = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || "[]")); } catch { /* storage unavailable */ }

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function textCell(tag, row, forId) {
  const t = el(tag, "text", row.label);
  if (forId) t.htmlFor = forId;
  if (row.help) t.append(el("small", "", row.help));
  return t;
}
function buildViewGroups() {
  const box = $("view-groups");
  for (const g of VIEW_GROUPS) {
    const d = el("details", "view");
    d.dataset.view = g.view;
    d.open = openLooks.has(g.view);
    const sum = el("summary");
    const name = el("span", "view-name");
    name.append(el("b", "", g.label), el("small", "view-sum"));
    sum.append(previewEl(g.view), name, el("span", "on-screens"), el("span", "chev"));
    const body = el("div", "group");
    for (const row of g.rows) {
      if (row.type === "switch") {
        const lab = el("label", "setting");
        const input = el("input");
        Object.assign(input, { type: "checkbox", id: row.key });
        input.setAttribute("role", "switch");
        input.addEventListener("change", () => send({ [row.key]: input.checked }));
        const ctl = el("span", "control end");
        ctl.append(input);
        lab.append(textCell("span", row), ctl);
        body.append(lab);
      } else {
        const fs = el("fieldset", "setting");
        fs.id = row.key;
        const chips = el("div", row.font ? "control chips fonts" : "control chips");
        for (const [value, label] of row.options) {
          const lab = el("label");
          const input = el("input");
          Object.assign(input, { type: "radio", name: row.key, value });
          lab.append(input, el("span", "", label));
          chips.append(lab);
        }
        fs.addEventListener("change", (e) => {
          if (e.target.name === row.key) send({ [row.key]: e.target.value });
        });
        fs.append(textCell("legend", row), chips);
        body.append(fs);
      }
    }
    d.addEventListener("toggle", () => {
      if (d.open) openLooks.add(g.view);
      else openLooks.delete(g.view);
      try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openLooks])); } catch { /* storage unavailable */ }
    });
    d.append(sum, body);
    box.append(d);
  }
}
buildViewGroups();

function renderViewGroups(eff, live) {
  const mons = server.monitors ? server.monitors.monitors : [];
  for (const g of VIEW_GROUPS) {
    const d = document.querySelector(`details.view[data-view="${g.view}"]`);
    d.querySelector(".view-sum").textContent = groupSummary(g, eff);
    const on = live ? screensShowing(g.view, mons, eff) : [];
    const tag = d.querySelector(".on-screens");
    tag.textContent = onScreensLabel(on);
    tag.hidden = !on.length;
    for (const row of g.rows) {
      if (row.type === "switch") {
        // a dependent switch is greyed out while the switch it needs is off
        const parentOff = row.needs ? (eff[row.needs] == null ? DEFAULTS[row.needs] !== true : eff[row.needs] !== true) : false;
        setChecked($(row.key), eff[row.key] == null ? DEFAULTS[row.key] === true : eff[row.key] === true, !live || parentOff);
        $(row.key).closest(".setting").classList.toggle("disabled", parentOff);
      }
      else {
        for (const r of document.querySelectorAll(`input[name="${row.key}"]`)) {
          r.checked = r.value === eff[row.key];
          r.disabled = !live;
        }
      }
    }
  }
}

// -- side menu: one page at a time (the last one shown is remembered) ----------------
const PAGE_KEY = "afterglow.settings.page";
function showPage(name) {
  const pages = [...document.querySelectorAll("section.page")];
  if (!pages.some((p) => p.dataset.page === name)) name = pages[0].dataset.page;
  for (const p of pages) p.hidden = p.dataset.page !== name;
  for (const b of document.querySelectorAll(".sidenav button")) {
    if (b.dataset.page === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.querySelector("main").scrollTop = 0;
  try { localStorage.setItem(PAGE_KEY, name); } catch { /* storage unavailable */ }
  render(); // the monitor picture needs its page visible to measure itself
}
for (const b of document.querySelectorAll(".sidenav button")) b.addEventListener("click", () => showPage(b.dataset.page));
let firstPage = "screens";
try { firstPage = localStorage.getItem(PAGE_KEY) || firstPage; } catch { /* storage unavailable */ }
if (firstPage === "lyrics" || firstPage === "look") firstPage = "customize"; // the pages before Customize
showPage(firstPage);
bridge.ready();
