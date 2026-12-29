// Settings page. Feed messages arrive from the main process through the
// preload bridge (window.afterglowSettings); every change goes straight back
// as a `set_settings` patch. Nothing is saved here: the backend saves and
// echoes the result, which turns the "Saving…" note into "Saved".
//
// The visible tab can play one demo view. Still pictures are cached: the last ones made
// are kept on disk (settings/previewcache.js) and shown the moment the page opens; until a
// view has one, its small drawing from the home window stands in.
// Which look goes on which screen is chosen on the home window; the Looks page (page
// "screens") shows one look at a time and its own options.

import {
  offsetSliderRange, offsetStep, offsetMs, paintOffsetLabel, OFFSET_SLIDER, DEFAULTS, PendingEdits, flattenState, sortMonitors,
  viewLabel, percent, accentColor, monitorOn, hasScreens, handleEscapeKey, freshEscape,
  FONT_OPTIONS, TEXT_SCALE, ACCENT_ALBUM, ACCENT_SWATCHES, GLOW_PRESETS, glowPresetOf, isHexColor, updatesView,
  alignRow, screensShowing, onScreensLabel, VIEW_INFO, FAMILIES, viewInfo, previewUrl, previewSettings,
  displayName, viewGroupsFrom, followsLabel, rowControl, rowSections, viewTextScale, TEXT_SCALE_VIEWS_KEY,
  previewCacheName, previewCacheKey, pickCachedPreview, OPTION_ROWS,
} from "./model.mjs";
import { previewEl, PREVIEW_VIEWS } from "../../home/renderer/previews.mjs";
import { HOME_LOOKS } from "../../home/renderer/model.mjs";
import { createLightsPage } from "./lightspage.mjs";
import { createSettingsMotion } from "./motion.mjs";
import { createSelectController } from "./select.mjs";

const bridge = window.afterglowSettings;
const $ = (id) => document.getElementById(id);

const server = { settings: null, monitors: null, track: null, connected: false, loginItem: null, appPrefs: null, updates: null, previewOrigin: null };
const pending = new PendingEdits({ timeoutMs: 3000 });
const lastViews = new Map(); // monitor id -> last view other than "off"
let selectedId = null; // the main monitor: the Looks page starts on its look
let heroView = "kinetic"; // the view in the carousel, and the one whose settings show under "All views"
let heroViewChosen = false; // until the user picks one, the carousel follows the selected monitor
let pvMonId = null; // the monitor the Appearance and Glow previews show
let page = "screens";
let viewGroups = null; // from web/shared/data/viewoptions.json (fetched from the backend)

// -- sending -----------------------------------------------------------------------

function send(patch) {
  rememberPatch(patch);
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
  rememberPatch(patch); // show the value at once
  render();
  const go = () => {
    clearTimeout(t.timer);
    t.timer = null;
    t.last = Date.now();
    const json = JSON.stringify(t.patch);
    if (t.patch && json !== t.sent) {
      t.sent = json;
      rememberPatch(t.patch);
      bridge.setSettings(t.patch);
      showSaved("saving");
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
    el.textContent = server.connected ? "Not saved (the lyrics service didn't accept it)" : "Not saved (the lyrics service isn't connected)";
    el.classList.add("err");
    savedTimer = setTimeout(() => el.classList.add("fade"), 4000);
  }
}

let reconcileTimer = null;
function rememberPatch(patch) {
  pending.add(patch, Date.now());
  reconcileTimer ??= setInterval(() => { if (reconcile()) render(); }, 500);
}

function reconcile() {
  if (!pending.size) return;
  const { confirmed, failed } = pending.reconcile(flattenState(server.settings, server.monitors), Date.now());
  if (failed.length) showSaved("err");
  else if (confirmed.length && !pending.size) showSaved("ok");
  if (!pending.size) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }
  return Boolean(confirmed.length || failed.length);
}

// -- incoming ----------------------------------------------------------------------

bridge.onMessage((msg) => {
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "snapshot":
      Object.assign(server, {
        settings: msg.settings, monitors: msg.monitors,
        track: msg.track, connected: msg.connected, loginItem: msg.loginItem,
        appPrefs: msg.appPrefs || null, updates: msg.updates || null, previewOrigin: msg.previewOrigin || null,
        lockScreenAvailable: msg.platform === "darwin" && msg.lockScreenAvailable === true,
      });
      previewActive = msg.previewActive === true;
      previewVisible = msg.previewVisible === true;
      diskCache.clear();
      for (const e of Array.isArray(msg.previews) ? msg.previews : []) {
        if (e && typeof e.name === "string" && typeof e.src === "string" && e.src.startsWith("data:image/")) {
          diskCache.set(e.name, { key: typeof e.key === "string" ? e.key : null, src: e.src });
        }
      }
      if (msg.platform === "darwin") document.body.classList.add("mac");
      if (typeof msg.logo === "string" && msg.logo.startsWith("data:image/")) {
        const logo = $("logo");
        if (!logo.getAttribute("src")) logo.src = msg.logo;
        logo.hidden = false;
      }
      reconcile();
      render();
      $("app").inert = false;
      return;
    case "settings": server.settings = msg; break;
    case "monitors": server.monitors = msg; break;
    case "track": {
      server.track = msg.track || null;
      const eff = effective();
      renderTheme(eff);
      if (page === "glow") renderGlowColor(eff);
      // The Appearance colour picker follows the album colour until a fixed one is chosen.
      if (page === "appearance") scheduleRender();
      return;
    }
    case "connection":
      server.connected = msg.connected;
      lightsPage.onConnection(server.connected);
      if (!server.connected) stopSnapshots();
      else for (const slot of slots.values()) slot.failedKey = null;
      break;
    case "lights": lightsPage.onMessage(msg); return;
    case "login_item": server.loginItem = msg; if (page === "general") scheduleRender(); return;
    case "open_view": openOnView(msg.view); return;
    case "updates": server.updates = msg; if (page === "general") scheduleRender(); return;
    // The app's own prefs, changed somewhere else (the home window's setup switches): the
    // General page's switches follow, without waiting for a reload.
    case "app_prefs": server.appPrefs = msg.prefs || null; if (page === "general") scheduleRender(); return;
    case "preview_activity":
      previewActive = msg.active === true;
      previewVisible = msg.visible === true;
      if (!previewVisible) stopSnapshots();
      else for (const slot of slots.values()) { slot.failedKey = null; slot.failures = 0; }
      updateSlots();
      return;
    default: return;
  }
  reconcile();
  scheduleRender();
});

