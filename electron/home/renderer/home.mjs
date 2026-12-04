// Home page. Messages arrive from the main process through the preload
// bridge (window.afterglowHome); the buttons go back as actions. Pure logic
// is in model.mjs; the view drawings in previews.mjs; the view picker in picker.mjs.

import {
  connectionView, screensHint, primaryLabel, closeNote, trackLine, artUrl, viewLabel, howHints, trayPlace,
  uiAccent, livePosition, formatTime, tileSize,
  visibleControls, playPauseMeta, seekMsFromFraction, progressFraction, barPositionMs, shouldClearPendingSeek,
  isKeyboardSeekKey, stepKeyboardSeek, finishKeyboardSeek,
  setupSteps, setupStep, setupBar, setupMusicCopy, setupScreensLead, setupViewOptions, setupPrefRows, setupTips,
} from "./model.mjs";
import { sortMonitors } from "../../settings/renderer/model.mjs";
import { previewEl } from "./previews.mjs";
import { openPicker, closePicker } from "./picker.mjs";
import { renderWhatsNew, whatsNewLead } from "./whatsnew.mjs";

const bridge = window.afterglowHome;
const $ = (id) => document.getElementById(id);

const state = { app: {}, status: null, track: null, playback: null, settings: null, connected: false };
let step = 1; // first-time setup: the step showing (1-based)
let stepName = "welcome"; // ... and its name, so it stays put if the list of steps changes
let setupShown = false;
let introApplied = false;
let trackId = null;
let lastPlaying = null;
const drag = { active: false, pointerId: -1, frac: 0, trackId: null };
let pendingSeek = null;
let keyHold = null;

function syncTrackChange() {
  const nextId = state.track ? state.track.id : null;
  if (nextId !== trackId) {
    trackId = nextId;
    cancelDrag();
    keyHold = null;
    pendingSeek = null;
  }
}

bridge.onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "snapshot":
      state.app = { ...(msg.app || {}) };
      state.status = msg.status || null;
      state.track = msg.track || null;
      state.playback = msg.playback || null;
      state.settings = msg.settings || null;
      state.connected = Boolean(msg.connected);
      syncTrackChange();
      break;
    case "app": {
      const { type, ...rest } = msg;
      state.app = { ...state.app, ...rest };
      break;
    }
    case "status": state.status = msg; break;
    case "settings":
      state.settings = msg;
      renderControls();
      return;
    case "track":
      state.track = msg.track || null;
      syncTrackChange();
      break;
    case "playback":
      state.playback = msg;
      if (msg && msg.reason === "seek" && !(pendingSeek && pendingSeek.held)) pendingSeek = null;
      renderControls();
      renderProgress();
      return;
    case "connection":
      state.connected = Boolean(msg.connected);
      if (!state.connected) {
        state.status = null;
        state.playback = null;
        state.settings = null;
        cancelDrag();
        keyHold = null;
        pendingSeek = null;
      }
      break;
    default: return;
  }
  render();
});

// The real logo (lib/logo.js), drawn by the main process, in every img[data-logo].
function showLogo(url) {
  if (typeof url !== "string" || !url.startsWith("data:image/png")) return;
  document.querySelectorAll("img[data-logo]").forEach((i) => { if (i.getAttribute("src") !== url) i.src = url; });
}

