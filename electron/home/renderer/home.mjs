// Home page. Messages arrive from the main process through the preload
// bridge (window.afterglowHome); the buttons go back as actions.

import {
  connectionView, closeNote, trackLine, artUrl, viewLabel, howHints, trayPlace, audioNotice,
  uiAccent, homeRoomMode, livePosition, formatTime,
  visibleControls, playPauseMeta, seekMsFromFraction, progressFraction, barPositionMs, shouldClearPendingSeek,
  isKeyboardSeekKey, stepKeyboardSeek, finishKeyboardSeek,
  setupSteps, setupStep, setupTracePath, setupBar, setupMusicCopy, setupScreensLead, setupViewOptions, setupPrefRows, setupTips, setupLook, HOME_LOOKS,
  previewNote,
} from "./model.mjs";
import { sortMonitors } from "../../settings/renderer/model.mjs";
import { previewEl } from "./previews.mjs";
import { bindLookKeys, createLookPicker } from "./picker.mjs";
import { createLivePreview } from "./live-preview.mjs";
import { createCustomise } from "./customise.mjs";
import { createHomeMotion } from "./motion.mjs";
import { launchColours, launchMode, playLaunch } from "./launch.mjs";
import { renderWhatsNew, whatsNewLead } from "./whatsnew.mjs";
import { liquidGlass } from "../../../web/shared/liquid-glass.js";
import { qualitySetting, resolveQuality } from "../../../web/shared/quality.js";

const bridge = window.afterglowHome;
const $ = (id) => document.getElementById(id);
const renderLivePreview = createLivePreview($("hero-preview"), () => bridge.ready());
// More options folding open or shut: the glass keeps its height inside the window (liquid-glass.js).
const renderCustomise = createCustomise(bridge, { onResize: () => customiseGlass.refit() });
let selectedLook;
const renderLookPicker = createLookPicker({
  setView: (number, view) => bridge.action("setView", { number, view }),
  setFavourite: (view, on) => bridge.action("setFavourite", { view, on }),
  onLook: (look) => {
    selectedLook = look;
    renderHero();
    syncLockScreenLook();
  },
});
// Lock screen mode shows the main screen's look. While it is on, picking another look there
// sends it (setLockScreenLook), and main restarts lock screen mode with that look; main ignores
// it once lock screen mode is off, so a Stop clicked first always wins.
let lockScreen = null; // app.lockScreenMode on a Mac: { active, busy, error }
let lockScreenLookSent = null;
function syncLockScreenLook() {
  if (!lockScreen?.active || lockScreen.busy) return;
  const view = renderLookPicker.mainScreenLook();
  if (!view || view === lockScreenLookSent) return;
  // A Home window opened while lock screen mode is already on only learns the look here: it
  // sends nothing until a look is picked (it can't tell which look the lock screen shows).
  const first = lockScreenLookSent === null;
  lockScreenLookSent = view;
  if (first) return;
  bridge.action("setLockScreenLook", { view });
}
let introTimer = null;
let launch = null;
const motion = createHomeMotion(matchMedia("(prefers-reduced-motion: reduce)"), (reduced) => {
  document.body.classList.toggle("is-reduced", reduced);
  if (reduced && introTimer !== null) finishSetupIntro();
  if (reduced) launch?.stop();
  if (selectedLook) renderHero(reduced);
});
// The Customise panel opens out of its button as liquid glass; on Balanced quality it is plain frost.
const customiseGlass = liquidGlass($("customise-popover"), $("look-customise"));
function renderGlassQuality(settings) {
  const quality = resolveQuality(qualitySetting(settings), { dpr: devicePixelRatio, platform: navigator.platform });
  customiseGlass.setRefraction(quality === "full");
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) launch?.stop();
  renderHero();
});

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
      motion.setSettings(state.settings || (msg.launchReducedMotion ? { reduced_motion: true } : null));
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
      motion.setSettings(msg);
      renderControls();
      renderHero();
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
      renderRoomMode();
      renderHero();
      updateLaunchColours();
      return;
    case "connection":
      state.connected = Boolean(msg.connected);
      if (!state.connected) {
        state.status = null;
        state.track = null;
        state.playback = null;
        state.settings = null;
        syncTrackChange();
      }
      break;
    default: return;
  }
  const { app } = state;
  const mode = launchMode({
    firstShow: msg.type === "snapshot" && msg.firstShow, setup: app.setup, fullScreen: app.fullScreen, reduced: motion.reduced,
  });
  render(mode !== "skip");
  if (msg.type === "snapshot") document.body.classList.remove("awaiting-snapshot");
  if (mode !== "skip") {
    launch = playLaunch(mode, () => {
      launch = null;
      renderHomeDialogs(state.app);
    });
  } else if (app.setup || app.fullScreen) {
    launch?.stop();
  }
  updateLaunchColours();
});