// Each view's own options: the shared list the quick panel reads too, served by the backend.
let optionsLoading = false;
async function loadViewOptions() {
  if (page !== "screens" || viewGroups || optionsLoading || !server.connected || !server.previewOrigin) return;
  optionsLoading = true;
  try {
    const res = await fetch(`${server.previewOrigin}/shared/data/viewoptions.json`, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    viewGroups = viewGroupsFrom(await res.json());
    viewPanelKey = "";
    if (page === "screens") scheduleRender();
  } catch {
    setTimeout(loadViewOptions, 3000); // the backend may still be starting
  } finally {
    optionsLoading = false;
  }
}

// -- live previews -----------------------------------------------------------------

const slots = new Map();
const PREVIEW_FPS = 30;
const MAX_SNAPSHOTS = 64;
const snapshots = new Map();
const diskCache = new Map(); // name -> { key, src }: the pictures kept from earlier visits (see previewCacheName)
const DRAWING_CSS = new URL("../../home/renderer/look.css", import.meta.url).href;
const FADE_MS = 260;
const motion = matchMedia("(prefers-reduced-motion: reduce)");
let previewActive = false;
let previewVisible = false;
let liveSlot = null;
let previewJson = "";
let previewPatch = {};
let reducedMotion = motion.matches;
let snapshotTimer = null;
let snapshotInFlight = false;
let snapshotGeneration = 0;

const motionController = createSettingsMotion(motion, (reduced) => {
  reducedMotion = reduced;
  document.body?.classList.toggle("is-reduced", reduced);
  if (server.settings) {
    syncPreviewSettings(effective());
    updateSlots();
  }
});
const selects = createSelectController({
  doc: document,
  win: window,
  menuEl: $("ag-menu"),
  scrollRoot: $("app"),
  motion: motionController,
});

function animateReveal(el, y = -4) {
  if (!el || el.hidden) return;
  motionController.animate(
    el,
    [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "translateY(0)" }],
    260,
    { fill: "backwards" },
  );
}

$("app").addEventListener("scroll", () => {
  $("titlebar").classList.toggle("scrolled", $("app").scrollTop > 4);
}, { passive: true });

class PreviewSlot {
  constructor(host, { page: onPage, clear = false, still = false }) {
    this.host = host;
    this.clear = clear;
    this.still = still;
    this.page = onPage;
    this.view = null;
    this.iframe = null;
    this.inView = false;
    this.suspended = false;
    this.failedKey = null;
    this.src = null;
    this.ph = document.createElement("div");
    this.ph.className = "ph";
    host.prepend(this.ph);
    if (still) {
      // The home window's drawing of the view, in its own shadow tree so look.css styles it
      // and nothing else on this page.
      this.ph.classList.add("drawn");
      this.drawing = this.ph.attachShadow({ mode: "open" });
      this.drawingCss = document.createElement("link");
      this.drawingCss.rel = "stylesheet";
      this.drawingCss.href = DRAWING_CSS;
    }
    slots.set(host, this);
    observer.observe(host);
  }

  setView(view) {
    if (view === this.view) return;
    this.view = view;
    const info = viewInfo(view);
    this.ph.textContent = info ? info.label : "";
    if (this.drawing) {
      // A view without a drawing yet shows its name (the page's own text, through the slot).
      let pv = document.createElement("slot");
      if (info && PREVIEW_VIEWS.includes(view)) {
        pv = previewEl(view);
        Object.assign(pv.style, { position: "absolute", inset: "0", borderRadius: "0", boxShadow: "none" });
      }
      this.drawing.replaceChildren(this.drawingCss, pv);
    }
    this.unload();
    this.clearPictures();
    this.failedKey = null;
    // The picture kept from an earlier visit, at once (made again below if it is out of date).
    if (this.still || reducedMotion) {
      const kept = pickCachedPreview(diskCache, view, this.clear, this.captureSize());
      if (kept) this.showSnapshot(kept.src, { instant: true });
    }
    this.update();
  }

  wanted() {
    return Boolean(this.view && viewInfo(this.view) && this.inView && this.page === page && server.connected && server.previewOrigin
      && previewVisible && document.visibilityState === "visible");
  }

  update() {
    const wanted = this.wanted();
    const still = this.still || reducedMotion;
    if (this.page === "glow") syncGlowMotion(wanted && !still && previewActive);
    if (!wanted) this.failedKey = null;
    if (!wanted || still) {
      this.unload();
      if (wanted) scheduleSnapshots(); // stills also fill in while the window is visible but not focused
      return;
    }
    if (previewActive) this.load();
    const suspended = !previewActive;
    if (this.iframe && suspended !== this.suspended) {
      this.suspended = suspended;
      this.post({ suspended });
    }
  }

  // The viewport size a still of this slot is made at, or null before layout.
  captureSize() {
    const { clientWidth, clientHeight } = this.host;
    if (!clientWidth || !clientHeight) return null;
    const scale = Math.min(1, 1400 / Math.max(clientWidth, clientHeight));
    return { width: Math.max(1, Math.round(clientWidth * scale)), height: Math.max(1, Math.round(clientHeight * scale)) };
  }

  snapshotRequest() {
    if (!(this.still || reducedMotion) || !this.wanted()) return null;
    const size = this.captureSize();
    if (!size) return null;
    const { width, height } = size;
    const key = JSON.stringify([server.previewOrigin, this.view, width, height, this.clear, previewJson]);
    const cacheKey = previewCacheKey(this.view, width, height, this.clear, previewJson);
    return {
      key, cacheKey, name: previewCacheName(this.view, width, height, this.clear),
      request: { view: this.view, width, height, clear: this.clear, settings: previewPatch, cacheKey },
    };
  }

  // Show a still. A new picture fades in over the drawing or the old picture (instant: no fade,
  // for the picture shown as the page opens).
  showSnapshot(src, { instant = false } = {}) {
    if (this.src === src) return;
    this.src = src;
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.src = src;
    const before = [...this.host.querySelectorAll(":scope > img")];
    const done = () => {
      img.classList.add("on", "done");
      for (const old of before) old.remove();
    };
    this.host.append(img);
    if (instant || reducedMotion) {
      done();
      return;
    }
    img.decode().catch(() => {}).then(() => {
      if (this.src !== src || !img.isConnected) return;
      img.classList.add("on");
      setTimeout(() => { if (img.isConnected) done(); }, FADE_MS);
    });
  }

  clearPictures() {
    this.src = null;
    for (const old of this.host.querySelectorAll(":scope > img")) old.remove();
  }

  load() {
    if (this.iframe) return;
    const url = previewUrl(server.previewOrigin, this.view, { fps: PREVIEW_FPS, clear: this.clear });
    if (!url) return;
    liveSlot?.unload();
    const f = document.createElement("iframe");
    f.src = url;
    f.title = `${viewLabel(this.view)} preview`;
    f.tabIndex = -1;
    f.setAttribute("aria-hidden", "true");
    f.setAttribute("sandbox", "allow-scripts allow-same-origin"); // same origin: the view's fonts and data files
    f.setAttribute("allow", "");
    this.iframe = f;
    liveSlot = this;
    this.host.append(f);
  }

  unload() {
    if (this.iframe) this.iframe.remove();
    this.iframe = null;
    this.suspended = false;
    if (liveSlot === this) liveSlot = null;
  }

  post(message) {
    const w = this.iframe && this.iframe.contentWindow;
    if (w && server.previewOrigin) w.postMessage({ type: "afterglow-demo", ...message }, server.previewOrigin);
  }

  destroy() {
    this.unload();
    observer.unobserve(this.host);
    slots.delete(this.host);
  }
}

const observer = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const slot = slots.get(e.target);
    if (!slot) continue;
    slot.inView = e.isIntersecting && e.intersectionRatio >= 0.05;
    slot.update();
  }
}, { root: $("app"), threshold: 0.05 });

// A preview says it is ready: give it the settings, then fade it in.
window.addEventListener("message", (e) => {
  if (!server.previewOrigin || e.origin !== server.previewOrigin) return;
  if (!e.data || e.data.type !== "afterglow-demo-ready") return;
  if (liveSlot?.iframe.contentWindow === e.source) {
    liveSlot.post({ settings: previewPatch, suspended: liveSlot.suspended });
    liveSlot.iframe.classList.add("ready");
  }
});

