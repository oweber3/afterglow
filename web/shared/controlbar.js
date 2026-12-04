// Hover player bar for lyric views: appears on mouse activity (via cursor.js's
// `afterglow:idle` event) and fades out when idle. Pure helpers are exported at
// the top so they can be unit-tested in Node without a browser.
import { accentFor } from "./prefs.js";
import { loadUITokens } from "./tokens.js";

const STYLE_ID = "afterglow-controlbar-style";
const PENDING_SEEK_MS = 1500;
const PENDING_SEEK_SETTLE_MS = 80;
const PENDING_SEEK_MATCH_MS = 1500;

const ICONS = {
  previous:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6.4v11.2c0 .7-.8 1.1-1.4.7l-8-5.6c-.5-.4-.5-1.1 0-1.5l8-5.6c.6-.4 1.4 0 1.4.7Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="4.6" y="5.5" width="2.4" height="13" rx="1.2" fill="currentColor"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.4C8.9 4.3 8 4.8 8 5.6Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/></svg>',
  next:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6.4v11.2c0 .7.8 1.1 1.4.7l8-5.6c.5-.4.5-1.1 0-1.5l-8-5.6C6.8 5.3 6 5.7 6 6.4Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="17" y="5.5" width="2.4" height="13" rx="1.2" fill="currentColor"/></svg>',
};