function render() {
  const { app, status, track, connected } = state;
  showLogo(app.logo);
  document.body.classList.toggle("mac", app.platform === "darwin");
  const v = connectionView({ backend: app.backend || "starting", connected, status, platform: app.platform });
  const { title, artist } = trackLine(status, track);
  const showTrack = Boolean(v.showTrack && title);
  const art = v.showTrack ? artUrl(track, app.httpOrigin) : null;

  // the album's colour (Afterglow's amber with no song)
  const { accent, onAccent } = uiAccent(showTrack ? track : null);
  document.documentElement.style.setProperty("--ag-home-accent", accent);
  document.documentElement.style.setProperty("--on-accent", onAccent);

  // now playing: the song big; with no song, the state big
  const heroTitle = $("hero-title");
  heroTitle.textContent = showTrack ? title : v.title;
  heroTitle.classList.toggle("quiet", !showTrack);
  renderByline(showTrack ? artist : "", showTrack && track && track.album && title === track.title ? track.album : "");
  $("state-detail").textContent = v.detail;
  showArt($("art-img"), art);
  renderControls();
  renderProgress();
  const dev = app.channel === "dev";
  $("mock-note").hidden = !(app.mock || dev);
  $("mock-note").textContent = app.mock ? `Mock feed :${app.port}` : dev ? "Dev build" : "";
  $("app-name").textContent = dev ? "Afterglow Dev" : "Afterglow";

  renderSetup(art);

  // screens and the big button
  const screens = app.screens || [];
  renderTiles($("tiles"), screens, art);
  const active = screens.filter((s) => s.active).length;
  $("primary-label").textContent = primaryLabel(Boolean(app.fullScreen), active);
  $("primary").classList.toggle("stop", Boolean(app.fullScreen));
  const hint = screensHint({ fullScreen: Boolean(app.fullScreen), screens, notice: app.notice || null });
  $("screens-hint").textContent = hint;
  $("esc-tip").hidden = Boolean(hint);
  // floating lyrics: open or close it (also Ctrl+Alt+L and the tray)
  const fl = app.floating;
  $("floating-btn").hidden = !fl || app.setup === true;
  if (fl) {
    $("floating-btn").textContent = fl.open ? "Close floating lyrics" : "Floating lyrics";
    $("floating-btn").setAttribute("aria-pressed", String(Boolean(fl.open)));
  }

  // how it works: open by itself on the first run without the setup (the main process says when)
  if (!introApplied && typeof app.introOpen === "boolean" && app.setup !== true) {
    introApplied = true;
    if (app.introOpen && !$("help").open) $("help").showModal();
  }
  renderKeys(app.hotkeys || [], app.platform);
  const hints = howHints(app.platform);
  $("keys-hint").textContent = hints.keys;
  $("tray-hint").textContent = hints.tray;
  $("close-note").textContent = closeNote({ closeQuits: Boolean(app.closeQuits), platform: app.platform });

  // a new version: Restart now (Windows) or Open download page (Mac)
  const up = app.update && typeof app.update === "object" ? app.update : null;
  $("update-note").hidden = !up;
  $("update-text").textContent = up ? up.text : "";
  $("update-button").textContent = up && up.button ? up.button : "";
  $("update-button").hidden = !(up && up.button);

  $("app-version").textContent = typeof app.version === "string" ? app.version : "";
  renderWhatsNewDialog(app);
}

// What's new: after an update (once), or asked for from "How it works" or the tray.
// The main process sends { id, mode, versions } in the app state until it's closed.
let whatsNewShownId = null;
function renderWhatsNewDialog(app) {
  const wn = app.whatsNew && typeof app.whatsNew === "object" ? app.whatsNew : null;
  if (!wn || wn.id === whatsNewShownId || app.setup === true || $("help").open) return;
  whatsNewShownId = wn.id;
  $("whatsnew-lead").textContent = whatsNewLead(wn);
  renderWhatsNew($("whatsnew-body"), wn.versions);
  const d = $("whatsnew");
  if (!d.open) d.showModal();
  $("whatsnew-done").focus({ preventScroll: true });
  d.scrollTop = 0; // the newest version first
}

function renderByline(artist, album) {
  const el = $("hero-byline");
  el.replaceChildren();
  if (artist) el.append(artist);
  if (album) {
    const a = document.createElement("span");
    a.className = "album";
    a.textContent = `${artist ? " · " : ""}${album}`;
    el.append(a);
  }
}

const CTRL_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.4C8.9 4.3 8 4.8 8 5.6Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/></svg>',
};

function currentConnectionView() {
  return connectionView({
    backend: state.app.backend || "starting",
    connected: state.connected,
    status: state.status,
    platform: state.app.platform,
  });
}

function controlsFlagsNow() {
  const v = currentConnectionView();
  return visibleControls(state.playback && state.playback.controls, Boolean(v.showTrack && state.track));
}

function canSeekNow() {
  const f = controlsFlagsNow();
  const t = state.track;
  return f.seek && Boolean(t && Number.isFinite(t.duration_ms) && t.duration_ms > 0);
}