function updateSlots() {
  for (const s of slots.values()) s.update();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopSnapshots();
  updateSlots();
});
motion.addEventListener("change", () => render());

function stopSnapshots() {
  clearTimeout(snapshotTimer);
  snapshotTimer = null;
  snapshotGeneration++;
  bridge.stopSnapshots();
}

function scheduleSnapshots(delay = 240) {
  if (snapshotInFlight || snapshotTimer !== null) return;
  snapshotTimer = setTimeout(captureNextSnapshot, delay);
}

// A failed still (a slow first load, the capture window busy) is tried twice more, later.
function snapshotFailed(slot, key) {
  slot.failedKey = key;
  slot.failures = (slot.failures || 0) + 1;
  if (slot.failures > 2) return;
  setTimeout(() => {
    if (slot.failedKey !== key) return;
    slot.failedKey = null;
    scheduleSnapshots();
  }, slot.failures * 2000);
}

function rememberSnapshot(key, src) {
  snapshots.set(key, src);
  if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value);
}

async function captureNextSnapshot() {
  snapshotTimer = null;
  if (!previewVisible) return;
  for (const slot of slots.values()) {
    const next = slot.snapshotRequest();
    if (!next || slot.failedKey === next.key) continue;
    const { key, request } = next;
    if (snapshots.has(key)) {
      slot.showSnapshot(snapshots.get(key));
      continue;
    }
    // Kept from an earlier visit and still up to date: no need to make it again.
    const kept = diskCache.get(next.name);
    if (kept && kept.key === next.cacheKey) {
      rememberSnapshot(key, kept.src);
      slot.showSnapshot(kept.src);
      continue;
    }
    const generation = snapshotGeneration;
    snapshotInFlight = true;
    try {
      const src = await bridge.previewSnapshot(request);
      if (generation === snapshotGeneration) {
        if (src) {
          rememberSnapshot(key, src);
          diskCache.set(next.name, { key: next.cacheKey, src }); // the main process saved it to disk
          slot.failures = 0;
        } else if (slot.wanted()) snapshotFailed(slot, key);
      }
    } catch {
      if (generation === snapshotGeneration && slot.wanted()) snapshotFailed(slot, key);
    } finally {
      snapshotInFlight = false;
    }
    // Check the current visibility, viewport size and settings before displaying the result.
    scheduleSnapshots(0);
    return;
  }
}

// The look settings changed: tell every running preview.
function syncPreviewSettings(eff) {
  const patch = { ...previewSettings(eff), reduced_motion: reducedMotion };
  const json = JSON.stringify(patch);
  if (json === previewJson) return;
  previewJson = json;
  previewPatch = patch;
  liveSlot?.post({ settings: patch });
  if (snapshotTimer !== null) clearTimeout(snapshotTimer);
  snapshotTimer = null;
}

// -- rendering ---------------------------------------------------------------------

let renderFrame = null;
let renderedState = "";
function scheduleRender() {
  if (renderFrame === null) renderFrame = requestAnimationFrame(() => render({ skipUnchanged: true }));
}

function render({ skipUnchanged = false } = {}) {
  if (renderFrame !== null) cancelAnimationFrame(renderFrame);
  renderFrame = null;
  const eff = effective();
  const live = server.connected && Boolean(server.settings);
  const state = JSON.stringify([
    eff, server.connected, live, server.previewOrigin,
    page === "general" ? [server.loginItem, server.appPrefs, server.updates] : server.monitors,
    page === "screens" && Boolean(viewGroups), innerWidth, innerHeight,
    page === "appearance" && accentColor(server.track),
    page === "lights" && lightsPage.stateKey(),
  ]);
  // Optimistic edits already updated the controls. An identical feed echo only confirms the save.
  if (skipUnchanged && state === renderedState) return;
  renderedState = state;
  renderTheme(eff);
  syncMonitorSelection(eff);
  motionController.setSettings(eff);
  reducedMotion = motionController.reduced;
  if (isHexColor(eff.accent_color)) lastFixed = eff.accent_color;
  if (page === "screens") {
    renderHero(eff);
    renderRail(eff);
    renderViewPanel(eff, live);
    scrollViewPanel();
    loadViewOptions();
  } else if (page === "appearance" || page === "glow") {
    renderPreviewColumn(pvCols[page], eff);
    if (page === "appearance") renderAppearance(eff, live);
    else renderGlow(eff, live);
  } else if (page === "lights") {
    lightsPage.render(eff, live);
  } else {
    renderGeneral(eff, live);
  }
  syncPreviewSettings(eff);
  updateSlots();
  $("conn-warn").hidden = server.connected;
  paintRanges($(`page-${page}`));
}

function renderTheme(eff) {
  const style = document.body.style;
  const ambient = accentColor(server.track, "#f08a5d");
  const accent = isHexColor(eff.accent_color) ? eff.accent_color : accentColor(server.track, "#0a84ff");
  if (style.getPropertyValue("--ag-ambient-accent") !== ambient) style.setProperty("--ag-ambient-accent", ambient);
  if (style.getPropertyValue("--ui") !== accent) style.setProperty("--ui", accent);
}

function renderAppearance(eff, live) {
  // Lyrics timing. The slider's range grows to hold the stored value, and its step is "any", so
  // the thumb sits exactly where the seconds say (4.02 s, not the 4.00 the 50 ms steps would
  // snap it to): the keys move it in those steps from there (offset.addEventListener keydown).
  // The label and the value a screen reader announces are the same string, so what is heard is
  // "+4.02 s", not the slider's own 4020: both follow every change, drags included.
  const off = $("offset");
  const ms = offsetMs(eff.lyrics_offset_ms);
  const range = offsetSliderRange(ms);
  setRangeAttrs(off, range);
  setRange(off, Math.max(range.min, Math.min(range.max, ms)), !live);
  paintOffsetLabel(off, $("offset-value"), ms);
  $("offset-reset").disabled = !live || ms === 0;

  // Accent colour
  const fixed = isHexColor(eff.accent_color);
  for (const r of document.querySelectorAll('input[name="accent-mode"]')) {
    r.checked = r.value === (fixed ? "fixed" : "album");
    r.disabled = !live;
  }
  const picker = $("accent-color");
  const shown = fixed ? eff.accent_color : lastFixed || accentColor(server.track);
  if (picker.value !== shown) picker.value = shown;
  picker.disabled = !live || !fixed;
  const pickEl = $("accent-pick");
  const wasHidden = pickEl.hidden;
  pickEl.hidden = !fixed;
  if (wasHidden && fixed) animateReveal(pickEl);
  for (const b of $("accent-swatches").children) {
    b.disabled = !live || !fixed;
    b.setAttribute("aria-pressed", String(fixed && eff.accent_color === b.dataset.color));
  }

  setSelect($("lyrics-font-select"), eff.lyrics_font, !live);
  const ar = alignRow(eff);
  for (const r of document.querySelectorAll('input[name="lyrics-align"]')) {
    r.checked = r.value === eff.lyrics_align;
    r.disabled = !live || ar.disabled;
  }
  $("lyrics-align").classList.toggle("disabled", ar.disabled);
  $("lyrics-align-note").textContent = ar.note;
  const kpoe = $("lyrics-kpoe");
  if (kpoe) setChecked(kpoe, eff.lyrics_kpoe === true, !live);
  const netease = $("lyrics-netease");
  if (netease) setChecked(netease, eff.lyrics_netease === true, !live);

  for (const name of ["hide", "position", "size"]) {
    for (const r of document.querySelectorAll(`input[name="controlbar-${name}"]`)) {
      r.checked = r.value === eff[`controlbar_${name}`];
      r.disabled = !live;
    }
  }
}