const CSS = `
.ag-cb {
  --ag-cb-accent: var(--ag-white);
  --ag-cb-btn: clamp(30px, 4.4vmin, 66px);
  --ag-cb-big: clamp(42px, 6.2vmin, 92px);
  --ag-cb-extra: clamp(28px, 3.7vmin, 54px);
  --ag-cb-track-w: clamp(130px, 24vmin, 380px);
  position: fixed;
  left: 50%;
  bottom: 4vh;
  z-index: 1000;
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-8), 1.4vmin, var(--ag-space-22));
  max-width: calc(100vw - 4vmin);
  box-sizing: border-box;
  padding: clamp(var(--ag-space-6), 0.9vmin, var(--ag-space-14)) clamp(var(--ag-space-14), 2vmin, var(--ag-space-30));
  border-radius: var(--ag-radius-bar);
  /* light glass: faint tint, real blur, thin ring; a soft shadow keeps it readable on bright backgrounds */
  background: var(--ag-floating-bar-fill);
  backdrop-filter: var(--ag-floating-bar-backdrop);
  -webkit-backdrop-filter: var(--ag-floating-bar-backdrop);
  border: 0;
  box-shadow: var(--ag-floating-bar-ring), var(--ag-player-bar-shadow);
  color: var(--ag-white);
  font-family: var(--ag-font-player);
  user-select: none;
  -webkit-user-select: none;
  opacity: 0;
  pointer-events: none;
  transform: translate3d(-50%, 0.8vmin, 0);
  transition: opacity 200ms ease, transform 200ms ease;
  will-change: opacity, transform;
}
.ag-cb *, .ag-cb *::before, .ag-cb *::after { box-sizing: border-box; }
.ag-cb [hidden] { display: none !important; }
.ag-cb.ag-cb-visible {
  opacity: 1;
  pointer-events: auto;
  transform: translate3d(-50%, 0, 0);
}
.ag-cb.ag-cb-reduced {
  transform: translate3d(-50%, 0, 0);
  transition: opacity 200ms ease;
}
@media (prefers-reduced-motion: reduce) {
  .ag-cb {
    transform: translate3d(-50%, 0, 0);
    transition: opacity 200ms ease;
  }
}
.ag-cb-buttons {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-2), 0.45vmin, var(--ag-space-6));
  flex: none;
}
.ag-cb-btn {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--ag-cb-btn);
  height: var(--ag-cb-btn);
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: var(--ag-radius-circle);
  background: transparent;
  color: var(--ag-white-85);
  cursor: pointer;
  flex: none;
  -webkit-tap-highlight-color: transparent;
  transition: background 160ms ease, color 160ms ease, transform 140ms ease, box-shadow 200ms ease;
}
.ag-cb-btn svg {
  display: block;
  width: 56%;
  height: 60%;
  pointer-events: none;
}
.ag-cb-btn:hover {
  background: var(--ag-white-17);
  color: var(--ag-white);
}
.ag-cb-btn:active { transform: scale(0.92); }
.ag-cb-btn:focus { outline: none; }
.ag-cb-btn:focus-visible {
  outline: 2px solid var(--ag-cb-accent);
  outline-offset: 2px;
}
.ag-cb-btn.ag-cb-play {
  width: var(--ag-cb-big);
  height: var(--ag-cb-big);
  margin: 0 clamp(var(--ag-space-2), 0.5vmin, var(--ag-space-8));
  background: var(--ag-play-fill);
  color: var(--ag-play-ink);
  box-shadow:
    0 0 2.4vmin color-mix(in srgb, var(--ag-cb-accent) 60%, transparent),
    var(--ag-play-disc-shadow);
}
.ag-cb-btn.ag-cb-play svg { width: 46%; height: 46%; }
.ag-cb-btn.ag-cb-play:hover {
  background: var(--ag-play-fill);
  color: var(--ag-black);
  transform: scale(1.05);
  box-shadow:
    0 0 3.4vmin color-mix(in srgb, var(--ag-cb-accent) 80%, transparent),
    var(--ag-play-disc-shadow);
}
.ag-cb-btn.ag-cb-play:active {
  background: var(--ag-play-pressed);
  transform: scale(0.93);
}
.ag-cb-btn.ag-cb-play:focus-visible { outline-color: var(--ag-white); }
.ag-cb-btn.ag-cb-extra {
  width: var(--ag-cb-extra);
  height: var(--ag-cb-extra);
  background: var(--ag-white-08);
  box-shadow: var(--ag-quick-glass-ring);
}
.ag-cb-btn.ag-cb-extra svg { width: 56%; height: 56%; }
.ag-cb-btn.ag-cb-extra:hover { background: var(--ag-white-17); }
.ag-cb.ag-cb-reduced .ag-cb-btn,
.ag-cb.ag-cb-reduced .ag-cb-btn:hover,
.ag-cb.ag-cb-reduced .ag-cb-btn:active { transform: none; }
@media (prefers-reduced-motion: reduce) {
  .ag-cb-btn,
  .ag-cb-btn:hover,
  .ag-cb-btn:active { transform: none; }
}
.ag-cb-progress {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-6), 0.9vmin, var(--ag-space-11));
  flex: 1 1 auto;
  min-width: 0;
}
.ag-cb-time {
  flex: none;
  min-width: 3.4ch;
  font-size: var(--ag-text-player-time);
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.01em;
  color: var(--ag-selected-fill);
  text-shadow: 0 1px 3px var(--ag-black-35);
  font-variant-numeric: tabular-nums;
}
.ag-cb-elapsed { text-align: right; }
.ag-cb-total { text-align: left; }
.ag-cb-progress.ag-cb-dragging .ag-cb-elapsed { color: var(--ag-white); }
.ag-cb-hit {
  position: relative;
  width: var(--ag-cb-track-w);
  max-width: 100%;
  flex: 1 1 var(--ag-cb-track-w);
  min-width: clamp(72px, 12vmin, 140px);
  padding: clamp(var(--ag-space-8), 1.1vmin, var(--ag-space-14)) 0;
  margin: calc(-1 * clamp(var(--ag-space-8), 1.1vmin, var(--ag-space-14))) 0;
  touch-action: none;
  cursor: default;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit { cursor: pointer; }
.ag-cb-track {
  position: relative;
  width: 100%;
  height: clamp(4px, 0.48vmin, 6px);
  border-radius: var(--ag-radius-pill);
  background: var(--ag-slider-track);
  overflow: hidden;
  transition: transform 160ms ease;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
.ag-cb-progress.ag-cb-dragging .ag-cb-track {
  transform: scaleY(1.45);
}
.ag-cb.ag-cb-reduced .ag-cb-track,
.ag-cb.ag-cb-reduced .ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
.ag-cb.ag-cb-reduced .ag-cb-progress.ag-cb-dragging .ag-cb-track {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .ag-cb-track,
  .ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
  .ag-cb-progress.ag-cb-dragging .ag-cb-track { transform: none; }
}
.ag-cb-fill {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--ag-slider-fill);
  transform-origin: 0 50%;
  transform: scaleX(0);
  will-change: transform;
}
.ag-cb-thumb {
  position: absolute;
  left: 0;
  top: 50%;
  width: clamp(10px, 1.25vmin, 14px);
  height: clamp(10px, 1.25vmin, 14px);
  margin: calc(-0.5 * clamp(var(--ag-space-10), 1.25vmin, var(--ag-space-14))) 0 0 calc(-0.5 * clamp(var(--ag-space-10), 1.25vmin, var(--ag-space-14)));
  border-radius: var(--ag-radius-circle);
  background: var(--ag-white);
  box-shadow:
    0 0 1.2vmin color-mix(in srgb, var(--ag-cb-accent) 80%, transparent),
    var(--ag-settings-switch-shadow);
  opacity: 0;
  pointer-events: none;
  will-change: transform, opacity;
  transition: opacity 150ms ease;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-thumb,
.ag-cb-progress.ag-cb-dragging .ag-cb-thumb { opacity: 1; }
.ag-cb-sep {
  width: 1px;
  height: clamp(18px, 2.2vmin, 26px);
  background: var(--ag-line-strong);
  flex: none;
}
.ag-cb-extras {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-4), 0.6vmin, var(--ag-space-8));
  flex: none;
}
`;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// Format milliseconds as m:ss (clamped at 0:00); non-finite / null returns "--:--".
export function formatTime(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "--:--";
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Determine bar and button visibility from playback.controls and whether a track exists.
export function visibleButtons(controls, hasTrack) {
  if (!hasTrack || !controls || typeof controls !== "object") {
    return { bar: false, previous: false, play_pause: false, next: false, seek: false };
  }
  return {
    bar: true,
    previous: controls.previous === true,
    play_pause: controls.play_pause === true,
    next: controls.next === true,
    seek: controls.seek === true,
  };
}

// Convert a normalized bar fraction [0, 1] into a seek position in milliseconds,
// or null when the track duration is unknown.
export function seekMsFromFraction(fraction, durationMs) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return Math.round(clamp01(fraction) * durationMs);
}