function cancelDrag() {
  if (!drag.active) return;
  drag.active = false;
  drag.pointerId = -1;
  drag.trackId = null;
  $("progress").classList.remove("dragging");
}

function sendControl(command, ms) {
  if (command === "seek") bridge.action("control", { command: "seek", ms });
  else bridge.action("control", { command });
}

function renderControls() {
  const f = controlsFlagsNow();
  const key = state.track?.song_key;
  const showTiming = Boolean(currentConnectionView().showTrack && key && state.settings);
  const ms = state.settings?.song_offsets_ms?.[key] || 0;
  $("song-timing").hidden = !showTiming;
  $("timing-value").textContent = `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} s`;
  $("timing-earlier").disabled = ms >= 5000;
  $("timing-later").disabled = ms <= -5000;
  $("timing-reset").hidden = !ms;
  $("ctrl-prev").hidden = !f.previous;
  $("ctrl-play").hidden = !f.play_pause;
  $("ctrl-next").hidden = !f.next;
  $("controls").hidden = !showTiming && !f.previous && !f.play_pause && !f.next;

  const playing = Boolean(state.playback && state.playback.playing);
  if (playing !== lastPlaying) {
    lastPlaying = playing;
    const meta = playPauseMeta(playing);
    const playBtn = $("ctrl-play");
    playBtn.innerHTML = CTRL_ICONS[meta.icon];
    playBtn.title = meta.label;
    playBtn.setAttribute("aria-label", meta.label);
  }

  const seekable = canSeekNow();
  $("progress").classList.toggle("seekable", seekable);
  const hitEl = $("progress-hit");
  hitEl.setAttribute("role", seekable ? "slider" : "progressbar");
  if (seekable) hitEl.setAttribute("tabindex", "0");
  else {
    hitEl.removeAttribute("tabindex");
    if (document.activeElement === hitEl) hitEl.blur();
  }
  if (!seekable) {
    if (drag.active) cancelDrag();
    keyHold = null;
    if (pendingSeek && pendingSeek.held) pendingSeek = null;
  }
}

// The progress bar: the live position (README "Live position"), ticking while playing,
// with drag and pending-seek support when `controls.seek` is true.
let ticker = null;
function renderProgress(now = Date.now()) {
  const { track, playback } = state;
  const v = currentConnectionView();
  const dur = track && Number.isFinite(track.duration_ms) && track.duration_ms > 0 ? track.duration_ms : null;
  const liveMs = v.showTrack && dur ? livePosition(playback, track, now) : null;
  const show = liveMs !== null;
  $("progress").hidden = !show;
  if (show) {
    if (pendingSeek && !drag.active && shouldClearPendingSeek(pendingSeek, liveMs, now)) {
      pendingSeek = null;
    }
    const pos = barPositionMs(liveMs, dur, drag.active ? drag.frac : null, pendingSeek, now);
    const f = drag.active ? Math.max(0, Math.min(1, drag.frac)) : progressFraction(pos, dur);
    $("pos").textContent = formatTime(pos);
    $("dur").textContent = formatTime(dur);
    $("bar-fill").style.transform = `scaleX(${f.toFixed(4)})`;
    $("progress-thumb").style.left = `${(f * 100).toFixed(3)}%`;
    const hitEl = $("progress-hit");
    hitEl.setAttribute("aria-valuemax", String(Math.round(dur / 1000)));
    hitEl.setAttribute("aria-valuenow", String(Math.round(pos / 1000)));
    hitEl.setAttribute("aria-valuetext", `${formatTime(pos)} of ${formatTime(dur)}`);
  }
  const tick = show && ((playback && playback.playing) || Boolean(pendingSeek));
  if (tick && !ticker) ticker = setInterval(renderProgress, 500);
  else if (!tick && ticker) { clearInterval(ticker); ticker = null; }
}

function showArt(img, art) {
  if (art) {
    if (img.getAttribute("src") !== art) img.src = art;
    img.hidden = false;
  } else {
    img.hidden = true;
    img.removeAttribute("src");
  }
}

// -- the screens: a drawing of each one's look, and a button to change it -----------------

