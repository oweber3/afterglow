// Tray flyout page. The same messages as the home page (see home/renderer/home.mjs),
// through window.afterglowFlyout; buttons go back as actions. Logic is shared with the
// home page (home/renderer/model.mjs, previews.mjs).

import {
  connectionView, trackLine, artUrl, viewLabel, primaryLabel, uiAccent, livePosition, HOME_LOOKS, screenTitle,
  hasMoreBelow,
} from "../../home/renderer/model.mjs";
import { sortMonitors } from "../../settings/renderer/model.mjs";
import { previewEl } from "../../home/renderer/previews.mjs";
import { bindLookKeys } from "../../home/renderer/picker.mjs";

const bridge = window.afterglowFlyout;
// Home's gallery of looks, in its order, then Off; each with its light (home/renderer/model.mjs).
const LOOKS = new Map(HOME_LOOKS.map((l) => [l.view, l]));
const CHOICES = [...HOME_LOOKS.map((l) => ({ value: l.view, label: l.name, colour: l.colour })), { value: "off", label: "Off", colour: null }];
const lookColour = (view) => (LOOKS.get(view) || {}).colour || null;
const $ = (id) => document.getElementById(id);

const state = { app: {}, status: null, track: null, playback: null, connected: false };
let open = null; // the screen number whose looks are showing

bridge.onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "snapshot":
      state.app = { ...(msg.app || {}) };
      state.status = msg.status || null;
      state.track = msg.track || null;
      state.playback = msg.playback || null;
      state.connected = Boolean(msg.connected);
      break;
    case "app": {
      const { type, ...rest } = msg;
      state.app = { ...state.app, ...rest };
      break;
    }
    case "status": state.status = msg; break;
    case "track": state.track = msg.track || null; break;
    case "playback": state.playback = msg; renderBar(); return;
    case "connection":
      state.connected = Boolean(msg.connected);
      if (!state.connected) {
        state.status = null;
        state.track = null;
        state.playback = null;
      }
      break;
    default: return;
  }
  render();
});

const view = () => connectionView({ backend: state.app.backend || "starting", connected: state.connected, status: state.status, platform: state.app.platform });

// The real logo (lib/logo.js), drawn by the main process, in every img[data-logo].
function showLogo(url) {
  if (typeof url !== "string" || !url.startsWith("data:image/png")) return;
  document.querySelectorAll("img[data-logo]").forEach((i) => { if (i.getAttribute("src") !== url) i.src = url; });
}

function render() {
  const { app, status, track } = state;
  showLogo(app.logo);
  const v = view();
  const { title, artist } = trackLine(status, track);
  const showTrack = Boolean(v.showTrack && title);
  const art = showTrack ? artUrl(track, app.httpOrigin) : null;

  const { accent, onAccent } = uiAccent(showTrack ? track : null);
  document.documentElement.style.setProperty("--ag-home-accent", accent);
  document.documentElement.style.setProperty("--on-accent", onAccent);
  // The room's light: the song's colour while one plays, as on Home.
  document.body.classList.toggle("has-track", showTrack);

  $("title").textContent = showTrack ? title : v.title;
  $("sub").textContent = showTrack ? artist : v.detail;
  $("title").title = $("title").textContent;
  $("sub").title = $("sub").textContent;
  $("state").textContent = showTrack ? v.title : "";
  $("dot").className = `dot ${v.tone}`;
  $("dot").hidden = !showTrack;
  const img = $("art-img");
  if (art) {
    if (img.getAttribute("src") !== art) img.src = art;
    img.hidden = false;
  } else {
    img.hidden = true;
    img.removeAttribute("src");
  }
  renderBar();

  // the big button
  const screens = app.screens || [];
  const active = screens.filter((s) => s.active).length;
  const full = Boolean(app.fullScreen);
  $("go").disabled = !full && !active;
  $("go").classList.toggle("stop", full);
  $("go-title").textContent = primaryLabel(full, screens);
  // The shortcut goes in the hint line, so the button's label keeps the whole width.
  const key = (app.hotkeys || []).find((r) => /full screen/i.test(r.label || ""));
  const shortcut = key && key.ok ? key.keys : "";
  $("go-sub").textContent = full
    ? `${shortcut ? `${shortcut} or ` : ""}Esc on any lyric screen stops it too`
    : !active ? (screens.length ? "Every screen is off. Pick a look below." : "")
    : shortcut ? `Shortcut: ${shortcut}` : "";

  renderRows(screens, art);
  const fl = app.floating;
  $("floating").hidden = !fl;
  if (fl) {
    $("floating").setAttribute("aria-pressed", String(Boolean(fl.open)));
    $("floating").title = fl.open ? "Close floating lyrics" : "Floating lyrics: a small lyrics window on top of your work";
  }
  sendSize();
}

function renderBar() {
  if (document.hidden) return;
  const { track, playback } = state;
  const dur = track && Number.isFinite(track.duration_ms) && track.duration_ms > 0 ? track.duration_ms : null;
  const pos = view().showTrack && dur ? livePosition(playback, track) : null;
  $("bar").hidden = pos === null;
  if (pos !== null) $("bar-fill").style.width = `${Math.min(100, (pos / dur) * 100).toFixed(2)}%`;
}
let progressTimer = null;
function syncVisibility() {
  clearInterval(progressTimer);
  if (document.hidden) return;
  renderBar();
  progressTimer = setInterval(() => { if (state.playback?.playing) renderBar(); }, 1000);
}
document.addEventListener("visibilitychange", syncVisibility);
syncVisibility();

