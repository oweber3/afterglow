// Home page. Messages arrive from the main process through the preload
// bridge (window.afterglowHome); the buttons go back as actions. Pure logic
// is in model.mjs.

import {
  connectionView, screensHint, primaryLabel, closeNote, trackLine, artUrl, viewLabel, howHints, trayPlace,
  SETUP_STEPS, setupStep, setupMusicCopy, setupScreensLead, setupViewOptions, setupTips,
} from "./model.mjs";
import { diagramLayout, sortMonitors } from "../../settings/renderer/model.mjs";

const bridge = window.afterglowHome;
const $ = (id) => document.getElementById(id);

const state = { app: {}, status: null, track: null, connected: false };
let introApplied = false;
let step = 1; // first-time setup: the step showing
let setupShown = false;

bridge.onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "snapshot":
      state.app = { ...(msg.app || {}) };
      state.status = msg.status || null;
      state.track = msg.track || null;
      state.connected = Boolean(msg.connected);
      break;
    case "app": {
      const { type, ...rest } = msg;
      state.app = { ...state.app, ...rest };
      break;
    }
    case "status": state.status = msg; break;
    case "track": state.track = msg.track || null; break;
    case "connection":
      state.connected = Boolean(msg.connected);
      if (!state.connected) state.status = null;
      break;
    default: return;
  }
  render();
});

function render() {
  const { app, status, track, connected } = state;

  // now playing
  const v = connectionView({ backend: app.backend || "starting", connected, status, platform: app.platform });
  $("state-dot").className = `dot ${v.tone === "ok" ? "ok" : v.tone}`;
  $("state-title").textContent = v.title;
  $("state-detail").textContent = v.detail;
  const { title, artist } = trackLine(status, track);
  $("track").hidden = !(v.showTrack && title);
  $("track-title").textContent = title;
  $("track-artist").textContent = artist;
  const art = v.showTrack ? artUrl(track, app.httpOrigin) : null;
  showArt($("art-img"), art);
  $("mock-note").hidden = !app.mock;
  $("mock-note").textContent = app.mock ? `Mock feed, port ${app.port}` : "";

  renderSetup(v, art);

  // screens and the big button
  renderDiagram($("diagram"), app.screens || []);
  const btn = $("primary");
  btn.textContent = primaryLabel(Boolean(app.fullScreen));
  btn.classList.toggle("stop", Boolean(app.fullScreen));
  $("screens-hint").textContent = screensHint({ fullScreen: Boolean(app.fullScreen), screens: app.screens || [], notice: app.notice || null });

  // how it works: open on the first run only (the main process says which)
  if (!introApplied && typeof app.introOpen === "boolean") {
    introApplied = true;
    $("how").open = app.introOpen;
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

// -- first-time setup ---------------------------------------------------------------

function renderSetup(v, art) {
  const { app, status, track } = state;
  const on = app.setup === true;
  if (on && !setupShown) step = 1; // (again) from the start
  if (!on && setupShown) $("how").open = false; // the setup just covered it
  setupShown = on;
  document.body.classList.toggle("in-setup", on);
  $("setup").hidden = !on;
  if (!on) return;

  document.querySelectorAll("#setup .step").forEach((el) => { el.hidden = Number(el.dataset.step) !== step; });
  document.querySelectorAll(".setup-progress span").forEach((el, i) => el.classList.toggle("done", i < step));
  $("setup-count").textContent = `Step ${step} of ${SETUP_STEPS}`;

  // 2: Apple Music, live
  const music = setupMusicCopy(v.kind);
  $("setup-music-lead").textContent = music.lead;
  $("setup-music-next").textContent = music.next;
  $("setup-dot").className = `dot ${v.tone}`;
  $("setup-state").textContent = v.title;
  $("setup-detail").textContent = v.detail;
  const { title, artist } = trackLine(status, track);
  $("setup-track").hidden = !(v.showTrack && title);
  $("setup-track-title").textContent = title;
  $("setup-track-artist").textContent = artist;
  showArt($("setup-art"), art);

  // 3: a view per screen
  const screens = app.screens || [];
  $("setup-screens-lead").textContent = setupScreensLead(screens);
  if (step === 3) renderDiagram($("setup-diagram"), screens);
  renderSetupScreens(screens);

  // 4: getting around
  renderTips(app.platform);
}

let screensSig = "";
function renderSetupScreens(screens) {
  const sorted = sortMonitors(screens);
  // Rebuilt only when the monitors change, so a select keeps its focus while views change.
  const sig = JSON.stringify(sorted.map((s) => [s.id, s.number, s.name]));
  const box = $("setup-screens");
  if (sig === screensSig) {
    const sels = box.querySelectorAll("select");
    sorted.forEach((s, i) => { if (sels[i] && sels[i].value !== s.view) sels[i].value = s.view; });
    return;
  }
  screensSig = sig;
  box.replaceChildren();
  for (const s of sorted) {
    const row = document.createElement("label");
    row.className = "setup-screen";
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = String(s.number);
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = s.name || `Monitor ${s.number}`;
    const sel = document.createElement("select");
    sel.setAttribute("aria-label", `View on monitor ${s.number}`);
    for (const o of setupViewOptions()) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      sel.append(opt);
    }
    sel.value = s.view;
    sel.addEventListener("change", () => bridge.action("setView", { number: s.number, view: sel.value }));
    row.append(num, name, sel);
    box.append(row);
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
    const k = document.createElement("b");
    k.textContent = t.keys;
    const d = document.createElement("span");
    d.textContent = t.text;
    li.append(k, d);
    list.append(li);
  }
}

function go(delta) {
  step = setupStep(step, delta);
  render();
  const next = document.querySelector(`#setup .step[data-step="${step}"] .next`);
  if (next) next.focus();
}

document.querySelectorAll("#setup [data-setup]").forEach((b) => b.addEventListener("click", () => {
  const what = b.dataset.setup;
  if (what === "next") go(1);
  else if (what === "back") go(-1);
  else if (what === "skip" || what === "done") bridge.action("finishSetup", { fullScreen: false });
  else if (what === "start") bridge.action("finishSetup", { fullScreen: true });
}));

function renderDiagram(box, screens) {
  const sorted = sortMonitors(screens);
  const { rects } = diagramLayout(sorted, box.clientWidth, box.clientHeight, { padding: 10, gap: 4 });
  const byId = new Map(rects.map((r) => [r.id, r]));
  box.replaceChildren();
  for (const s of sorted) {
    const r = byId.get(s.id);
    if (!r) continue;
    const el = document.createElement("div");
    el.className = `mon${s.active ? " active" : " off"}`;
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = String(s.number);
    const name = document.createElement("b");
    name.textContent = s.active ? viewLabel(s.view) : "Off";
    el.append(num, name);
    el.title = `${s.number}: ${s.name} — ${s.active ? viewLabel(s.view) : "off"}`;
    box.append(el);
  }
}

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

$("primary").addEventListener("click", () => bridge.action("toggleFullScreen"));
$("open-settings").addEventListener("click", () => bridge.action("openSettings"));
$("quit").addEventListener("click", () => bridge.action("quit"));
$("run-setup").addEventListener("click", () => bridge.action("runSetup"));
$("update-button").addEventListener("click", () => bridge.action("update"));
addEventListener("resize", () => {
  renderDiagram($("diagram"), state.app.screens || []);
  if (state.app.setup && step === 3) renderDiagram($("setup-diagram"), state.app.screens || []);
});

render();
bridge.ready();