const CHEVRON = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';

const tilesSig = new WeakMap();
function renderTiles(box, screens, art) {
  const sorted = sortMonitors(screens);
  const sig = JSON.stringify([sorted.map((s) => [s.id, s.number, s.name, s.view, s.active, s.width, s.height]), art]);
  if (tilesSig.get(box) === sig) return;
  tilesSig.set(box, sig);
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.number : null;
  box.replaceChildren();
  if (!sorted.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "Looking for your monitors…";
    box.append(p);
    return;
  }
  for (const s of sorted) {
    const view = s.active ? s.view : "off";
    const tile = document.createElement("div");
    tile.className = "tile";
    const pv = previewEl(view, { art });
    const size = tileSize(s, 96);
    pv.style.width = `${size.width}px`;
    pv.style.height = `${size.height}px`;
    const b = document.createElement("button");
    b.type = "button";
    b.className = `screen-btn${s.active ? "" : " off"}`;
    b.dataset.number = String(s.number);
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-expanded", "false");
    b.setAttribute("aria-label", `Screen ${s.number}, ${s.name || "monitor"}: ${s.active ? viewLabel(s.view) : "off"}. Change look`);
    b.title = s.name || `Monitor ${s.number}`;
    const label = document.createElement("span");
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = String(s.number);
    label.append(num, s.active ? viewLabel(s.view) : "Off");
    b.append(label);
    b.insertAdjacentHTML("beforeend", CHEVRON);
    b.addEventListener("click", () => openPicker(b, {
      current: s.active ? s.view : "off",
      art,
      label: `screen ${s.number}`,
      onPick: (v) => bridge.action("setView", { number: s.number, view: v }),
    }));
    tile.append(pv, b);
    box.append(tile);
  }
  if (focused) {
    const again = box.querySelector(`[data-number="${focused}"]`);
    if (again) again.focus();
  }
}

// -- first-time setup ---------------------------------------------------------------

function renderSetup(art) {
  const { app } = state;
  const on = app.setup === true;
  if (on && !setupShown) {
    // (again) from the start; the opening animation plays once each time the setup opens
    step = 1;
    stepName = "welcome";
    const box = $("setup");
    box.classList.remove("intro");
    void box.offsetWidth; // restart the animations
    box.classList.add("intro");
    clearTimeout(introTimer);
    introTimer = setTimeout(() => {
      box.classList.remove("intro");
      focusSetupMain();
    }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 3700);
  }
  setupShown = on;
  document.body.classList.toggle("in-setup", on);
  $("setup").hidden = !on;
  if (!on) return;

  const steps = setupSteps(app.setupPrefs);
  const at = steps.indexOf(stepName);
  step = at >= 0 ? at + 1 : setupStep(step, 0, steps.length);
  const current = steps[step - 1];
  stepName = current;
  document.querySelectorAll("#setup .step").forEach((el) => { el.hidden = el.dataset.step !== current; });
  renderSetupBar(steps.length);

  renderMusicStep(app.platform);
  const screens = app.screens || [];
  $("setup-screens-lead").textContent = setupScreensLead(screens);
  renderDesk(screens, art);
  renderPrefs(app.setupPrefs, app.platform);
  renderTips(app.platform);
}
let introTimer = null;

let barSig = "";
function renderSetupBar(count) {
  const bar = setupBar(step, count);
  const sig = JSON.stringify([step, count]);
  if (sig === barSig) return;
  barSig = sig;
  const left = $("setup-left");
  left.textContent = bar.left.label;
  left.dataset.setup = bar.left.action;
  const right = $("setup-right");
  right.replaceChildren();
  for (const r of bar.right) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = r.main ? "btn main" : "btn";
    b.dataset.setup = r.action;
    b.textContent = r.label;
    right.append(b);
  }
  const segs = $("setup-segs");
  segs.replaceChildren();
  for (let i = 1; i <= count; i++) {
    const s = document.createElement("i");
    if (i === step) s.className = "on";
    else if (i < step) s.className = "done";
    segs.append(s);
  }
  $("setup-left").closest("nav").setAttribute("aria-label", `Setup, step ${step} of ${count}`);
}