function renderGlow(eff, live) {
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
  renderGlowRing(eff);
}

function renderGeneral(eff, live) {
  setChecked($("reduced-motion"), eff.reduced_motion, !live);
  for (const r of document.querySelectorAll('input[name="render-quality"]')) {
    r.checked = r.value === eff.render_quality;
    r.disabled = !live;
  }
  const li = server.loginItem || { supported: false, openAtLogin: false, note: "" };
  setChecked($("startup"), li.openAtLogin, !li.supported);
  $("startup").closest(".setting").classList.toggle("disabled", !li.supported);
  if (li.label) $("startup-label").textContent = li.label;
  $("startup-note").textContent = li.note || "Starts Afterglow when you sign in to Windows";
  if (li.platform === "darwin") $("close-quits-note").textContent = "Afterglow stays in the menu bar. Turn off to quit on close.";
  const ap = server.appPrefs;
  setChecked($("start-full-screen"), ap && ap.start_full_screen, !ap);
  setChecked($("close-quits"), ap && !ap.close_quits, !ap);
  setChecked($("keep-home-open"), ap && ap.keep_home_open, !ap);
  $("lock-screen-lyrics-row").hidden = !server.lockScreenAvailable;
  setChecked($("lock-screen-lyrics"), ap && ap.lock_screen_lyrics, !ap || !server.lockScreenAvailable);
  renderUpdates(ap);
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

function setSelect(el, value, disabled) {
  if (el.classList.contains("ag-select")) {
    selects.setValue(el, value, disabled);
    return;
  }
  if (disabled !== undefined) el.disabled = disabled;
  if (document.activeElement !== el && el.value !== value) el.value = value;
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
// A slider's range (min, max, step), written only when it changes, and never under a thumb
// the user is holding: a slider that grows while dragged jumps. The step is compared as text:
// the timing slider's is "any", which no number equals.
function setRangeAttrs(el, { min, max, step }) {
  if (dragging === el) return;
  if (Number(el.min) !== min) el.min = String(min);
  if (Number(el.max) !== max) el.max = String(max);
  if (String(el.step) !== String(step)) el.step = String(step);
}
let dragging = null;
const lightsPage = createLightsPage({
  bridge, $, send, sendThrottled, scheduleRender, current: effective, isConnected: () => server.connected, animateReveal,
});
let lastFixed = null; // the last fixed accent colour (kept for the greyed-out picker)
document.addEventListener("pointerdown", (e) => { if (e.target.matches('input[type="range"]')) dragging = e.target; });
document.addEventListener("pointerup", () => { dragging = null; });

// The filled part of each slider's track.
function paintRange(r) {
  const min = Number(r.min), max = Number(r.max);
  r.style.setProperty("--p", `${max > min ? ((Number(r.value) - min) / (max - min)) * 100 : 0}%`);
}
function paintRanges(scope) {
  for (const r of scope.querySelectorAll('input[type="range"]')) paintRange(r);
}
document.addEventListener("input", (e) => { if (e.target.matches('input[type="range"]')) paintRange(e.target); });

// -- monitors ------------------------------------------------------------------------

function monitorsList() {
  return sortMonitors(server.monitors ? server.monitors.monitors : []);
}
const monView = (eff, m) => eff[`monitors.${m.id}.view`];
const monActive = (eff, m) => eff.all_monitors_enabled && monitorOn(eff[`monitors.${m.id}.enabled`], monView(eff, m));

function syncMonitorSelection(eff) {
  const mons = monitorsList();
  for (const m of mons) {
    const v = monView(eff, m);
    if (v && v !== "off") lastViews.set(m.id, v);
  }
  if (!mons.some((m) => m.id === selectedId)) {
    const main = mons.find((m) => m.primary) || mons[0];
    selectedId = main ? main.id : null;
  }
  if (!mons.some((m) => m.id === pvMonId)) pvMonId = selectedId;
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(snapshotTimer);
  snapshotTimer = null;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (page === "general") return;
    scheduleRender();
    requestAnimationFrame(updateSlots); // re-arm the stills even when nothing else changed
  }, 70);
});

function effective() {
  return { ...DEFAULTS, ...pending.effective(flattenState(server.settings, server.monitors)) };
}

// -- hero carousel -----------------------------------------------------------------

const heroSlot = new PreviewSlot($("hero-screen"), { page: "screens", clear: true });

function pickView(view) {
  heroView = view;
  heroViewChosen = true;
  render();
}
function stepView(d) {
  const i = VIEW_INFO.findIndex((v) => v.value === heroView);
  pickView(VIEW_INFO[(i + d + VIEW_INFO.length) % VIEW_INFO.length].value);
}

// The home window's Customise popover: "More options in Settings" takes the page to that
// look's own options (on the carousel, its panel under it).
let scrollToView = null; // a look whose panel to bring into view (its rows may still be loading)
function openOnView(view) {
  if (!viewInfo(view)) return;
  if (page !== "screens") showPage("screens");
  pickView(view);
  scrollToView = view;
  scrollViewPanel(true);
}

function scrollViewPanel(waiting = false) {
  if (!scrollToView) return;
  const ready = Boolean(viewGroups && viewGroups.some((group) => group.view === scrollToView));
  // The panel grows when the view option list arrives: bring it into view again then.
  if (!ready && !waiting) return;
  if (ready) scrollToView = null;
  requestAnimationFrame(() => {
    // Under the title bar, which stays put over the page: the panel's own heading first.
    const app = $("app");
    const bar = $("titlebar").getBoundingClientRect().height;
    const top = $("view-panel").getBoundingClientRect().top - app.getBoundingClientRect().top + app.scrollTop;
    app.scrollTo({ top: Math.max(0, Math.round(top - bar - 8)), behavior: motionController.reduced ? "auto" : "smooth" });
  });
}

$("hero-prev").addEventListener("click", () => stepView(-1));
$("hero-next").addEventListener("click", () => stepView(1));
$("hero").addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea") || $("hero-prev").disabled) return; // no screen: nothing to step to
  if (e.key === "ArrowLeft") { e.preventDefault(); stepView(-1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); stepView(1); }
});