const CHEVRON = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';

let rowsSig = "";
function renderRows(screens, art) {
  const sorted = sortMonitors(screens);
  const sig = JSON.stringify([sorted.map((s) => [s.id, s.number, s.name, s.displayName, s.view, s.active]), art, open]);
  if (sig === rowsSig) return;
  rowsSig = sig;
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  const box = $("rows");
  box.replaceChildren();
  if (!sorted.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "Looks will appear when Afterglow detects a screen.";
    box.append(p);
    syncScrollCue();
    return;
  }
  for (const s of sorted) {
    const current = s.active ? s.view : "off";
    const title = screenTitle({ displayName: s.displayName || s.name, number: s.number });
    const colour = lookColour(s.view);
    // One screen per group: a row, and the looks it opens, so the rows can be split by
    // hairlines and either part can change without touching the other.
    const screen = document.createElement("div");
    screen.className = "screen";
    const row = document.createElement("button");
    row.type = "button";
    row.className = `row${s.active ? "" : " off"}`;
    row.dataset.key = `row-${s.number}`;
    row.setAttribute("aria-expanded", String(open === s.number));
    if (colour) screen.style.setProperty("--look-colour", colour);
    row.setAttribute("aria-label", `${title}: ${s.active ? viewLabel(s.view) : "off"}. Change look`);
    const chip = document.createElement("span");
    chip.className = "chip";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = title;
    name.title = title;
    const look = document.createElement("span");
    look.className = "look";
    look.textContent = s.active ? viewLabel(s.view) : colour ? `${viewLabel(s.view)}, off` : "Off";
    const text = document.createElement("span");
    text.className = "text";
    text.append(name, look);
    row.append(chip, text);
    row.insertAdjacentHTML("beforeend", CHEVRON);
    row.addEventListener("click", () => {
      open = open === s.number ? null : s.number;
      render();
    });
    screen.append(row);
    if (open === s.number) {
      const looks = document.createElement("div");
      looks.className = "looks";
      looks.setAttribute("role", "radiogroup");
      looks.setAttribute("aria-label", `Look for ${title}`);
      bindLookKeys(looks);
      const tabStop = CHOICES.find((choice) => choice.value === current) ?? CHOICES[0];
      for (const o of CHOICES) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.key = `look-${s.number}-${o.value}`;
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(o.value === current));
        b.tabIndex = o === tabStop ? 0 : -1;
        if (o.value === "off") {
          b.dataset.explicitActivation = "true";
          b.setAttribute("aria-description", "Press Enter or Space to turn off lyrics on this screen.");
        }
        if (o.colour) b.style.setProperty("--look-colour", o.colour);
        const mini = document.createElement("span");
        mini.className = "mini";
        mini.append(previewEl(o.value, { art: o.value === "album_art" ? art : null }));
        const label = document.createElement("span");
        label.className = "caption";
        label.textContent = o.label;
        b.append(mini, label);
        b.addEventListener("click", () => {
          if (b.getAttribute("aria-checked") === "true") return;
          // Keep focus, tab order and selection in step even before the app replies.
          for (const choice of looks.children) {
            choice.tabIndex = choice === b ? 0 : -1;
            choice.setAttribute("aria-checked", String(choice === b));
          }
          rowsSig = "";
          bridge.action("setView", { number: s.number, view: o.value });
        });
        looks.append(b);
      }
      screen.append(looks);
    }
    box.append(screen);
  }
  if (focused) {
    const again = box.querySelector(`[data-key="${focused}"]`);
    if (again) again.focus();
  }
  syncScrollCue();
}

// The screens list, which scrolls when the window is short.
const scroller = $("screens");

// More below (a look row cut in half at the bottom): the list fades its bottom edge until
// the last row is in view (flyout.css .has-more), so half a row reads as "there is more".
function syncScrollCue() {
  scroller.classList.toggle("has-more", hasMoreBelow(scroller));
}
scroller.addEventListener("scroll", syncScrollCue, { passive: true });

// The window fits the panel: its full height, even while a short window makes the
// screens list scroll (so the window can grow again when there is room).
let lastHeight = 0;
function sendSize() {
  const panel = $("panel"), screens = panel.querySelector(".screens");
  const h = Math.ceil(panel.getBoundingClientRect().height - screens.clientHeight + screens.scrollHeight);
  if (h && h !== lastHeight) {
    lastHeight = h;
    bridge.size(h);
  }
  syncScrollCue();
}
const sizes = new ResizeObserver(sendSize);
sizes.observe($("panel"));
sizes.observe($("rows"));

$("go").addEventListener("click", () => bridge.action("toggleFullScreen"));
$("open-home").addEventListener("click", () => bridge.action("openHome"));
$("open-settings").addEventListener("click", () => bridge.action("openSettings"));
$("floating").addEventListener("click", () => bridge.action("toggleFloating"));
$("quit").addEventListener("click", () => bridge.action("quit"));
addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") bridge.action("close");
});

render();
bridge.ready();