// Normalized progress in [0, 1] for the bar fill.
export function progressFraction(positionMs, durationMs) {
  if (typeof positionMs !== "number" || !Number.isFinite(positionMs)) return 0;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return clamp01(positionMs / durationMs);
}

// Play/Pause button icon key and accessible label.
export function playPauseMeta(playing) {
  return playing
    ? { icon: "pause", label: "Pause" }
    : { icon: "play", label: "Play" };
}

// Whether the bar should currently be visible on screen.
export function isBarShown({ idle, hovering, dragging, hasControls, hasTrack }) {
  if (!hasControls || !hasTrack) return false;
  return !idle || !!hovering || !!dragging;
}

// Position (ms) displayed on the progress bar: drag overrides live playback,
// followed by a short pending-seek hold until the backend echoes the new position.
export function barPositionMs(liveMs, durationMs, dragFraction = null, pendingSeek = null, now = Date.now()) {
  const dur = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const clampPos = (v) => (dur ? Math.min(Math.max(v, 0), dur) : Math.max(v, 0));
  if (typeof dragFraction === "number" && Number.isFinite(dragFraction) && dur > 0) {
    return seekMsFromFraction(dragFraction, dur);
  }
  if (pendingSeek && typeof pendingSeek.ms === "number") {
    const elapsed = pendingSeek.playing ? Math.max(0, now - pendingSeek.at) : 0;
    return clampPos(pendingSeek.ms + elapsed);
  }
  const live = typeof liveMs === "number" && Number.isFinite(liveMs) ? liveMs : 0;
  return clampPos(live);
}