let lastHeroView = null;
function renderHero(eff) {
  const mons = monitorsList();
  // No screen (with the monitors known: before they arrive nothing is, and the page is inert):
  // the looks' screen and caption give way to one note, the rail and the panel go with them,
  // and the arrows stay where they are, dimmed: there is nothing to point at.
  const none = server.monitors ? !hasScreens(mons) : false;
  $("hero-empty").hidden = !none;
  $("hero").classList.toggle("empty", none);
  $("rail").hidden = none;
  $("view-panel").hidden = none;
  $("hero-prev").disabled = none;
  $("hero-next").disabled = none;
  const sel = mons.find((m) => m.id === selectedId);
  if (!heroViewChosen && sel) {
    const v = monView(eff, sel);
    if (v && v !== "off" && viewInfo(v)) heroView = v;
  }
  const info = viewInfo(heroView) || VIEW_INFO[0];
  const viewChanged = lastHeroView !== null && lastHeroView !== info.value;
  lastHeroView = info.value;
  heroSlot.setView(info.value);
  // The room's light in the colours of the look on the hero screen, as on the home window.
  const look = HOME_LOOKS.find((l) => l.view === info.value);
  if (look) {
    document.body.style.setProperty("--look-colour", look.colour);
    document.body.style.setProperty("--look-ember", look.ember);
    document.body.style.setProperty("--look-violet", look.violet);
  }
  $("hero-title").textContent = info.label;
  $("hero-desc").textContent = info.description;
  if (viewChanged && page === "screens") {
    for (const el of [$("hero-title"), $("hero-desc")]) {
      for (const a of el.getAnimations()) a.cancel();
      motionController.animate(
        el,
        [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
        280,
        { fill: "backwards" },
      );
    }
  }
  $("hero-note").textContent = screensNote(eff, info.value, mons);
}

// "On screen 2", "On screens 1 and 3", or that no screen shows it (screens are chosen on Home).
function screensNote(eff, view, mons) {
  if (!mons.length) return "";
  if (!eff.all_monitors_enabled) return "All screens are off";
  const on = screensShowing(view, mons, eff);
  return on.length ? onScreensLabel(on) : "Not on a screen";
}

// -- the looks: small still cards under the carousel, an endless strip ------------------
// Three copies of the looks side by side; the strip starts on the middle one and jumps a
// copy's width back or forward when it nears either end, so it seems to go round. No
// scroll bar: the mouse wheel over it slides it sideways. Only the middle copy is
// reachable with the keyboard and by screen readers.

const RAIL_COPIES = 3;
const cards = new Map(); // view -> [{ el, tag }] (one per copy; the middle one first)
const rail = { el: $("rail"), period: 0, target: null, frame: null, view: null };

function buildRail() {
  for (let copy = 0; copy < RAIL_COPIES; copy++) {
    const middle = copy === 1;
    for (const fam of FAMILIES) {
      const box = document.createElement("div");
      box.className = "family";
      if (middle) {
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", fam.label);
      } else box.setAttribute("aria-hidden", "true");
      rail.el.append(box); // first, so each card can be measured for its kept picture
      const label = document.createElement("small");
      label.textContent = fam.label;
      label.setAttribute("aria-hidden", "true");
      box.append(label);
      for (const info of VIEW_INFO.filter((v) => v.family === fam.id)) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "card";
        b.dataset.view = info.value;
        if (!middle) b.tabIndex = -1;
        const frame = document.createElement("div");
        frame.className = "screen-frame";
        const lb = document.createElement("span");
        lb.className = "lb";
        const name = document.createElement("span");
        name.textContent = info.label;
        const tag = document.createElement("span");
        tag.className = "tag";
        lb.append(name, tag);
        b.append(frame, lb);
        b.setAttribute("aria-description", info.description);
        b.addEventListener("click", () => pickView(info.value));
        box.append(b);
        new PreviewSlot(frame, { page: "screens", still: true }).setView(info.value);
        const list = cards.get(info.value) || [];
        if (middle) list.unshift({ el: b, tag });
        else list.push({ el: b, tag });
        cards.set(info.value, list);
      }
    }
  }
  measureRail();
}

// One copy's width: where the middle copy's first family starts minus where the first does.
function measureRail() {
  const fams = rail.el.querySelectorAll(":scope > .family");
  const per = fams.length / RAIL_COPIES;
  rail.period = fams.length ? fams[per].offsetLeft - fams[0].offsetLeft : 0;
}

// Keep the strip on its middle copy: a copy's width back or forward, which looks the same.
function wrapRail() {
  const { el, period } = rail;
  if (!period) return;
  let shift = 0;
  if (el.scrollLeft < period * 0.5) shift = period;
  else if (el.scrollLeft > period * 1.5) shift = -period;
  if (!shift) return;
  el.scrollLeft += shift;
  if (rail.target !== null) rail.target += shift;
}

// Glide to `target` (a scrollLeft), a little more each frame; instantly with reduced motion.
function glideRail(target, { instant = false } = {}) {
  rail.target = target;
  if (instant || motionController.reduced) {
    rail.el.scrollLeft = target;
    rail.target = null;
    wrapRail();
    return;
  }
  if (rail.frame !== null) return;
  const step = () => {
    rail.frame = null;
    if (rail.target === null) return;
    const left = rail.el.scrollLeft;
    const next = left + (rail.target - left) * 0.22;
    if (Math.abs(rail.target - next) < 0.5) {
      rail.el.scrollLeft = rail.target;
      rail.target = null;
    } else {
      rail.el.scrollLeft = next;
      rail.frame = requestAnimationFrame(step);
    }
    wrapRail();
  };
  rail.frame = requestAnimationFrame(step);
}

// Centre `view`'s card: whichever copy of it is nearest the middle of the strip.
function railToView(view, opts) {
  const list = cards.get(view);
  if (!list || !rail.el.clientWidth || !rail.period) return false;
  const mid = rail.el.scrollLeft + rail.el.clientWidth / 2;
  let best = null;
  for (const { el } of list) {
    const centre = el.offsetLeft + el.offsetWidth / 2;
    if (!best || Math.abs(centre - mid) < Math.abs(best - mid)) best = centre;
  }
  glideRail(best - rail.el.clientWidth / 2, opts);
  return true;
}

rail.el.addEventListener("wheel", (e) => {
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (!delta || !rail.period) return;
  e.preventDefault(); // the wheel moves the strip, not the page
  const px = e.deltaMode === 1 ? delta * 40 : e.deltaMode === 2 ? delta * rail.el.clientWidth : delta;
  glideRail((rail.target ?? rail.el.scrollLeft) + px);
}, { passive: false });
rail.el.addEventListener("scroll", wrapRail, { passive: true });
// Tabbing onto a card can scroll the strip near an end: bring it back to the middle copy.
rail.el.addEventListener("focusin", () => requestAnimationFrame(wrapRail));

// Each card: pressed for the look on the carousel, tagged with the screens showing it.
function renderRail(eff) {
  if (!cards.size) buildRail();
  else if (!rail.period) measureRail(); // built while the page was hidden
  // The carousel's look moved (picked, stepped, or the main screen's look arrived): its card
  // to the middle, at once the first time.
  if (heroView !== rail.view && railToView(heroView, { instant: rail.view === null })) rail.view = heroView;
  const mons = monitorsList();
  for (const [view, list] of cards) {
    const on = eff.all_monitors_enabled ? screensShowing(view, mons, eff) : [];
    for (const c of list) {
      c.el.setAttribute("aria-pressed", String(view === heroView));
      c.tag.textContent = on.length ? `On ${on.join(", ")}` : "";
      c.tag.hidden = !on.length;
    }
  }
}

// -- the selected view's own settings (from the shared list) --------------------------