// The dock's own line about audio the backend can't capture (macOS refusing
// system audio: the glow can't follow the beat). Home shows the backend's own
// words (status.audio_reason), which name the System Settings switch to flip.
// It gets a row of its own in the dock (room.css: a full-width flex item), so
// the controls keep their whole line on a narrow window (AG20).
let audioNoteEl = null;
let audioNoteRow = null;
function renderAudioNote(status) {
  if (!audioNoteEl) {
    audioNoteRow = document.createElement("div");
    audioNoteRow.id = "audio-note-row";
    audioNoteRow.className = "dock-note-row";
    audioNoteEl = document.createElement("p");
    audioNoteEl.id = "audio-note";
    audioNoteEl.setAttribute("role", "status");
    audioNoteRow.append(audioNoteEl);
    $("home-footer").append(audioNoteRow);
  }
  const text = audioNotice(status);
  if (audioNoteEl.textContent !== text) audioNoteEl.textContent = text;
  audioNoteRow.hidden = !text;
}

function updateLaunchColours() {
  if (!launch?.setColours) return;
  const { connected, playback, status, track } = state;
  const playing = connected && (playback?.playing ?? status?.playing) === true;
  launch.setColours(launchColours(track, playing));
}

// The real logo (lib/logo.js), drawn by the main process, in every img[data-logo].
function showLogo(url) {
  if (typeof url !== "string" || !url.startsWith("data:image/png")) return;
  document.querySelectorAll("img[data-logo]").forEach((i) => { if (i.getAttribute("src") !== url) i.src = url; });
}

function render(deferDialogs = false) {
  const { app, status, track, connected } = state;
  showLogo(app.logo);
  document.body.classList.toggle("mac", app.platform === "darwin");
  const v = connectionView({ backend: app.backend || "starting", connected, status, platform: app.platform });
  const { title, artist } = trackLine(status, track);
  const showTrack = Boolean(v.showTrack && title);
  const art = v.showTrack ? artUrl(track, app.httpOrigin) : null;

  renderAmbient(uiAccent(showTrack ? track : null).accent);
  renderRoomMode();
  $("now-playing").hidden = !showTrack;
  $("dock-status").hidden = showTrack;
  if (showTrack) renderSongMeta(title, artist);
  $("idle-title").textContent = v.title;
  $("state-detail").textContent = v.detail;
  renderAudioNote(status);
  $("open-player").hidden = !app.canOpenPlayer || !["idle", "nothing", "not-installed"].includes(v.kind);
  renderArt(art);
  renderControls();
  renderProgress();
  const dev = app.channel === "dev";
  $("mock-note").hidden = !(app.mock || dev);
  $("mock-note").textContent = app.mock ? `Mock feed :${app.port}` : dev ? "Dev build" : "";
  $("app-name").textContent = dev ? "Afterglow Dev" : "Afterglow";

  renderSetup(art);

  if (!app.setup) renderLookPicker(app, art);
  else $("customise-popover").hidePopover();
  renderHero();
  const fl = app.floating;
  $("floating-btn").hidden = !fl || app.setup === true;
  if (fl) {
    $("floating-label").textContent = fl.open ? "Close floating lyrics" : "Floating lyrics";
    $("floating-btn").setAttribute("aria-pressed", String(Boolean(fl.open)));
  }
  // Desktop mode (Windows): the looks behind the desktop icons; null where it isn't available.
  const desk = app.desktop && typeof app.desktop === "object" ? app.desktop : null;
  $("desktop-btn").hidden = !desk || app.setup === true;
  if (desk) {
    $("desktop-label").textContent = desk.on ? "Stop desktop lyrics" : "Desktop lyrics";
    $("desktop-btn").setAttribute("aria-pressed", String(Boolean(desk.on)));
  }
  $("desktop-status").textContent = desk?.on ? desk.error || "" : "";
  $("desktop-status").hidden = $("desktop-btn").hidden || !desk?.on || !desk.error;
  const lock = app.platform === "darwin" ? app.lockScreenMode : null;
  lockScreen = lock;
  const lockButton = $("lock-screen-btn");
  lockButton.hidden = !lock || app.setup === true;
  lockButton.disabled = lockButton.hidden || lock.busy || (!lock.active && app.backend !== "running");
  lockButton.setAttribute("aria-pressed", String(Boolean(lock?.active)));
  lockButton.textContent = lock?.busy ? "Updating lock screen…" :
    lock?.active ? "Stop lock screen mode" : "Start lock screen mode";
  $("lock-screen-status").textContent = lock?.error || "";
  $("lock-screen-status").hidden = lockButton.hidden || !lock?.error;
  syncLockScreenLook();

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
  if (!deferDialogs && !launch) renderHomeDialogs(app);
}