const ICONS = {
  play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z"/>',
  follow: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/>',
  lyrics: '<path d="M5 7h14M5 12h10M5 17h7"/>',
};

let musicSig = "";
function renderMusicStep(platform) {
  if (musicSig === String(platform)) return;
  musicSig = String(platform);
  const copy = setupMusicCopy(platform);
  $("setup-music-lead").textContent = copy.lead;
  const box = $("setup-music-rows");
  box.replaceChildren();
  for (const r of copy.rows) {
    const row = document.createElement("div");
    row.className = "row";
    row.insertAdjacentHTML("beforeend", `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[r.icon] || ""}</svg>`);
    const text = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = r.title;
    const span = document.createElement("span");
    span.textContent = r.text;
    text.append(b, span);
    row.append(text);
    box.append(row);
  }
  const note = $("setup-music-note");
  note.textContent = copy.note;
  note.hidden = !copy.note;
}

// The screens step: each monitor drawn to scale with its look; click one, then pick its look.
let deskPick = null; // the monitor number being changed
let deskSig = "";
function renderDesk(screens, art) {
  const sorted = sortMonitors(screens);
  if (!sorted.some((s) => s.number === deskPick)) deskPick = sorted.length ? sorted[0].number : null;
  const sig = JSON.stringify([sorted.map((s) => [s.number, s.name, s.view, s.active, s.width, s.height]), art, deskPick]);
  if (sig === deskSig) return;
  deskSig = sig;
  const desk = $("setup-desk");
  const focused = desk.contains(document.activeElement) ? document.activeElement.dataset.number
    : $("setup-looks").contains(document.activeElement) ? document.activeElement.dataset.view : null;
  desk.replaceChildren();
  const looks = $("setup-looks");
  looks.replaceChildren();
  if (!sorted.length) return;
  const height = sorted.length > 2 ? 96 : 140;
  for (const s of sorted) {
    const view = s.active ? s.view : "off";
    const b = document.createElement("button");
    b.type = "button";
    b.className = `mon${s.number === deskPick ? " on" : ""}`;
    b.dataset.number = String(s.number);
    b.setAttribute("aria-pressed", String(s.number === deskPick));
    b.setAttribute("aria-label", `Screen ${s.number}${s.name ? `, ${s.name}` : ""}: ${s.active ? viewLabel(s.view) : "off"}`);
    const pv = previewEl(view, { art });
    const size = tileSize(s, height);
    pv.style.width = `${size.width}px`;
    pv.style.height = `${size.height}px`;
    const label = document.createElement("span");
    label.className = "lbl";
    label.textContent = sorted.length > 1 ? `${s.number} · ${s.active ? viewLabel(s.view) : "Off"}` : (s.active ? viewLabel(s.view) : "Off");
    b.append(pv, label);
    b.addEventListener("click", () => { deskPick = s.number; deskSig = ""; render(); });
    desk.append(b);
  }
  const picked = sorted.find((s) => s.number === deskPick);
  const current = picked && picked.active ? picked.view : "off";
  looks.setAttribute("aria-label", `Look for screen ${deskPick}`);
  for (const o of setupViewOptions()) {
    const c = document.createElement("button");
    c.type = "button";
    c.className = "chip";
    c.dataset.view = o.value;
    c.setAttribute("aria-pressed", String(o.value === current));
    c.textContent = o.label;
    c.addEventListener("click", () => bridge.action("setView", { number: deskPick, view: o.value }));
    looks.append(c);
  }
  if (focused) {
    const again = desk.querySelector(`[data-number="${focused}"]`) || looks.querySelector(`[data-view="${focused}"]`);
    if (again) again.focus();
  }
}

let prefsSig = "";
function renderPrefs(setupPrefs, platform) {
  const rows = setupPrefRows(setupPrefs, platform);
  const sig = JSON.stringify([rows, platform]);
  if (sig === prefsSig) return;
  prefsSig = sig;
  const box = $("setup-prefs");
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  box.replaceChildren();
  for (const r of rows) {
    const row = document.createElement("label");
    row.className = "row";
    const text = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = r.title;
    const span = document.createElement("span");
    span.textContent = r.text;
    text.append(b, span);
    const sw = document.createElement("input");
    sw.type = "checkbox";
    sw.className = "switch";
    sw.setAttribute("role", "switch");
    sw.dataset.key = r.key;
    sw.checked = r.on;
    sw.addEventListener("change", () => bridge.action("setupPref", { key: r.key, on: sw.checked }));
    row.append(text, sw);
    box.append(row);
  }
  if (focused) {
    const again = box.querySelector(`[data-key="${focused}"]`);
    if (again) again.focus();
  }
}