let viewPanelKey = "";
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function textCell(tag, row) {
  const t = el(tag, "text", row.label);
  if (row.help) t.append(el("small", "", row.help));
  return t;
}
// A colour row: its named choices and "Fixed colour" as chips, then (when fixed) the accent
// colour's picker and swatches. lastFixedOf: the last fixed colour of each such key.
const lastFixedOf = new Map();
function buildColorRow(box, row, id) {
  const fs = el("fieldset", "setting");
  fs.id = id;
  fs.dataset.key = row.key;
  const ctl = el("div", "control");
  const chips = el("div", "chips");
  for (const [value, label] of [...row.options, ["fixed", "Fixed color"]]) {
    const lab = el("label");
    const input = el("input");
    Object.assign(input, { type: "radio", name: row.key, value });
    lab.append(input, el("span", "", label));
    chips.append(lab);
  }
  const pick = el("div", "accent-pick");
  pick.id = `${id}-pick`;
  const picker = el("input");
  Object.assign(picker, { type: "color", id: `${id}-color` });
  picker.setAttribute("aria-label", `${row.label}: pick a color`);
  picker.addEventListener("input", () => sendThrottled(row.key, { [row.key]: picker.value }));
  picker.addEventListener("change", () => sendThrottled(row.key, { [row.key]: picker.value }, true));
  const swatches = el("div", "swatches");
  swatches.id = `${id}-swatches`;
  swatches.setAttribute("role", "group");
  swatches.setAttribute("aria-label", "Preset colors");
  for (const sw of ACCENT_SWATCHES) {
    const b = el("button");
    b.type = "button";
    b.dataset.color = sw.value;
    b.title = sw.label;
    b.setAttribute("aria-label", sw.label);
    b.style.background = sw.value;
    b.addEventListener("click", () => send({ [row.key]: sw.value }));
    swatches.append(b);
  }
  pick.append(picker, swatches);
  ctl.append(chips, pick);
  fs.addEventListener("change", (e) => {
    if (e.target.name !== row.key) return;
    if (e.target.value !== "fixed") return send({ [row.key]: e.target.value });
    const accent = effective().accent_color;
    send({ [row.key]: lastFixedOf.get(row.key) || (isHexColor(accent) ? accent : accentColor(server.track).toLowerCase()) });
  });
  fs.append(textCell("legend", row), ctl);
  box.append(fs);
}
function syncColorRow(row, value, live) {
  const id = `vp-${row.key}`;
  const fixed = isHexColor(value);
  if (fixed) lastFixedOf.set(row.key, value);
  for (const r of document.querySelectorAll(`#vp-rows input[name="${row.key}"]`)) {
    r.checked = r.value === (fixed ? "fixed" : value);
    r.disabled = !live;
  }
  const picker = $(`${id}-color`);
  const shown = fixed ? value : lastFixedOf.get(row.key) || accentColor(server.track).toLowerCase();
  if (picker.value !== shown) picker.value = shown;
  picker.disabled = !live || !fixed;
  const pick = $(`${id}-pick`);
  const wasHidden = pick.hidden;
  pick.hidden = !fixed;
  if (wasHidden && fixed) animateReveal(pick);
  for (const b of $(`${id}-swatches`).children) {
    b.disabled = !live || !fixed;
    b.setAttribute("aria-pressed", String(fixed && value === b.dataset.color));
  }
}
function buildViewRows(group) {
  const panel = $("vp-rows");
  panel.replaceChildren();
  if (group.textScale) panel.append(buildSizeRow(group));
  for (const section of rowSections(group.rows)) {
    const box = el("div", "group");
    box.setAttribute("role", "group");
    if (section.title) {
      const h = el("h4", "group-title vp-group-title", section.title);
      h.id = `vp-h-${panel.children.length}`;
      box.setAttribute("aria-labelledby", h.id);
      panel.append(h);
    } else {
      box.setAttribute("aria-label", `${group.label} settings`);
    }
    panel.append(box);
    buildRows(box, section.rows);
  }
}
// The view's own lyric size (lyrics_text_scale_views): a slider over the view's other options.
// Sent while dragged (throttled) and once more when let go; Reset (or a double-click) drops the
// view's own size (null), so it follows the lyric size for every view again.
function buildSizeRow(group) {
  const box = el("div", "group");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", `${group.label} lyric size`);
  const wrap = el("div", "setting");
  const lab = textCell("label", { label: "Lyric size", help: `How big the lyrics are in ${group.label}` });
  lab.htmlFor = "vp-text-scale";
  const ctl = el("div", "control slider");
  const range = el("input");
  Object.assign(range, { type: "range", id: "vp-text-scale", min: TEXT_SCALE.min, max: TEXT_SCALE.max, step: TEXT_SCALE.step });
  const out = el("output");
  out.id = "vp-text-scale-value";
  out.htmlFor = "vp-text-scale";
  const reset = el("button", "btn small", "Reset");
  Object.assign(reset, { type: "button", id: "vp-text-scale-reset" });
  reset.setAttribute("aria-label", "Reset lyric size");
  const patch = (v) => ({ [TEXT_SCALE_VIEWS_KEY]: { [group.folder]: Math.round(v * 100) / 100 } });
  range.addEventListener("input", () => sendThrottled("vp-scale", patch(Number(range.value))));
  range.addEventListener("change", () => sendThrottled("vp-scale", patch(Number(range.value)), true));
  const toDefault = () => send({ [TEXT_SCALE_VIEWS_KEY]: { [group.folder]: null } });
  range.addEventListener("dblclick", toDefault);
  reset.addEventListener("click", toDefault);
  ctl.append(range, out, reset);
  wrap.append(lab, ctl);
  box.append(wrap);
  return box;
}
function buildSwitchRow(key, row, id) {
  const lab = el("label", "setting");
  lab.dataset.key = key;
  const input = el("input", "switch");
  Object.assign(input, { type: "checkbox", id });
  input.setAttribute("role", "switch");
  input.addEventListener("change", () => send({ [key]: input.checked }));
  const ctl = el("span", "control end");
  ctl.append(input);
  lab.append(textCell("span", row), ctl);
  return lab;
}
function buildRows(box, rows) {
  for (const row of rows) {
    const id = `vp-${row.key}`;
    const control = rowControl(row);
    if (control === "color") {
      buildColorRow(box, row, id);
    } else if (control === "switch") {
      box.append(buildSwitchRow(row.key, row, id));
    } else if (control === "select") {
      const wrap = el("div", "setting");
      wrap.dataset.key = row.key;
      const lab = textCell("label", row);
      lab.htmlFor = id;
      const sel = el("button", "ag-select");
      sel.type = "button";
      sel.id = id;
      selects.bind(sel, {
        options: row.options,
        value: DEFAULTS[row.key],
        font: Boolean(row.font),
        label: row.label,
        onChange: (value) => send({ [row.key]: value }),
      });
      const ctl = el("div", "control end");
      ctl.append(sel);
      wrap.append(lab, ctl);
      box.append(wrap);
    } else {
      const fs = el("fieldset", "setting");
      fs.id = id;
      fs.dataset.key = row.key;
      const chips = el("div", "control chips");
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
      box.append(fs);
    }
  }
}

function renderViewPanel(eff, live) {
  const info = viewInfo(heroView) || VIEW_INFO[0];
  $("vp-title").textContent = `${info.label} settings`;
  const group = viewGroups ? viewGroups.find((g) => g.view === info.value) : null;
  $("vp-wait").hidden = Boolean(group);
  $("vp-rows").hidden = !group;
  $("vp-follows").textContent = group ? followsLabel(group.follows) : "";
  const key = group ? `${info.value}:${group.rows.map((r) => r.key).join()}` : "";
  const rebuilt = key !== viewPanelKey;
  if (rebuilt) {
    viewPanelKey = key;
    if (group) buildViewRows(group);
  }
  if (!group) return;
  if (group.textScale) {
    const size = viewTextScale(eff, group.folder);
    setRange($("vp-text-scale"), size, !live);
    $("vp-text-scale-value").textContent = percent(size);
    $("vp-text-scale-reset").disabled = !live || Math.abs(size - 1) < 1e-6;
  }
  for (const row of group.rows) {
    if (row.type === "color") {
      syncColorRow(row, eff[row.key] == null ? DEFAULTS[row.key] : eff[row.key], live);
    } else if (row.type === "switch") {
      // a dependent switch is greyed out while the switch it needs is off
      const parentOff = row.needs ? (eff[row.needs] == null ? DEFAULTS[row.needs] !== true : eff[row.needs] !== true) : false;
      const input = $(`vp-${row.key}`);
      setChecked(input, eff[row.key] == null ? DEFAULTS[row.key] === true : eff[row.key] === true, !live || parentOff);
      input.closest(".setting").classList.toggle("disabled", parentOff);
    } else if (rowControl(row) === "select") {
      setSelect($(`vp-${row.key}`), eff[row.key], !live);
    } else {
      for (const r of document.querySelectorAll(`#vp-rows input[name="${row.key}"]`)) {
        r.checked = r.value === eff[row.key];
        r.disabled = !live;
      }
    }
  }
  if (rebuilt && !$("app").inert && page === "screens") {
    motionController.stagger($("vp-rows").querySelectorAll(".setting"), { duration: 340, y: 6 });
  }
}