function renderHomeDialogs(app) {
  // These automatic dialogs would cover the Eclipse while it flies into place.
  if (!introApplied && typeof app.introOpen === "boolean" && app.setup !== true) {
    introApplied = true;
    if (app.introOpen && !$("help").open) $("help").showModal();
  }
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
  const history = $("whatsnew-body");
  renderWhatsNew(history, wn.versions);
  const d = $("whatsnew");
  if (!d.open) d.showModal();
  $("whatsnew-done").focus({ preventScroll: true });
  history.scrollTop = 0; // the newest version first
}

// Update the live text immediately. The outgoing copy is purely visual and
// is discarded if another update arrives before its fade ends.
function crossfadeText(el, update, shift, duration) {
  el.parentElement.querySelector(".outgoing")?.remove();
  for (const animation of el.getAnimations()) animation.cancel();
  const previous = el.cloneNode(true);
  previous.removeAttribute("id");
  previous.querySelectorAll("[id]").forEach((child) => child.removeAttribute("id"));
  previous.classList.add("outgoing");
  previous.setAttribute("aria-hidden", "true");
  el.before(previous);
  update();
  motion.animate(previous, [
    { opacity: 1, transform: "translateY(0)" },
    { opacity: 0, transform: `translateY(${-shift}px)` },
  ], 130, { easing: "ease-in" }).onfinish = () => previous.remove();
  motion.animate(el, [
    { opacity: 0, transform: `translateY(${shift}px)` },
    { opacity: 1, transform: "translateY(0)" },
  ], duration, { fill: "backwards" });
}

let songMetaSig = "";
function renderSongMeta(title, artist) {
  const sig = JSON.stringify([title, artist]);
  if (sig === songMetaSig) return;
  const update = () => {
    $("hero-title").textContent = $("hero-title").title = title;
    $("hero-byline").textContent = $("hero-byline").title = artist;
  };
  if (songMetaSig && !state.app.setup) crossfadeText($("song-meta"), update, 6, 440);
  else update();
  songMetaSig = sig;
}

function renderRoomMode() {
  const showTrack = currentConnectionView().showTrack && Boolean(state.track);
  const playback = state.playback;
  const playing = (playback?.track_id === state.track?.id ? playback?.playing : undefined) ?? state.status?.playing;
  const colour = launchColours(state.track, showTrack);
  document.body.dataset.roomMode = homeRoomMode(document.body.dataset.roomMode, showTrack, playing);
  document.body.classList.toggle("has-track-colour", Boolean(colour));
  if (colour?.secondary) document.body.style.setProperty("--song-secondary", colour.secondary);
  else document.body.style.removeProperty("--song-secondary");
}