function isEditableOrControlTarget(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return true;
  if (target.isContentEditable) return true;
  return false;
}

function setButtonIcon(doc, btn, icon) {
  if (!icon) return;
  if (typeof icon === "object" && icon.nodeType) {
    btn.textContent = "";
    btn.appendChild(icon);
    return;
  }
  const raw = String(icon).trim();
  if (raw.startsWith("<svg")) {
    btn.innerHTML = raw;
  } else if (raw.startsWith("<")) {
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${raw}</svg>`;
  } else {
    btn.textContent = raw;
  }
}

function injectStyle(doc) {
  if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
  loadUITokens(doc);
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

// Mount the hover player control bar onto a lyric view.
export function mountControlBar(ag, options = {}) {
  const doc = options.document || options.target?.ownerDocument || globalThis.document;
  const win = options.window || doc?.defaultView || globalThis.window;
  const host = options.target || doc?.body || doc?.documentElement;
  if (!doc || !win || !host) {
    return { addButton: () => null, destroy: () => {} };
  }

  injectStyle(doc);

  const el = (tag, cls, attrs = {}) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else node.setAttribute(k, v);
    }
    return node;
  };

  const root = el("div", "ag-cb", { role: "region", "aria-label": "Playback controls", "aria-hidden": "true" });
  const btnGroup = el("div", "ag-cb-buttons");
  const prevBtn = el("button", "ag-cb-btn ag-cb-prev", { type: "button", title: "Previous", "aria-label": "Previous", "data-act": "previous", html: ICONS.previous });
  const playBtn = el("button", "ag-cb-btn ag-cb-play", { type: "button", title: "Play", "aria-label": "Play", "data-act": "play_pause", html: ICONS.play });
  const nextBtn = el("button", "ag-cb-btn ag-cb-next", { type: "button", title: "Next", "aria-label": "Next", "data-act": "next", html: ICONS.next });
  btnGroup.append(prevBtn, playBtn, nextBtn);

  const progressWrap = el("div", "ag-cb-progress");
  const elapsedEl = el("span", "ag-cb-time ag-cb-elapsed", { text: "0:00" });
  const hitEl = el("div", "ag-cb-hit", { "aria-label": "Playback progress" });
  const trackEl = el("div", "ag-cb-track");
  const fillEl = el("div", "ag-cb-fill");
  const thumbEl = el("div", "ag-cb-thumb");
  trackEl.appendChild(fillEl);
  hitEl.append(trackEl, thumbEl);
  const totalEl = el("span", "ag-cb-time ag-cb-total", { text: "--:--" });
  progressWrap.append(elapsedEl, hitEl, totalEl);

  const sepEl = el("div", "ag-cb-sep");
  sepEl.hidden = true;
  const extrasEl = el("div", "ag-cb-extras");
  extrasEl.hidden = true;

  root.append(btnGroup, progressWrap, sepEl, extrasEl);
  host.appendChild(root);

  const mq = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const searchStr = win.location?.search || "";
  let motionParam = false;
  try { motionParam = new URLSearchParams(searchStr).get("motion") === "reduced"; } catch { /* ignore */ }

  let cursorIdle = Boolean(doc.documentElement?.classList?.contains("cursor-idle"));
  let hovering = false;
  let visible = false;
  let rafId = 0;
  let barW = 0;
  let trackId = ag.track ? ag.track.id : null;

  // Seek drag state: bound to the track id on which pointerdown occurred.
  const drag = { active: false, pointerId: -1, frac: 0, trackId: null };
  let pendingSeek = null;

  // Cached last rendered values so steady paused states do zero DOM writes.
  let lastAccent = "";
  let lastPlaying = null;
  let lastElapsed = "";
  let lastTotal = "";
  let lastFill = "";
  let lastThumb = "";

  const rAF = win.requestAnimationFrame?.bind(win) || globalThis.requestAnimationFrame;
  const cAF = win.cancelAnimationFrame?.bind(win) || globalThis.cancelAnimationFrame;

  const currentControls = () => (ag.playback && typeof ag.playback.controls === "object" ? ag.playback.controls : null);
  const flagsNow = () => visibleButtons(currentControls(), !!ag.track);
  const canSeekNow = () => {
    const f = flagsNow();
    return f.seek && !!(ag.track && typeof ag.track.duration_ms === "number" && ag.track.duration_ms > 0);
  };

  function measureBar() {
    barW = trackEl.clientWidth || 0;
    lastThumb = "";
  }

  let resizeObs = null;
  const RO = win.ResizeObserver || globalThis.ResizeObserver;
  if (typeof RO === "function") {
    resizeObs = new RO(measureBar);
    resizeObs.observe(trackEl);
  }

  function syncReduced() {
    const red = motionParam || !!(ag.settings && ag.settings.reduced_motion === true) || !!(mq && mq.matches);
    root.classList.toggle("ag-cb-reduced", red);
  }

  function syncAccent() {
    const color = accentFor(ag.track, ag.settings).color || "#ffffff";
    if (color === lastAccent) return;
    lastAccent = color;
    root.style.setProperty("--ag-cb-accent", color);
  }

  function cancelDrag() {
    if (!drag.active) return;
    drag.active = false;
    drag.pointerId = -1;
    drag.trackId = null;
    progressWrap.classList.remove("ag-cb-dragging");
  }

  function renderProgress(now = Date.now()) {
    const t = ag.track;
    const dur = t && typeof t.duration_ms === "number" && t.duration_ms > 0 ? t.duration_ms : 0;
    // the song position itself, not livePositionMs() (that one runs ahead for lyric timing)
    const liveMs = typeof ag.positionMs === "function" ? ag.positionMs() : typeof ag.livePositionMs === "function" ? ag.livePositionMs() : 0;
    if (pendingSeek && !drag.active) {
      const rawPos = typeof ag.positionMs === "function" ? ag.positionMs() : liveMs;
      const age = now - pendingSeek.at;
      if ((Math.abs(rawPos - pendingSeek.ms) < PENDING_SEEK_MATCH_MS && age > PENDING_SEEK_SETTLE_MS) || age > PENDING_SEEK_MS) {
        pendingSeek = null;
      }
    }
    const pos = barPositionMs(liveMs, dur, drag.active ? drag.frac : null, pendingSeek, now);
    const elStr = formatTime(pos);
    if (elStr !== lastElapsed) {
      lastElapsed = elStr;
      elapsedEl.textContent = elStr;
    }
    const totStr = dur ? formatTime(dur) : "--:--";
    if (totStr !== lastTotal) {
      lastTotal = totStr;
      totalEl.textContent = totStr;
    }
    const f = drag.active ? clamp01(drag.frac) : progressFraction(pos, dur);
    const fStr = `scaleX(${f.toFixed(4)})`;
    if (fStr !== lastFill) {
      lastFill = fStr;
      fillEl.style.transform = fStr;
    }
    if (!barW && !resizeObs) measureBar();
    const x = f * barW;
    const tStr = `translate3d(${x.toFixed(1)}px,0,0)`;
    if (tStr !== lastThumb) {
      lastThumb = tStr;
      thumbEl.style.transform = tStr;
    }
  }

  function stopLoop() {
    if (!rafId) return;
    cAF(rafId);
    rafId = 0;
  }

  function tick() {
    if (!visible) {
      rafId = 0;
      return;
    }
    renderProgress(Date.now());
    if (visible) rafId = rAF(tick);
  }

  function startLoop() {
    if (rafId || !visible) return;
    if (!barW) measureBar();
    renderProgress(Date.now());
    if (typeof rAF === "function") rafId = rAF(tick);
  }

  function syncVisibility() {
    const f = flagsNow();
    if (!f.bar) hovering = false;
    const show = isBarShown({
      idle: cursorIdle,
      hovering,
      dragging: drag.active,
      hasControls: !!currentControls(),
      hasTrack: !!ag.track,
    });
    if (show === visible) return;
    visible = show;
    root.classList.toggle("ag-cb-visible", show);
    if (show) {
      root.removeAttribute("aria-hidden");
      startLoop();
    } else {
      root.setAttribute("aria-hidden", "true");
      stopLoop();
    }
  }

  function renderControls() {
    const f = flagsNow();
    prevBtn.hidden = !f.previous;
    playBtn.hidden = !f.play_pause;
    nextBtn.hidden = !f.next;
    btnGroup.hidden = !f.previous && !f.play_pause && !f.next;

    const playing = !!(ag.playback && ag.playback.playing);
    if (playing !== lastPlaying) {
      lastPlaying = playing;
      const meta = playPauseMeta(playing);
      playBtn.innerHTML = ICONS[meta.icon];
      playBtn.title = meta.label;
      playBtn.setAttribute("aria-label", meta.label);
    }

    const seekable = canSeekNow();
    progressWrap.classList.toggle("ag-cb-seekable", seekable);
    hitEl.setAttribute("role", seekable ? "slider" : "progressbar");
    if (!seekable && drag.active) cancelDrag();
    syncVisibility();
    if (visible) renderProgress(Date.now());
  }

  function syncExtras() {
    const hasExtra = extrasEl.children && extrasEl.children.length > 0;
    sepEl.hidden = !hasExtra;
    extrasEl.hidden = !hasExtra;
  }

  // ---- DOM events ----
  function onBarClick(e) {
    const btn = e.target?.closest?.("button[data-act]");
    if (!btn || btn.hidden) return;
    const act = btn.dataset.act;
    const f = flagsNow();
    if (f[act]) ag.control(act);
    if (e.detail > 0) btn.blur();
  }

  function fracFromEvent(e) {
    const r = trackEl.getBoundingClientRect();
    return r.width ? clamp01((e.clientX - r.left) / r.width) : 0;
  }

  function onPointerDown(e) {
    if (e.button !== 0 || !canSeekNow()) return;
    drag.active = true;
    drag.pointerId = e.pointerId;
    drag.trackId = ag.track ? ag.track.id : null;
    drag.frac = fracFromEvent(e);
    measureBar();
    progressWrap.classList.add("ag-cb-dragging");
    try { hitEl.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
    renderProgress(Date.now());
    syncVisibility();
  }

  function onPointerMove(e) {
    if (!drag.active || e.pointerId !== drag.pointerId) return;
    drag.frac = fracFromEvent(e);
    renderProgress(Date.now());
  }

  function finishDrag(e, commit) {
    if (!drag.active) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    if (commit && e) drag.frac = fracFromEvent(e);
    const startTrackId = drag.trackId;
    const frac = drag.frac;
    cancelDrag();
    const t = ag.track;
    if (commit && t && t.id === startTrackId && canSeekNow()) {
      const ms = seekMsFromFraction(frac, t.duration_ms);
      if (ms !== null && ag.control("seek", ms)) {
        pendingSeek = { ms, at: Date.now(), playing: !!(ag.playback && ag.playback.playing) };
      }
    }
    if (visible) renderProgress(Date.now());
    syncVisibility();
  }

  const onPointerUp = (e) => finishDrag(e, true);
  const onPointerCancel = (e) => finishDrag(e, false);
  const onLostCapture = () => { if (drag.active) finishDrag(null, false); };

  function onMouseEnter() {
    hovering = true;
    syncVisibility();
  }
  function onMouseLeave() {
    hovering = false;
    syncVisibility();
  }

  // The pointer left the window from over the bar (another monitor, a fast flick): the bar's own
  // mouseleave may not arrive, so the hover must not stay stuck on.
  function onDocLeave(e) {
    if (e && e.type === "mouseout" && e.relatedTarget != null) return;
    onMouseLeave();
  }

  function onIdle(e) {
    cursorIdle = !!(e.detail && e.detail.idle);
    syncVisibility();
  }

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== " " && e.code !== "Space") return;
    if (isEditableOrControlTarget(e.target)) return;
    e.preventDefault();
    if (!e.repeat && flagsNow().play_pause) ag.control("play_pause");
  }

  function onKeyUp(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== " " && e.code !== "Space") return;
    if (isEditableOrControlTarget(e.target)) return;
    e.preventDefault();
  }

  function onMediaChange() { syncReduced(); }

  btnGroup.addEventListener("click", onBarClick);
  hitEl.addEventListener("pointerdown", onPointerDown);
  hitEl.addEventListener("pointermove", onPointerMove);
  hitEl.addEventListener("pointerup", onPointerUp);
  hitEl.addEventListener("pointercancel", onPointerCancel);
  hitEl.addEventListener("lostpointercapture", onLostCapture);
  root.addEventListener("mouseenter", onMouseEnter);
  root.addEventListener("mouseleave", onMouseLeave);
  doc.addEventListener("mouseleave", onDocLeave);
  doc.addEventListener("mouseout", onDocLeave);
  win.addEventListener("afterglow:idle", onIdle);
  win.addEventListener("keydown", onKeyDown);
  win.addEventListener("keyup", onKeyUp);
  win.addEventListener("resize", measureBar);
  if (mq && mq.addEventListener) mq.addEventListener("change", onMediaChange);

  // ---- Afterglow client subscriptions ----
  const unsubs = [
    ag.on("track", () => {
      const nextId = ag.track ? ag.track.id : null;
      if (nextId !== trackId) {
        trackId = nextId;
        cancelDrag();
        pendingSeek = null;
        lastElapsed = "";
        lastTotal = "";
        lastFill = "";
        lastThumb = "";
      }
      syncAccent();
      renderControls();
    }),
    ag.on("playback", (msg) => {
      if (msg && msg.reason === "seek") pendingSeek = null;
      renderControls();
    }),
    ag.on("settings", () => {
      syncAccent();
      syncReduced();
    }),
  ];

  // Initial sync (in case ag already received state before mountControlBar).
  syncReduced();
  syncAccent();
  renderControls();

  return {
    // Add an extra round button at the right end of the bar (returns the button element).
    addButton({ id, label, icon, onClick } = {}) {
      const btn = el("button", "ag-cb-btn ag-cb-extra", { type: "button" });
      if (id) btn.dataset.cbId = String(id);
      if (label) {
        btn.title = label;
        btn.setAttribute("aria-label", label);
      }
      setButtonIcon(doc, btn, icon);
      if (typeof onClick === "function") {
        btn.addEventListener("click", (e) => {
          onClick(e);
          if (e.detail > 0) btn.blur();
        });
      }
      extrasEl.appendChild(btn);
      syncExtras();
      return btn;
    },

    destroy() {
      visible = false;
      stopLoop();
      cancelDrag();
      for (const unsub of unsubs) {
        try { unsub(); } catch { /* ignore */ }
      }
      if (resizeObs) {
        try { resizeObs.disconnect(); } catch { /* ignore */ }
      }
      btnGroup.removeEventListener("click", onBarClick);
      hitEl.removeEventListener("pointerdown", onPointerDown);
      hitEl.removeEventListener("pointermove", onPointerMove);
      hitEl.removeEventListener("pointerup", onPointerUp);
      hitEl.removeEventListener("pointercancel", onPointerCancel);
      hitEl.removeEventListener("lostpointercapture", onLostCapture);
      root.removeEventListener("mouseenter", onMouseEnter);
      root.removeEventListener("mouseleave", onMouseLeave);
      doc.removeEventListener("mouseleave", onDocLeave);
      doc.removeEventListener("mouseout", onDocLeave);
      win.removeEventListener("afterglow:idle", onIdle);
      win.removeEventListener("keydown", onKeyDown);
      win.removeEventListener("keyup", onKeyUp);
      win.removeEventListener("resize", measureBar);
      if (mq && mq.removeEventListener) mq.removeEventListener("change", onMediaChange);
      root.remove();
    },
  };
}