// -- Appearance and Glow: a preview of one monitor's view ------------------------------

const pvCols = Object.fromEntries(["appearance", "glow"].map((name) => [name, {
  frame: $(`pv-${name}`),
  seg: $(`pv-${name}-mons`),
  cap: $(`pv-${name}-cap`),
  slot: new PreviewSlot($(`pv-${name}`), { page: name }),
  segKey: "",
}]));

function renderPreviewColumn(c, eff) {
  const mons = monitorsList();
  const i = Math.max(0, mons.findIndex((m) => m.id === pvMonId));
  const m = mons[i] || null;
  const view = m ? (monView(eff, m) !== "off" ? monView(eff, m) : lastViews.get(m.id) || heroView) : heroView;
  const segKey = JSON.stringify(mons.map((x) => x.id));
  if (segKey !== c.segKey) {
    c.segKey = segKey;
    c.seg.replaceChildren(...mons.map((x, j) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.id = x.id;
      b.textContent = displayName(j);
      b.addEventListener("click", () => { pvMonId = x.id; render(); });
      return b;
    }));
  }
  c.seg.hidden = mons.length < 2;
  for (const b of c.seg.children) {
    const mm = mons.find((x) => x.id === b.dataset.id);
    b.setAttribute("aria-pressed", String(b.dataset.id === (m && m.id)));
    b.classList.toggle("dim", Boolean(mm) && !monActive(eff, mm));
  }
  c.slot.setView(view);
  const off = m && !monActive(eff, m);
  c.cap.textContent = m ? `${viewLabel(view)} · ${m.width} × ${m.height}${off ? " (this screen is off)" : ""}` : viewLabel(view);
  // the monitor's shape, as big as the column allows
  const colW = c.frame.parentElement.clientWidth;
  if (colW > 0) {
    const ar = m ? m.width / m.height : 16 / 9;
    const maxH = Math.max(160, window.innerHeight * (window.innerWidth < 1000 ? 0.34 : 0.62));
    const w = Math.min(colW, maxH * ar);
    c.frame.style.width = `${Math.round(w)}px`;
    c.frame.style.height = `${Math.round(w / ar)}px`;
  }
}
for (const b of document.querySelectorAll("[data-goto]")) b.addEventListener("click", () => showPage(b.dataset.goto));

// A sketch of the glow around the Glow page's preview (the real one is drawn by the overlay).
const glowRing = $("pv-glow-ring");
let glowAnimation = null;
let glowTimer = null;
function syncGlowMotion(wanted) {
  if (!wanted || glowRing.classList.contains("off") || glowRing.classList.contains("ambient")) {
    clearInterval(glowTimer);
    glowTimer = null;
    return;
  }
  if (glowTimer !== null) return;
  let last = performance.now();
  // Keep the CSS easing, while updating the compositor only at preview cadence.
  glowTimer = setInterval(() => {
    const now = performance.now();
    glowAnimation ??= glowRing.getAnimations({ subtree: true })[0];
    if (glowAnimation) glowAnimation.currentTime = Number(glowAnimation.currentTime) + now - last;
    last = now;
  }, 1000 / PREVIEW_FPS);
}

function renderGlowRing(eff) {
  const ring = glowRing;
  ring.classList.toggle("off", !eff.glow_enabled);
  ring.classList.toggle("pulse", eff.glow_style === "pulse");
  ring.classList.toggle("drift", eff.glow_style === "drift");
  ring.classList.toggle("ambient", eff.glow_style === "ambient");
  ring.style.setProperty("--th", `${Math.round(eff.glow_border_px * 0.75)}px`);
  ring.style.setProperty("--br", String(0.25 + 0.75 * eff.glow_brightness));
  ring.style.setProperty("--amp", String(0.8 * eff.glow_beat_sensitivity));
  glowAnimation = null;
  renderGlowColor(eff);
}

function sidePreviewColor(track, side, fallback) {
  const arr = track && track.palette_sides && Array.isArray(track.palette_sides[side]) ? track.palette_sides[side] : null;
  const pick = arr && arr.length ? arr[Math.floor(arr.length / 2)] : null;
  return isHexColor(pick) ? pick : fallback;
}

function renderGlowColor(eff) {
  const fixed = isHexColor(eff.accent_color) ? eff.accent_color : null;
  const color = fixed || accentColor(server.track, "#f08a5d");
  if (glowRing.style.getPropertyValue("--glow") !== color) glowRing.style.setProperty("--glow", color);
  const pal = !fixed && server.track && Array.isArray(server.track.palette) ? server.track.palette : [];
  const sides = {
    top: fixed || sidePreviewColor(server.track, "top", isHexColor(pal[0]) ? pal[0] : color),
    right: fixed || sidePreviewColor(server.track, "right", isHexColor(pal[1]) ? pal[1] : color),
    bottom: fixed || sidePreviewColor(server.track, "bottom", isHexColor(pal[2]) ? pal[2] : color),
    left: fixed || sidePreviewColor(server.track, "left", isHexColor(pal[1]) ? pal[1] : color),
  };
  for (const [side, value] of Object.entries(sides)) {
    const prop = `--glow-${side}`;
    if (glowRing.style.getPropertyValue(prop) !== value) glowRing.style.setProperty(prop, value);
  }
}

// -- controls ----------------------------------------------------------------------


const offset = $("offset");
// Whole milliseconds: a pointer between the 50 ms steps lands on a fraction (4017.6), and the
// value saved is the number the seconds beside the slider name.
offset.addEventListener("input", () => sendThrottled("offset", { lyrics_offset_ms: offsetMs(offset.value) }));
offset.addEventListener("change", () => sendThrottled("offset", { lyrics_offset_ms: offsetMs(offset.value) }, true));
// The slider's step is "any" (renderAppearance), so a stored value between the 50 ms steps keeps
// its thumb where the seconds say; the keys move it in those steps, from the value on show:
// 4020 goes to 4000 on Left and 4050 on Right, never to a value the text did not name.
offset.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const step = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -OFFSET_SLIDER.step
    : e.key === "ArrowRight" || e.key === "ArrowUp" ? OFFSET_SLIDER.step : 0;
  if (!step) return;
  const range = { min: Number(offset.min), max: Number(offset.max), step: OFFSET_SLIDER.step };
  const next = offsetStep(Number(offset.value), step, range);
  if (next === null) return; // already at that end of the range
  e.preventDefault();
  offset.value = String(next);
  paintRange(offset);
  sendThrottled("offset", { lyrics_offset_ms: next }, true);
});
$("offset-reset").addEventListener("click", () => send({ lyrics_offset_ms: 0 }));