function renderHero(reduced = motion.reduced) {
  const { app, connected, settings } = state;
  // Both previews must follow visibility and motion changes, even if there
  // isn't another app or track update while the look step is open.
  if (app.setup) {
    renderLivePreview(null, app.httpOrigin, { visible: false });
    const picking = stepName === "screens";
    renderSetupPreview(setupView, app.httpOrigin, {
      visible: picking && connected && !document.hidden, playing: false, settings, reduced,
    });
    if (picking) renderPreviewWait("setup-wait", setupView);
    return;
  }
  if (!selectedLook) return;
  const playing = document.body.dataset.roomMode === "playing";
  $("sample-tag").hidden = playing || !connected || Boolean(selectedLook.unknown);
  renderLivePreview(selectedLook.view, app.httpOrigin, {
    visible: connected && !document.hidden, playing, settings, reduced,
  });
  // The dock announces service status, but only this preview explains an unsupported look.
  $("preview-wait").ariaHidden = String(!selectedLook.unknown);
  renderPreviewWait("preview-wait", selectedLook.view, selectedLook.unknown);
  $("look-customise").disabled = Boolean(selectedLook.unknown);
  renderCustomise(selectedLook, settings, app.httpOrigin);
  renderGlassQuality(settings);
}

// The look's drawing stands in until the iframe is ready. Home's dock also
// announces service problems, but during setup this is the only status line.
function renderPreviewWait(id, view, unknown = false) {
  const { app, connected } = state;
  const note = previewNote({ backend: app.backend || "starting", connected, unknown });
  const text = $(`${id}-text`);
  if (text.textContent !== note) text.textContent = note;
  const draw = $(`${id}-draw`);
  if (draw.dataset.view !== view) {
    draw.dataset.view = view;
    draw.replaceChildren(previewEl(view));
  }
  $(id).hidden = false;
}

let ambientAccent;
function renderAmbient(accent) {
  if (accent === ambientAccent) return;
  document.documentElement.style.setProperty("--ag-home-accent", accent);
  const layer = document.createElement("div");
  layer.className = "ambient-layer";
  layer.style.setProperty("--song-color", accent);
  const box = $("ambient");
  const previous = box.lastElementChild;
  box.replaceChildren(...(previous ? [previous, layer] : [layer]));
  if (previous) {
    motion.animate(previous, [{ opacity: 1 }, { opacity: 0 }], 600).onfinish = () => previous.remove();
    motion.animate(layer, [{ opacity: 0 }, { opacity: 1 }], 600, { fill: "backwards" });
  }
  ambientAccent = accent;
}

let requestedArt = null;
let artRequest = 0;
async function renderArt(art) {
  if (art === requestedArt) return;
  requestedArt = art;
  const request = ++artRequest;
  const next = new Image();
  next.alt = "";
  next.hidden = !art;
  if (art) {
    next.src = art;
    try { await next.decode(); }
    catch { next.hidden = true; next.removeAttribute("src"); }
    if (request !== artRequest) return;
  }
  const previous = $("art-img");
  $("art").querySelector(".retiring-art")?.remove();
  for (const animation of previous.getAnimations()) animation.cancel();
  previous.removeAttribute("id");
  next.id = "art-img";
  previous.after(next);
  if (previous.hidden) previous.remove();
  else previous.classList.add("retiring-art");
  if (next.hidden && !previous.hidden) {
    motion.animate(previous, [{ opacity: 1 }, { opacity: 0 }], 150).onfinish = () => previous.remove();
  } else if (!next.hidden) {
    motion.animate(next, [{ opacity: 0 }, { opacity: 1 }], 480, { fill: "backwards" }).onfinish = () => previous.remove();
  }
}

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
  const current = v.showTrack && state.track && state.playback?.track_id === state.track.id;
  return visibleControls(state.playback?.controls, current);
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

