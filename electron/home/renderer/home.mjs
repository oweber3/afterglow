// Home page. Messages arrive from the main process through the preload
// bridge (window.afterglowHome); the buttons go back as actions. Pure logic
// is in model.mjs.

import {
  connectionView, screensHint, primaryLabel, closeNote, trackLine, artUrl, viewLabel, howHints, trayPlace,
} from "./model.mjs";
import { diagramLayout, sortMonitors, accentColor } from "../../settings/renderer/model.mjs";

const bridge = window.afterglowHome;
const $ = (id) => document.getElementById(id);

const state = { app: {}, status: null, track: null, connected: false };
let introApplied = false;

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
  // The accent follows the track while one is shown, like the settings window.
  document.documentElement.style.setProperty("--accent", accentColor(v.showTrack ? track : null));
  $("state-dot").className = `dot ${v.tone === "ok" ? "ok" : v.tone}`;
  $("state-title").textContent = v.title;
  $("state-detail").textContent = v.detail;
  const { title, artist } = trackLine(status, track);
  $("track").hidden = !(v.showTrack && title);
  $("track-title").textContent = title;
  $("track-artist").textContent = artist;
  const art = v.showTrack ? artUrl(track, app.httpOrigin) : null;
  const img = $("art-img");
  if (art) {
    if (img.getAttribute("src") !== art) img.src = art;
    img.hidden = false;
  } else {
    img.hidden = true;
    img.removeAttribute("src");
  }
  $("mock-note").hidden = !app.mock;
  $("mock-note").textContent = app.mock ? `Mock feed, port ${app.port}` : "";

  // screens and the big button
  renderDiagram(app.screens || []);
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
}

function renderDiagram(screens) {
  const box = $("diagram");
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
addEventListener("resize", () => renderDiagram(state.app.screens || []));

render();
bridge.ready();