let tipsSig = "";
function renderTips(platform) {
  if (tipsSig === String(platform)) return;
  tipsSig = String(platform);
  const list = $("setup-tips");
  list.replaceChildren();
  for (const t of setupTips(platform)) {
    const li = document.createElement("li");
    const keys = document.createElement("span");
    keys.className = "keys";
    t.keys.split(" / ").forEach((k, i) => {
      if (i) keys.append(" ");
      const kbd = document.createElement(t.key === false ? "b" : "kbd");
      kbd.textContent = k;
      keys.append(kbd);
    });
    const d = document.createElement("span");
    d.textContent = t.text;
    li.append(keys, d);
    list.append(li);
  }
}

function go(delta) {
  closePicker();
  const steps = setupSteps(state.app.setupPrefs);
  step = setupStep(step, delta, steps.length);
  stepName = steps[step - 1];
  render();
  focusSetupMain();
}

function focusSetupMain() {
  const main = document.querySelector("#setup-right .btn.main");
  if (main && !$("setup").hidden) main.focus();
}

$("setup").addEventListener("click", (e) => {
  const b = e.target.closest("[data-setup]");
  if (!b) return;
  const what = b.dataset.setup;
  if (what === "next") go(1);
  else if (what === "back") go(-1);
  else if (what === "skip" || what === "done") bridge.action("finishSetup", { fullScreen: false });
  else if (what === "start") bridge.action("finishSetup", { fullScreen: true });
});

let keysSig = "";
function renderKeys(rows, platform) {
  const sig = JSON.stringify([rows, platform]);
  if (sig === keysSig) return;
  keysSig = sig;
  const table = $("keys");
  table.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement("tr");
    const k = document.createElement("td");
    const kbd = document.createElement("kbd");
    kbd.textContent = r.keys;
    k.append(kbd);
    const d = document.createElement("td");
    d.textContent = r.label;
    if (!r.ok) {
      const busy = document.createElement("span");
      busy.className = "busy";
      busy.textContent = ` (another app uses this key; use the ${trayPlace(platform).short} instead)`;
      d.append(busy);
    }
    tr.append(k, d);
    table.append(tr);
  }
}

function fracFromEvent(e) {
  const r = $("progress-bar").getBoundingClientRect();
  if (!r.width) return 0;
  const x = (e.clientX - r.left) / r.width;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function startPendingSeek(ms, now = Date.now(), held = false) {
  pendingSeek = { ms, at: now, playing: Boolean(state.playback && state.playback.playing), held };
}

$("controls").addEventListener("click", (e) => {
  const btn = e.target?.closest?.("button[data-control]");
  if (!btn || btn.hidden) return;
  const cmd = btn.dataset.control;
  if (controlsFlagsNow()[cmd]) sendControl(cmd);
  if (e.detail > 0) btn.blur();
});

const hitEl = $("progress-hit");
hitEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !canSeekNow()) return;
  keyHold = null;
  if (pendingSeek && pendingSeek.held) pendingSeek = null;
  drag.active = true;
  drag.pointerId = e.pointerId;
  drag.trackId = state.track ? state.track.id : null;
  drag.frac = fracFromEvent(e);
  $("progress").classList.add("dragging");
  try { hitEl.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
  e.preventDefault();
  renderProgress(Date.now());
});
hitEl.addEventListener("pointermove", (e) => {
  if (!drag.active || e.pointerId !== drag.pointerId) return;
  drag.frac = fracFromEvent(e);
  renderProgress(Date.now());
});
function finishDrag(e, commit) {
  if (!drag.active) return;
  if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
  if (commit && e) drag.frac = fracFromEvent(e);
  const startTrackId = drag.trackId;
  const frac = drag.frac;
  cancelDrag();
  const t = state.track;
  if (commit && t && t.id === startTrackId && canSeekNow()) {
    const ms = seekMsFromFraction(frac, t.duration_ms);
    if (ms !== null) {
      sendControl("seek", ms);
      startPendingSeek(ms, Date.now());
    }
  }
  renderProgress(Date.now());
}
hitEl.addEventListener("pointerup", (e) => finishDrag(e, true));
hitEl.addEventListener("pointercancel", (e) => finishDrag(e, false));
hitEl.addEventListener("lostpointercapture", () => { if (drag.active) finishDrag(null, false); });
function commitKeyboardSeek() {
  if (!keyHold) return;
  const t = state.track;
  const ms = canSeekNow() && t ? finishKeyboardSeek(keyHold, t.id) : null;
  keyHold = null;
  if (ms === null) {
    if (pendingSeek && pendingSeek.held) pendingSeek = null;
    return;
  }
  const now = Date.now();
  sendControl("seek", ms);
  startPendingSeek(ms, now, false);
  renderProgress(now);
}