let lastTiming = null;
function renderControls() {
  const f = controlsFlagsNow();
  const showTrack = currentConnectionView().showTrack;
  const waiting = Boolean(showTrack && state.track && state.playback && state.playback.track_id !== state.track.id);
  const key = state.track?.song_key;
  const showTiming = Boolean(showTrack && key && state.settings);
  const ms = state.settings?.song_offsets_ms?.[key] || 0;
  $("timing-trigger").hidden = !showTiming;
  if (!showTiming || lastTiming?.key !== key) $("song-timing").hidePopover();
  const timing = $("timing-value");
  const value = `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} s`;
  if (timing.textContent !== value) {
    const update = () => { timing.textContent = value; };
    if (showTiming && lastTiming?.key === key && !state.app.setup) {
      // Positive offsets bring the lyric earlier, so the readout rolls down.
      crossfadeText(timing, update, ms > lastTiming.ms ? -6 : 6, 260);
    } else {
      timing.parentElement.querySelector(".outgoing")?.remove();
      for (const animation of timing.getAnimations()) animation.cancel();
      update();
    }
  }
  lastTiming = showTiming ? { key, ms } : null;
  $("timing-earlier").disabled = ms >= 5000;
  $("timing-later").disabled = ms <= -5000;
  $("timing-reset").disabled = !ms;
  // A track can arrive one message before its playback capabilities. Keep the
  // focused button in place, but accept commands only for matching playback.
  for (const button of $("controls").querySelectorAll("button[data-control]")) {
    if (!waiting) button.hidden = !f[button.dataset.control];
    button.setAttribute("aria-disabled", String(waiting));
  }
  if (!waiting) $("controls").hidden = !f.previous && !f.play_pause && !f.next;

  const playing = Boolean(state.playback && state.playback.playing);
  if (playing !== lastPlaying) {
    lastPlaying = playing;
    const meta = playPauseMeta(playing);
    const playBtn = $("ctrl-play");
    playBtn.classList.toggle("is-playing", meta.icon === "pause");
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
    const elapsed = formatTime(pos), total = formatTime(dur);
    if ($("pos").textContent !== elapsed || $("dur").textContent !== total || !$("progress-hit").hasAttribute("aria-valuenow")) {
      $("pos").textContent = elapsed;
      $("dur").textContent = total;
      const hitEl = $("progress-hit");
      hitEl.setAttribute("aria-valuemax", String(Math.round(dur / 1000)));
      hitEl.setAttribute("aria-valuenow", String(Math.floor(pos / 1000)));
      hitEl.setAttribute("aria-valuetext", `${elapsed} of ${total}`);
    }
    $("progress-hit").style.setProperty("--progress-fraction", String(f));
  }
  const tick = show && !state.app.setup && (playback?.playing || pendingSeek);
  if (ticker && (!tick || ticker.reduced !== motion.reduced)) {
    if (ticker.reduced) clearTimeout(ticker.id);
    else cancelAnimationFrame(ticker.id);
    ticker = null;
  }
  if (!tick || ticker) return;
  const frame = () => { ticker = null; renderProgress(); };
  const reduced = motion.reduced;
  ticker = { reduced, id: reduced ? setTimeout(frame, 500) : requestAnimationFrame(frame) };
}

// -- first-time setup ---------------------------------------------------------------

function renderSetup(art) {
  const { app } = state;
  const on = app.setup === true;
  const opened = on && !setupShown;
  if (opened) {
    $("song-timing").hidePopover();
    setupChoice = null;
    step = 1;
    stepName = "welcome";
  }
  setupShown = on;
  document.body.classList.toggle("in-setup", on);
  const box = $("setup");
  box.hidden = !on;
  if (!on) {
    if (introTimer !== null) finishSetupIntro();
    renderSetupPreview(null, state.app.httpOrigin, { visible: false }); // stop the look step's live preview
    return;
  }

  const steps = setupSteps(app.setupPrefs);
  const at = steps.indexOf(stepName);
  step = at >= 0 ? at + 1 : setupStep(step, 0, steps.length);
  const current = steps[step - 1];
  stepName = current;
  const section = document.querySelector(`#setup .step[data-step="${current}"]`);
  const changed = section.hidden;
  document.querySelectorAll("#setup .step").forEach((el) => { el.hidden = el !== section; });
  renderSetupBar(steps.length);

  renderMusicStep(app.platform);
  const screens = app.screens || [];
  $("setup-screens-lead").textContent = setupScreensLead(screens);
  renderDesk(screens, art);
  if (changed && current === "screens") {
    $("setup-looks").querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
  }
  renderPrefs(app.setupPrefs, app.platform);
  renderTips(app.platform);
  if (opened) {
    if (motion.reduced) focusSetupMain();
    else {
      void box.offsetWidth; // restart the animation if setup reopened before the next paint
      fitSetupTrace();
      addEventListener("resize", fitSetupTrace);
      box.classList.add("intro");
      introTimer = setTimeout(finishSetupIntro, 3700);
    }
  } else if (changed) {
    for (const animation of section.getAnimations()) animation.cancel();
    motion.animate(section, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }],
      420, { fill: "backwards" });
  }
}