$("glow-on").addEventListener("change", (e) => send({ glow_enabled: e.target.checked }));
$("glow-style").addEventListener("change", (e) => {
  if (e.target.name === "glow-style") send({ glow_style: e.target.value });
});
for (const [id, key] of [["glow-border", "glow_border_px"], ["glow-brightness", "glow_brightness"], ["glow-beat", "glow_beat_sensitivity"]]) {
  const input = $(id);
  const value = () => (key === "glow_border_px" ? Math.round(Number(input.value)) : Math.round(Number(input.value) * 100) / 100);
  input.addEventListener("input", () => sendThrottled(key, { [key]: value() }));
  input.addEventListener("change", () => sendThrottled(key, { [key]: value() }, true));
}

selects.bind($("lyrics-font-select"), {
  options: [["view", "Each look's own"], ...FONT_OPTIONS],
  value: DEFAULTS.lyrics_font,
  font: true,
  label: "Font",
  onChange: (value) => send({ lyrics_font: value }),
});
$("lyrics-align").addEventListener("change", (e) => {
  if (e.target.name === "lyrics-align") send({ lyrics_align: e.target.value });
});
const lyricsGroup = document.querySelector('#page-appearance .group[aria-labelledby="h-lyrics"]');
if (lyricsGroup) {
  lyricsGroup.append(buildSwitchRow("lyrics_kpoe", OPTION_ROWS.lyrics_kpoe, "lyrics-kpoe"));
  lyricsGroup.append(buildSwitchRow("lyrics_netease", OPTION_ROWS.lyrics_netease, "lyrics-netease"));
}

for (const name of ["hide", "position", "size"]) {
  $(`controlbar-${name}`).addEventListener("change", (e) => {
    if (e.target.name === `controlbar-${name}`) send({ [`controlbar_${name}`]: e.target.value });
  });
}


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
$("render-quality").addEventListener("change", (e) => {
  if (e.target.name === "render-quality") send({ render_quality: e.target.value });
});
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
$("close-quits").addEventListener("change", (e) => setAppPref("close_quits", !e.target.checked));
$("keep-home-open").addEventListener("change", (e) => setAppPref("keep_home_open", e.target.checked));
$("lock-screen-lyrics").addEventListener("change", (e) => setAppPref("lock_screen_lyrics", e.target.checked));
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

// Credits (General): the notices file that ships with the app, opened in the user's viewer. The
// page names no path wherever it is clicked from: the main process opens its own file
// (settings/index.js, lib/notices.js) and answers with what went wrong, or ''.
const noticesError = $("notices-error");
$("open-notices").addEventListener("click", async () => {
  noticesError.textContent = "";
  let error = true;
  try {
    error = await bridge.openNotices();
  } catch { /* no bridge to the main process: the note below says so */ }
  if (error) noticesError.textContent = "Could not open the notices file. Try again, or open THIRD-PARTY-NOTICES.txt in the resources folder inside Afterglow’s install folder (on a Mac, inside the Afterglow app).";
});

// -- Esc -----------------------------------------------------------------------------------
// While the page is ready and responsive it owns Esc: an open dropdown closes first, and only
// a fresh Esc with nothing open asks the main process to close the window. Every fresh Esc the
// page sees is answered, whichever handler used it, so main knows the page is not stuck on it.
document.addEventListener("keydown", (e) => {
  const fresh = freshEscape(e);
  handleEscapeKey(e, {
    isOpen: () => selects.isOpen(),
    close: () => selects.close({ focus: true }),
    requestClose: () => bridge.escape(),
  });
  if (fresh) bridge.escapeHandled();
});

// -- tab bar: one page at a time (the last one shown is remembered) ----------------
const PAGE_KEY = "afterglow.settings.page";
const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
function visibleRows(root) {
  return [...root.querySelectorAll(".mt, .setting, .group.press")].filter((node) => {
    let cur = node;
    while (cur && cur !== root) {
      if (cur.hidden) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function showPage(name, { focus = false, initial = false } = {}) {
  const pages = [...document.querySelectorAll("section.page")];
  if (!pages.some((p) => p.dataset.page === name)) name = pages[0].dataset.page;
  const prevName = page;
  const switching = !initial && prevName !== name;
  selects.close({ instant: true });
  if (prevName !== name) stopSnapshots();
  page = name;
  lightsPage.setOpen(name === "lights"); // the feed's `lights` topic is on only while this page is open

  const app = $("app");
  const prevEl = switching ? $(`page-${prevName}`) : null;
  const nextEl = $(`page-${name}`);
  const prevTop = prevEl ? (prevEl.getBoundingClientRect?.().top ?? 52) : 0;

  for (const p of pages) {
    if (p === nextEl || p === prevEl) continue;
    for (const a of p.getAnimations?.() || []) a.cancel();
    p.hidden = true;
    p.classList.remove("is-leaving");
    p.inert = false;
    p.style.top = "";
  }

  for (const a of nextEl.getAnimations?.() || []) a.cancel();
  nextEl.hidden = false;
  nextEl.classList.remove("is-leaving");
  nextEl.inert = false;
  nextEl.style.top = "";

  if (prevEl) {
    for (const a of prevEl.getAnimations?.() || []) a.cancel();
    prevEl.hidden = false;
    prevEl.classList.add("is-leaving");
    prevEl.style.top = `${Math.round(prevTop)}px`;
    prevEl.inert = true;
    const leaveAnim = motionController.animate(prevEl, [{ opacity: 1 }, { opacity: 0 }], 140, { easing: "ease-in", fill: "forwards" });
    const doneLeaving = () => {
      if (!prevEl.classList.contains("is-leaving")) return;
      prevEl.hidden = true;
      prevEl.classList.remove("is-leaving");
      prevEl.inert = false;
      prevEl.style.top = "";
      leaveAnim?.cancel();
    };
    if (leaveAnim) leaveAnim.onfinish = doneLeaving;
    else doneLeaving();
  }

  for (const t of tabs) {
    const on = t.dataset.page === name;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    if (on && focus) t.focus();
  }
  app.scrollTop = 0;
  $("titlebar").classList.remove("scrolled");
  try { localStorage.setItem(PAGE_KEY, name); } catch { /* storage unavailable */ }
  if (!initial) render(); // the monitors row and the previews measure themselves on a visible page
  if (switching) {
    motionController.animate(nextEl, [{ opacity: 0 }, { opacity: 1 }], 220, { easing: "ease-out", fill: "backwards" });
    motionController.stagger(visibleRows(nextEl), { duration: 360, offset: 20, y: 8 });
  }
}
for (const t of tabs) {
  t.addEventListener("click", () => showPage(t.dataset.page));
  t.addEventListener("keydown", (e) => {
    const i = tabs.indexOf(t);
    let j = null;
    if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    showPage(tabs[j].dataset.page, { focus: true });
  });
}
let firstPage = "screens";
try { firstPage = localStorage.getItem(PAGE_KEY) || firstPage; } catch { /* storage unavailable */ }
if (firstPage === "customize" || firstPage === "lyrics" || firstPage === "look") firstPage = "appearance"; // earlier pages
// The first snapshot also arrives when the feed is disconnected. Build the
// active page once with that state before letting its controls accept edits.
$("app").inert = true;
showPage(firstPage, { initial: true });
bridge.ready();