hitEl.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (!isKeyboardSeekKey(e.key)) return;
  if (!canSeekNow()) return;
  const t = state.track;
  const now = Date.now();
  const liveMs = livePosition(state.playback, t, now);
  const curMs = barPositionMs(liveMs, t.duration_ms, null, pendingSeek, now);
  const res = stepKeyboardSeek(keyHold, {
    key: e.key,
    repeat: Boolean(e.repeat),
    currentPosMs: curMs,
    durationMs: t.duration_ms,
    trackId: t.id,
  });
  if (!res) return;
  e.preventDefault();
  keyHold = res.hold;
  if (res.send) {
    sendControl("seek", res.ms);
    startPendingSeek(res.ms, now, false);
  } else if (res.hold.dirty) {
    startPendingSeek(res.ms, now, true);
  }
  renderProgress(now);
});
hitEl.addEventListener("keyup", (e) => {
  if (isKeyboardSeekKey(e.key)) commitKeyboardSeek();
});
hitEl.addEventListener("blur", commitKeyboardSeek);

for (const direction of ["earlier", "later", "reset"]) {
  $(`timing-${direction}`).addEventListener("click", () => {
    const key = state.track?.song_key;
    if (key) bridge.action("songTiming", { key, direction });
  });
}

$("primary").addEventListener("click", () => bridge.action("toggleFullScreen"));
$("floating-btn").addEventListener("click", () => bridge.action("toggleFloating"));
$("open-settings").addEventListener("click", () => bridge.action("openSettings"));
$("open-help").addEventListener("click", () => $("help").showModal());
$("close-help").addEventListener("click", () => $("help").close());
$("help").addEventListener("click", (ev) => { // a click on the backdrop closes it
  const r = $("help").getBoundingClientRect();
  const outside = ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  if (ev.target === $("help") && outside) $("help").close();
});
$("help").addEventListener("close", () => render()); // a What's new waiting for it
$("open-whatsnew").addEventListener("click", () => { $("help").close(); bridge.action("whatsNew"); });
$("close-whatsnew").addEventListener("click", () => $("whatsnew").close());
$("whatsnew-done").addEventListener("click", () => $("whatsnew").close());
$("whatsnew").addEventListener("click", (ev) => { // a click on the backdrop closes it
  const r = $("whatsnew").getBoundingClientRect();
  const outside = ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  if (ev.target === $("whatsnew") && outside) $("whatsnew").close();
});
$("whatsnew-body").addEventListener("click", (ev) => { // "See everything that changed"
  const b = ev.target?.closest?.("button[data-release]");
  if (b) bridge.action("openRelease", { version: b.dataset.release });
});
$("whatsnew").addEventListener("close",() => bridge.action("whatsNewSeen", { id: whatsNewShownId }));
$("quit").addEventListener("click", () => bridge.action("quit"));
$("run-setup").addEventListener("click", () => { $("help").close(); bridge.action("runSetup"); });
$("update-button").addEventListener("click", () => bridge.action("update"));
addEventListener("resize", closePicker);

render();
bridge.ready();