// Size the line of light to the window, so it always closes the full lap.
function fitSetupTrace() {
  const { innerWidth: w, innerHeight: h } = window;
  const trace = document.querySelector("#setup .setup-trace");
  trace.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const d = setupTracePath(w, h);
  for (const path of trace.querySelectorAll("path")) path.setAttribute("d", d);
}

function finishSetupIntro() {
  clearTimeout(introTimer);
  introTimer = null;
  removeEventListener("resize", fitSetupTrace);
  $("setup").classList.remove("intro");
  focusSetupMain();
}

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

// The look step: a live preview of the chosen look over every look as a tile. The choice
// goes on every screen (Home sets screens one by one later).
const LOOK_COLOURS = new Map(HOME_LOOKS.map((look) => [look.view, look.colour]));
const renderSetupPreview = createLivePreview($("setup-preview"), () => bridge.ready());
let setupChoice = null; // the look just clicked, shown before the screens report it
let setupView = null;
let deskSig = "";
bindLookKeys($("setup-looks"));
function renderDesk(screens, art) {
  const sorted = sortMonitors(screens);
  const reported = setupLook(sorted);
  const active = sorted.filter((s) => s.active);
  if (setupChoice && active.length && active.every((s) => s.view === setupChoice)) setupChoice = null;
  setupView = setupChoice || reported;
  const stage = document.querySelector(".setup-stage");
  stage.style.setProperty("--look-colour", LOOK_COLOURS.get(setupView) || "var(--eclipse-gold)");
  $("setup-preview-name").textContent = viewLabel(setupView);

  const sig = JSON.stringify([setupView, art, screens.length > 0]);
  if (sig === deskSig) return;
  deskSig = sig;
  const looks = $("setup-looks");
  const focused = looks.contains(document.activeElement) ? document.activeElement.dataset.view : null;
  looks.replaceChildren();
  for (const o of setupViewOptions()) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "look-tile";
    tile.dataset.view = o.value;
    tile.setAttribute("role", "radio");
    tile.setAttribute("aria-checked", String(o.value === setupView));
    tile.tabIndex = o.value === setupView ? 0 : -1;
    tile.disabled = screens.length === 0;
    const colour = LOOK_COLOURS.get(o.value);
    if (colour) tile.style.setProperty("--look-colour", colour);
    const mini = document.createElement("span");
    mini.className = "look-mini";
    mini.append(previewEl(o.value, { art: o.value === "album_art" ? art : null }));
    const caption = document.createElement("span");
    caption.className = "look-caption";
    caption.textContent = o.label;
    tile.append(mini, caption);
    tile.addEventListener("click", () => chooseSetupLook(o.value));
    looks.append(tile);
  }
  if (focused) looks.querySelector(`[data-view="${focused}"]`)?.focus();
}

function chooseSetupLook(view) {
  setupChoice = view;
  const screens = state.app.screens || [];
  const on = screens.filter((s) => s.active);
  for (const s of on.length ? on : screens) bridge.action("setView", { number: s.number, view });
  render();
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
  const table = $("keys").tBodies[0];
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
  if (!controlsFlagsNow()[cmd]) return;
  sendControl(cmd);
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

$("primary").addEventListener("click", event => {
  if (event.currentTarget.getAttribute("aria-disabled") !== "true") bridge.action("toggleFullScreen");
});
$("lock-screen-btn").addEventListener("click", (event) => {
  if (event.currentTarget.getAttribute("aria-pressed") === "true") {
    bridge.action("stopLockScreen");
    return;
  }
  lockScreenLookSent = renderLookPicker.mainScreenLook();
  bridge.action("startLockScreen", lockScreenLookSent ? { view: lockScreenLookSent } : undefined);
});
$("floating-btn").addEventListener("click", () => bridge.action("toggleFloating"));
$("desktop-btn").addEventListener("click", () => bridge.action("toggleDesktop"));
$("open-settings").addEventListener("click", () => bridge.action("openSettings"));
$("open-player").addEventListener("click", () => bridge.action("openPlayer"));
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

render();
bridge.ready();
