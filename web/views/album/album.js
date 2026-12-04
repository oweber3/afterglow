import { autoHideCursor } from "../../shared/cursor.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { spring, breath, smoothStep } from "./motion.js";
import { splitTitle } from "./title.js";
import { chooseArt, coverGeometry, cropPosition, normMode, ASPECT } from "./motionart.js";
import { createCoverLive } from "./coverlive.js";
import { frameGate } from "../../shared/framecap.js";
import {
  expandLook, stepSpring, OPEN_DAMPING, CLOSE_DAMPING, CLOSE_AIM,
} from "./expand.js";
import {
  dragPan, canPan, easePan, albumKey, readPans, rememberPan, PAN_CLICK_PX, PAN_RESET_MS,
} from "../../shared/pan.js";
import { createArtSwap } from "./artswap.js";
import { canvasBlurWorks, glowBaker } from "./glowbake.js";
import { createSeekDrag } from "./seekdrag.js";
import { hasLyricText } from "../../shared/timing.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { createBackdrop } from "../../shared/backdrop.js";
import { backgroundMode, ALBUM_BACKGROUNDS } from "../../shared/prefs.js";
import { readOptions, lookOf, themePalette, cornerRadiusPx } from "./options.js";
import { setAlbumText, isCardLayout } from "./card.js";

autoHideCursor({ idleMs: 3000 });

// style writes that skip values already set (most per-frame values settle and stop changing)
const styleCache = new WeakMap();
function setStyle(el, prop, val) {
  let c = styleCache.get(el);
  if (!c) { c = {}; styleCache.set(el, c); }
  if (c[prop] === val) return;
  c[prop] = val;
  el.style[prop] = val;
}

const $ = (id) => document.getElementById(id);
const rootStyle = document.documentElement.style;
const body = document.body;
const qs = new URLSearchParams(location.search);
const lyricsParam = qs.get("lyrics") === "1";
// the view's own look options (options.js): settings album_*, overridden by URL parameters
let opts = readOptions({}, qs);
let optsKey = "";

const ag = createClient();
const els = {
  artA: $("artA"), artB: $("artB"), artPh: $("artPh"),
  title: $("title"), artist: $("artist"), album: $("album"), info: $("info"), fill: $("fill"),
  elapsed: $("elapsed"), total: $("total"), lyr: $("lyr"), scroll: $("lyrScroll"), note: $("lyrNote"),
  progress: $("progress"), barHit: $("barHit"), bar: $("bar"), thumb: $("thumb"), tip: $("tip"),
};

const HEX = /^#[0-9a-f]{3,8}$/i;
const FALLBACK = ["#4a4a58", "#2a2a34", "#6a6a78"];
function palOf(t) {
  const p = (t && Array.isArray(t.palette) ? t.palette : []).filter((c) => HEX.test(c));
  if (!p.length && t && HEX.test(t.color || "")) p.push(t.color);
  while (p.length && p.length < 3) p.push(p[p.length - 1]);
  return p.length ? p.slice(0, 3) : FALLBACK;
}
const glowBg = (p) =>
  `radial-gradient(circle at 35% 35%, ${p[0]} 0%, transparent 62%), ` +
  `radial-gradient(circle at 70% 65%, ${p[1]} 0%, transparent 62%), ` +
  `radial-gradient(circle at 60% 20%, ${p[2]} 0%, transparent 55%)`;

let shownId = null;        // track id currently displayed
let shownPal = "";
let glowFront = $("glowA"), glowBack = $("glowB");
// pre-blurred glows (glowbake.js); where a canvas can't blur, the CSS blur stays
const bakers = canvasBlurWorks() ? new Map([glowFront, glowBack].map((g) => [g, glowBaker(g)])) : null;
let swapTimer = 0;
let lastSec = -1, lastTotal = "", lastFill = -1;

const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode etc. */ } },
};

// the album's colours, or the fixed theme chosen in album_colors
function applyColors(t) {
  const p = themePalette(opts.colors) || palOf(t);
  const key = p.join();
  if (key === shownPal) return;
  shownPal = key;
  rootStyle.setProperty("--c1", p[0]);
  rootStyle.setProperty("--c2", p[1]);
  rootStyle.setProperty("--c3", p[2]);
  rootStyle.setProperty("--accent", p[0]);
  if (bakers) bakers.get(glowBack).paint(p);
  else glowBack.style.background = glowBg(p);
  glowBack.classList.add("on");
  glowFront.classList.remove("on");
  [glowFront, glowBack] = [glowBack, glowFront];
}

// the small cover; the expanded view follows it (a cover that fails to load shows the placeholder in both)
const art = createArtSwap({ a: els.artA, b: els.artB, ph: els.artPh, onChange: () => syncBigArt() });
const setArt = (url) => art.set(url);

// title without "(feat. X)"; artist line "Artist · with X" with the credit dimmer
function fillTitle(titleEl, artistEl, t) {
  const s = splitTitle(t.title, t.artist);
  titleEl.textContent = s.title;
  artistEl.textContent = s.artist;
  if (s.featured) {
    const f = document.createElement("span");
    f.className = "feat";
    f.textContent = (s.artist ? " · with " : "with ") + s.featured;
    artistEl.appendChild(f);
  }
}
function setBigText(t) {
  fillTitle($("bigTitle"), $("bigArtist"), t);
  setAlbumText($("bigAlbum"), t, opts.album);
}
function setText(t) {
  fillTitle(els.title, els.artist, t);
  setAlbumText(els.album, t, opts.album);
  setBigText(t);
}

function showTrack(t) {
  if (!t) {
    body.classList.add("idle");
    body.classList.remove("paused");
    shownId = null;
    setExpanded(false);
    syncMotion();
    renderControls();
    return;
  }
  body.classList.remove("idle");
  if (t.id !== shownId) {
    const first = shownId === null && !body.dataset.seen;
    body.dataset.seen = "1";
    shownId = t.id;
    springStart = performance.now();
    lastSec = -1; lastTotal = ""; lastFill = -1;
    endDrag(false);   // a drag on the old song's bar must not seek the new one
    pendingSeek = null;
    applyColors(t);
    setArt(t.art_url || null);
    clearTimeout(swapTimer);
    if (first) setText(t);
    else {
      els.info.classList.add("swap");
      swapTimer = setTimeout(() => { if (ag.track) setText(ag.track); els.info.classList.remove("swap"); }, 300);
      setBigText(t);
    }
    updateLyrics(true);
    loadPan();
  } else {
    // same song, details corrected: update in place, nothing restarts
    if (!els.info.classList.contains("swap")) setText(t);
    applyColors(t);
    setArt(t.art_url || null);
    loadPan();
  }
  syncMotion();
}

function updatePaused() {
  const pb = ag.playback;
  body.classList.toggle("paused", !!ag.track && !(pb && pb.playing));
}

// ---- player controls ----
const ctl = {
  shuffle: $("bShuffle"), previous: $("bPrev"), play_pause: $("bPlay"), next: $("bNext"), repeat: $("bRepeat"),
};
const PLAY_ICON = "#i-play", PAUSE_ICON = "#i-pause";

function controlFlags() {
  const p = ag.playback;
  return p && p.controls && typeof p.controls === "object" ? p.controls : null;
}
const canDo = (action) => { const c = controlFlags(); return !!(c && c[action] === true); };

function renderControls() {
  const c = controlFlags();
  const p = ag.playback;
  const row = $("controls");
  let shown = 0;
  for (const [action, btn] of Object.entries(ctl)) {
    const ok = !!(c && c[action] === true);
    btn.hidden = !ok;
    if (ok) shown++;
  }
  row.hidden = !c || !shown || !ag.track || !opts.controls;
  if (c) {
    const playing = !!(p && p.playing);
    const use = ctl.play_pause.querySelector("use");
    use.setAttribute("href", playing ? PAUSE_ICON : PLAY_ICON);
    const label = playing ? "Pause" : "Play";
    ctl.play_pause.title = label;
    ctl.play_pause.setAttribute("aria-label", label);
    const sh = p && p.shuffle === true;
    ctl.shuffle.classList.toggle("on", sh);
    ctl.shuffle.setAttribute("aria-pressed", String(sh));
    ctl.shuffle.title = sh ? "Shuffle: on" : "Shuffle: off";
    const rp = p ? p.repeat : null;
    const on = rp === "list" || rp === "track";
    ctl.repeat.classList.toggle("on", on);
    ctl.repeat.classList.toggle("track", rp === "track");
    ctl.repeat.setAttribute("aria-pressed", String(on));
    ctl.repeat.title = rp === "track" ? "Repeat: this song" : on ? "Repeat: all" : "Repeat: off";
  }
  const seekable = canDo("seek") && !!(ag.track && ag.track.duration_ms);
  els.progress.classList.toggle("seekable", seekable);
  els.lyr.classList.toggle("seekable", canDo("seek"));
  if (!seekable && drag.active) endDrag(false);
}

$("controls").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn || btn.hidden) return;
  ag.control(btn.dataset.act);
  btn.blur();
});

// ---- seeking on the progress bar ----
const drag = createSeekDrag();
let pendingSeek = null;
let barW = 0;
const measureBar = () => { barW = els.bar.clientWidth; lastFill = -1; };
if (typeof ResizeObserver === "function") new ResizeObserver(measureBar).observe(els.bar);
addEventListener("resize", measureBar);

function fracFromEvent(e) {
  const r = els.bar.getBoundingClientRect();
  return r.width ? clamp((e.clientX - r.left) / r.width, 0, 1) : 0;
}
function endDrag(commit) {
  if (!drag.active) return;
  const frac = drag.end(commit, ag.track ? ag.track.id : null);
  els.progress.classList.remove("dragging");
  const dur = ag.track && ag.track.duration_ms;
  if (frac !== null && dur && canDo("seek")) {
    const ms = Math.round(frac * dur);
    if (ag.control("seek", ms)) pendingSeek = { ms, at: performance.now(), playing: !!(ag.playback && ag.playback.playing) };
  }
  lastSec = -1;
}
els.barHit.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !els.progress.classList.contains("seekable")) return;
  drag.start(e.pointerId, fracFromEvent(e), ag.track ? ag.track.id : null);
  measureBar();
  els.progress.classList.add("dragging");
  try { els.barHit.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  e.preventDefault();
});
els.barHit.addEventListener("pointermove", (e) => { if (drag.owns(e.pointerId)) drag.move(e.pointerId, fracFromEvent(e)); });
els.barHit.addEventListener("pointerup", (e) => {
  if (!drag.owns(e.pointerId)) return;
  drag.move(e.pointerId, fracFromEvent(e));
  endDrag(true);
});
els.barHit.addEventListener("pointercancel", () => endDrag(false));
els.barHit.addEventListener("lostpointercapture", () => { if (drag.active) endDrag(false); });

// position shown on the bar: the drag, a just-requested seek, or the live position
function shownPositionMs(now) {
  const dur = ag.track && ag.track.duration_ms;
  if (drag.active) return drag.frac * (dur || 0);
  if (pendingSeek) {
    const live = ag.positionMs();
    // the player has reported the new position (or we gave up waiting)
    if (Math.abs(live - pendingSeek.ms) < 1500 && now - pendingSeek.at > 80 || now - pendingSeek.at > 1500) pendingSeek = null;
    else return clamp(pendingSeek.ms + (pendingSeek.playing ? now - pendingSeek.at : 0), 0, dur || Infinity);
  }
  return ag.positionMs();
}

// ---- lyrics panel ----
const monitorKey = () => {
  const m = qs.get("monitor");
  if (m) return m;
  const s = window.screen || {};
  return `${s.availLeft ?? 0},${s.availTop ?? 0},${s.width}x${s.height}`;
};
const LYR_KEY = "afterglow.album.lyrics." + monitorKey();
let lyricsOpen = lyricsParam || store.get(LYR_KEY) === "1";   // the Lyrics pill (cover layout)
// the card layout always shows the lyrics (its pill is hidden)
const lyricsShown = () => lyricsOpen || isCardLayout(opts);
let lyrShownWas = null;
function applyLyricsOpen() {
  const shown = lyricsShown();
  body.classList.toggle("lyr-open", shown);
  const pill = $("lyrPill");
  pill.classList.toggle("on", lyricsOpen);
  pill.setAttribute("aria-pressed", String(lyricsOpen));
  pill.title = lyricsOpen ? "Hide lyrics" : "Show lyrics";
  if (shown === lyrShownWas) return;
  lyrShownWas = shown;
  lyrKey = "";
  updateLyrics(true);
}
$("lyrPill").addEventListener("click", (e) => {
  lyricsOpen = !lyricsOpen;
  store.set(LYR_KEY, lyricsOpen ? "1" : "0");
  applyLyricsOpen();
  e.currentTarget.blur();
});

let lyrMode = "";          // "synced" | "plain" | "note" | ""
let lyrText = "", lyrKey = "";
let snapNext = false;
let lines = [], lineEls = [], lineTop = [], lineH = [], curIdx = -2, boxH = 0, scrollY = 0, needMeasure = false;

function setMode(m) { lyrMode = m; els.lyr.dataset.mode = m; }

function updateLyrics(force) {
  if (!lyricsShown()) return;
  const l = ag.lyrics;
  const t = ag.track;
  const ok = !!(l && t && l.track_id === t.id);
  let mode = "", text = "", note = "";
  let ls = [];
  if (ok && l.status === "synced" && hasLyricText(l.lines)) { mode = "synced"; ls = l.lines; }
  else if (ok && l.status === "plain" && l.plain) { mode = "plain"; text = l.plain; }
  else if (t) {
    mode = "note";
    const st = ok ? l.status : "loading";
    note = st === "loading" ? "Looking for lyrics" : st === "instrumental" ? "Instrumental" : "No lyrics for this song";
  }
  const key = (ok ? l.track_id : "") + "|" + mode + "|" + (mode === "synced" ? ls.length : text.length) + "|" + note;
  if (!force && key === lyrKey) return;
  lyrKey = key;
  setMode(mode);
  els.lyr.classList.toggle("has", !!mode);
  scrollY = 0; curIdx = -2;
  lyrText = text;
  lines = ls; lineEls = []; lineTop = []; lineH = [];
  els.scroll.textContent = "";
  setStyle(els.scroll, "transform", "translate3d(0,0,0)");
  if (mode === "synced") {
    const frag = document.createDocumentFragment();
    ls.forEach((ln, i) => {
      const d = document.createElement("div");
      d.className = "ln gap";
      d.dataset.i = String(i);
      d.textContent = ln.text || "";
      if (ln.text) d.classList.remove("gap");
      frag.appendChild(d);
      lineEls.push(d);
    });
    els.scroll.appendChild(frag);
    needMeasure = true;
  } else if (mode === "plain") {
    els.scroll.textContent = text;
    needMeasure = true;
  } else if (mode === "note") {
    els.note.textContent = note;
  }
}

els.scroll.addEventListener("click", (e) => {
  const d = e.target.closest(".ln");
  if (!d || !canDo("seek")) return;
  const ln = lines[Number(d.dataset.i)];
  if (!ln) return;
  const ms = Math.max(0, ln.start_ms - ag.lyricsShiftMs);
  if (ag.control("seek", ms)) pendingSeek = { ms, at: performance.now(), playing: !!(ag.playback && ag.playback.playing) };
});

let plainH = 0;
function measureLines() {
  needMeasure = false;
  boxH = els.lyr.clientHeight;
  plainH = lyrMode === "plain" ? els.scroll.offsetHeight : 0;
  lineTop = lineEls.map((d) => d.offsetTop);
  lineH = lineEls.map((d) => d.offsetHeight);
  snapNext = true;
}
if (typeof ResizeObserver === "function") new ResizeObserver(() => { needMeasure = true; }).observe(els.lyr);

// index of the last line that has started (binary search on start_ms), or -1
function lineAt(pos) {
  let lo = 0, hi = lines.length - 1, r = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms <= pos) { r = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return r;
}

function lyricsFrame(pos, dt) {
  // the panel is laid out whenever it is open (body.lyr-open); sizes are measured
  // only when its content or size changes, not every frame
  if (!lyricsShown()) return;
  if (lyrMode === "plain") {
    if (needMeasure) measureLines();
    const box = boxH, h = plainH;
    const dur = ag.track && ag.track.duration_ms;
    const frac = Math.min(pos / (dur || 240000), 1);
    // slow scroll spread over the whole song; short text stays put
    const startY = box * 0.12, endY = Math.min(startY, box * 0.88 - h);
    const y = startY + (endY - startY) * frac;
    setStyle(els.scroll, "transform", `translate3d(0,${y.toFixed(1)}px,0)`);
    return;
  }
  if (lyrMode !== "synced" || !lineEls.length) return;
  if (needMeasure) measureLines();
  const lp = pos + ag.lyricsShiftMs;
  const idx = lineAt(lp);
  if (idx !== curIdx) {
    for (let i = 0; i < lineEls.length; i++) {
      const c = i === idx ? "ln cur" : i < idx ? "ln past" : "ln";
      const g = lines[i].text ? "" : " gap";
      const want = c + g;
      if (lineEls[i].className !== want) lineEls[i].className = want;
    }
    curIdx = idx;
  }
  const k = Math.max(idx, 0);
  const target = boxH / 2 - (lineTop[k] + lineH[k] / 2);
  if (still || reduced || snapNext) { scrollY = target; snapNext = false; }
  else scrollY += (target - scrollY) * (1 - Math.exp(-dt / 220));
  setStyle(els.scroll, "transform", `translate3d(0,${scrollY.toFixed(1)}px,0)`);
}

// ---- expanded cover ----
// Two modes, switched with the corner button or F, remembered per monitor:
//   "fit"  (default): the whole cover at the largest size that fits, over a
//          blurred copy of the art.
//   "fill" (opt-in): the art covers the screen edge to edge (cropped, biased a
//          little upward on landscape).
// Each layer (still, video) is laid out at its Fill size (covering the
// window) and scaled down for Fit, so switching is a transform-only spring:
// no layout, no video restart.
//
// Opening and closing is one continuous motion driven by a single progress
// value (expP, sprung towards expTarget); expand.js turns it into the cover's
// place and every opacity. While the overlay is up (from the first frame of
// opening until the last frame of closing) the collapsed cover is hidden and
// the moving one takes its place, so there is never a second cover on screen;
// at both ends the moving cover sits exactly on the collapsed one.
// aria-hidden on #expand reads "false" for that whole time (the desktop app
// reads it to decide whether Esc belongs to the page).
let expTarget = 0, expP = 0, expV = 0, coverRect = null;
let overlayOn = false;                            // #expand is up (open, opening or closing)
let modeTarget = 0, modeP = 0, modeV = 0;        // 0 = fit, 1 = fill
const expandEl = $("expand"), bigArt = $("bigArt"), modeBtn = $("modeBtn"), bigCtl = $("bigCtl");
const bigClip = $("bigArtClip"), shadowSlot = $("bigShadowSlot"), shadowBig = $("bigShadowBig");
const bigBgEl = $("bigBg"), bigInfo = $("bigInfo"), bigChrome = $("bigChrome");
const MODE_KEY = "afterglow.album.cover." + monitorKey();
let coverMode = normMode(store.get(MODE_KEY));
modeTarget = modeP = coverMode === "fill" ? 1 : 0;

// ---- Fill: drag the artwork to choose the crop ----
// In Fill the artwork is cropped; dragging it (pointer down on the artwork, move
// more than PAN_CLICK_PX) moves which part shows, 1:1 with the pointer, never past
// its edges. Double-click goes back to the default crop. The position (fractions,
// see expand.js) is remembered per album and per screen; null = the default crop.
// It feeds coverGeometry for both layers, so Fit, Fill, the switch between them
// and the open/close motion all land on the chosen crop.
const PAN_KEY = "afterglow.album.pan." + monitorKey();
const CLICK_WAIT_MS = 300;   // a click in Fill waits this long for a second one (double-click)
let panPos = null;           // { x, y } chosen for the album showing, or null (default)
let panKey = null;           // albumKey of the album showing
let panAnim = null;          // { from, to, at } double-click reset in progress
let panDrag = null;          // { id, x0, y0, start, g, moved }
let suppressClick = false;   // the click that ends a drag
let clickTimer = 0;
let pressAt = null;           // where the last press on the expanded view began
const curPan = () => panPos || cropPosition(innerWidth, innerHeight);
// the layer the eye is on: the video once it shows, else the still cover
const panGeom = () => (mv && mv.shown && !fading && gVid ? gVid : gStill);
const panning = () => overlayOn && expTarget === 1 && coverMode === "fill" && canPan(panGeom(), innerWidth, innerHeight);
function markPannable() {
  expandEl.classList.toggle("pannable", canPan(panGeom(), innerWidth, innerHeight));
}
// new offsets for the layers (sizes do not change, so no layout)
function applyPan() {
  const W = innerWidth, H = innerHeight, pos = curPan();
  if (gStill) gStill = coverGeometry(ASPECT.still, W, H, pos);
  if (gVid && mv) gVid = coverGeometry(mvAspect(mv), W, H, pos);
}
function savePan() {
  if (!panKey) return;
  store.set(PAN_KEY, JSON.stringify(rememberPan(readPans(store.get(PAN_KEY)), panKey, panPos)));
}
function loadPan() {
  const k = albumKey(ag.track);
  if (k === panKey) return;
  panKey = k;
  panAnim = null;
  endPanDrag(false);
  const p = k ? readPans(store.get(PAN_KEY))[k] : null;
  panPos = p ? { x: p[0], y: p[1] } : null;
  applyPan();
}
function resetPan() {
  panAnim = null;
  if (panPos && !still && !reduced) panAnim = { from: { ...panPos }, to: cropPosition(innerWidth, innerHeight), at: animNow };
  else { panPos = null; applyPan(); }
  // the default crop needs no entry: forget the album
  if (panKey) store.set(PAN_KEY, JSON.stringify(rememberPan(readPans(store.get(PAN_KEY)), panKey, null)));
}
function panFrame(now) {
  if (!panAnim) return;
  const t = (now - panAnim.at) / PAN_RESET_MS;
  panPos = easePan(panAnim.from, panAnim.to, t);
  if (t >= 1) { panPos = null; panAnim = null; }
  applyPan();
}
function endPanDrag(commit) {
  if (!panDrag) return;
  const d = panDrag;
  panDrag = null;
  expandEl.classList.remove("panning");
  if (d.moved && commit) savePan();
}

let gStill = null;   // coverGeometry for the still cover (square)
let gVid = null;     // and for the motion video, when there is one
function layoutLayer(el, aspect) {
  const g = coverGeometry(aspect, innerWidth, innerHeight, curPan());
  el.style.width = `${g.w.toFixed(1)}px`;
  el.style.height = `${g.h.toFixed(1)}px`;
  el.style.marginLeft = `${(-g.w / 2).toFixed(1)}px`;
  el.style.marginTop = `${(-g.h / 2).toFixed(1)}px`;
  // the shadow is drawn before the scale: keep it the size it was in Fit
  el.style.setProperty("--sk", (1 / g.fitScale).toFixed(4));
  return g;
}
// a box of size px, centred in the still layer and scaled by k (shadows)
function layoutBox(el, size, k) {
  el.style.width = el.style.height = `${size.toFixed(1)}px`;
  el.style.margin = `${(-size / 2).toFixed(1)}px 0 0 ${(-size / 2).toFixed(1)}px`;
  el.style.transform = `scale(${k.toFixed(5)})`;
}
function measureCover() {
  const r = $("coverWrap").getBoundingClientRect();
  coverRect = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
}
function layoutExpanded() {
  measureCover();
  gStill = layoutLayer(bigArt, ASPECT.still);
  // two shadows that cross-fade: the collapsed cover's (exact at the slot) and the expanded one's
  if (coverRect.w > 0) layoutBox(shadowSlot, coverRect.w, gStill.w / coverRect.w);
  const fitSide = gStill.w * gStill.fitScale;
  layoutBox(shadowBig, fitSide, gStill.w / fitSide);
  if (mv) gVid = layoutLayer(bigMotion, mvAspect(mv));
  markPannable();
}
const mvAspect = (m) => (m.video.videoWidth && m.video.videoHeight ? m.video.videoWidth / m.video.videoHeight : m.aspect);
// in Fit the video box contains the still box (else the still fades out under it)
const videoCoversStill = () => !!(gVid && gStill) &&
  gVid.w * gVid.fitScale >= gStill.w * gStill.fitScale - 1 && gVid.h * gVid.fitScale >= gStill.h * gStill.fitScale - 1;

function syncBigArt() {
  const url = art.url;
  for (const [wrap, img] of [[bigArt, $("bigArtImg")], [$("bigBg"), $("bigBgImg")]]) {
    if (url) { if (img.getAttribute("src") !== url) img.src = url; wrap.classList.add("has"); }
    else { wrap.classList.remove("has"); img.removeAttribute("src"); }
  }
}

// the progress bar and player controls move into the expanded view while it is
// open; expand.js picks the moment (when neither place can be seen)
let ctlHolder = null;
function moveControls(intoExpanded) {
  const prog = els.progress, row = $("controls");
  if (intoExpanded && !ctlHolder) {
    // from the line above (the album or the artist: the nearest one that is laid out)
    // to the pill row's margin: measured on the neighbours, because #progress's margin
    // collapses with #barHit's negative one
    let above = prog.previousElementSibling;
    while (above.previousElementSibling && !above.offsetParent) above = above.previousElementSibling;
    const top = above.offsetTop + above.offsetHeight;
    const pr = $("pillRow");
    const bottom = pr.offsetTop - parseFloat(getComputedStyle(pr).marginTop || "0");
    ctlHolder = document.createElement("div");
    ctlHolder.style.height = `${Math.max(0, bottom - top)}px`;  // the collapsed layout stays put
    prog.before(ctlHolder);
    bigCtl.append(prog, row);
  } else if (!intoExpanded && ctlHolder) {
    ctlHolder.replaceWith(prog, row);
    ctlHolder = null;
  }
}

function renderModeBtn() {
  const fill = coverMode === "fill";
  const label = fill ? "Show whole cover" : "Fill screen";
  modeBtn.title = `${label} (F)`;
  modeBtn.setAttribute("aria-label", label);
  modeBtn.setAttribute("aria-pressed", String(fill));
  modeBtn.querySelector("use").setAttribute("href", fill ? "#i-fit" : "#i-fill");
  expandEl.dataset.mode = coverMode;
}
function setCoverMode(m) {
  m = normMode(m);
  if (m === coverMode) return;
  coverMode = m;
  store.set(MODE_KEY, m);
  modeTarget = m === "fill" ? 1 : 0;
  if (still || reduced) { modeP = modeTarget; modeV = 0; }
  renderModeBtn();
  syncBackdrop();
}
modeBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setCoverMode(coverMode === "fill" ? "fit" : "fill");
  modeBtn.blur();
});

function openOverlay() {
  overlayOn = true;
  syncBigArt();
  layoutExpanded();
  expandEl.classList.add("open");
}
function closeOverlay() {
  overlayOn = false;
  expP = 0; expV = 0;
  if (panAnim) { panAnim = null; panPos = null; applyPan(); }   // a reset still moving lands now
  endPanDrag(true);
  moveControls(false);
  expandEl.classList.remove("open");
  body.classList.remove("cover-out");
  expandEl.setAttribute("aria-hidden", "true");
  dropMotion();
  if (fading) { freeVideo(fading.video); fading = null; }
  syncCoverLive();
}

// Expand (true) or collapse (false); from wherever the motion is, so calling it
// mid-way reverses smoothly. Returns true when it changed the direction.
function setExpanded(on) {
  if (on && !ag.track) return false;
  const v = on ? 1 : 0;
  clearTimeout(clickTimer);
  if (v === expTarget) return false;
  expTarget = v;
  if (on) {
    if (!overlayOn) openOverlay();
    expandEl.setAttribute("aria-hidden", "false");
  }
  if (still) { expP = v; expV = 0; }
  syncMotion();
  expandFrame(0, performance.now());
  return true;
}
// A click on the expanded view and Esc do the same: collapse it, or, while it is
// still moving back, reverse towards open. Returns true when the overlay was up
// (the key or click belonged to it), false when there was nothing to collapse.
function toggleExpanded() {
  if (!overlayOn) return false;
  if (expTarget === 1) setExpanded(false);
  else setExpanded(true);
  return true;
}

const REDUCED_FADE_MS = 120;
// test aid: ?slowmo=10 plays the open/close (and the video fades) ten times slower
const SLOWMO = Math.min(Math.max(Number(qs.get("slowmo")) || 1, 1), 1000);
let animNow = 0;   // the expanded view's own clock (ms), slowed by ?slowmo
function expandFrame(dt) {
  if (!overlayOn) return;
  // a long frame (a stall) slows the motion down instead of skipping part of it
  dt = Math.min(dt, 34) / SLOWMO;
  animNow += dt;
  const now = animNow;
  if (still) { expP = expTarget; expV = 0; modeP = modeTarget; modeV = 0; }
  else if (reduced) {
    // reduced motion: nothing moves, a short fade in place
    const step = dt / REDUCED_FADE_MS;
    expP = expTarget ? Math.min(1, Math.max(expP, 0) + step) : Math.max(0, Math.min(expP, 1) - step);
    expV = 0; modeP = modeTarget; modeV = 0;
  } else {
    [expP, expV] = stepSpring(expP, expV, expTarget ? 1 : CLOSE_AIM, dt, expTarget ? OPEN_DAMPING : CLOSE_DAMPING);
    [modeP, modeV] = stepSpring(modeP, modeV, modeTarget, dt);
    if (expTarget === 1 && Math.abs(expP - 1) < 5e-4 && Math.abs(expV) < 0.01) { expP = 1; expV = 0; }
    if (Math.abs(modeP - modeTarget) < 5e-4 && Math.abs(modeV) < 0.01) { modeP = modeTarget; modeV = 0; }
  }
  if (expTarget === 0 && expP <= 0) { closeOverlay(); return; }
  motionArtFrame(now);
  panFrame(now);
  if (!coverRect || !gStill) return;
  const W = innerWidth, H = innerHeight;
  const look = expandLook({
    p: expP, m: modeP, W, H, cover: coverRect, still: gStill, vid: mv && gVid ? gVid : null,
    radius: cornerRadiusPx(opts.corners, coverRect.w, Math.min(W, H)), dim: body.classList.contains("paused") ? 0.55 : 1, reduced,
  });
  if (look.controlsInside !== !!ctlHolder) moveControls(look.controlsInside);
  if (body.classList.contains("cover-out") !== look.hideSlot) body.classList.toggle("cover-out", look.hideSlot);

  // motion video: fades in once it can play and the cover has landed; fades out
  // with the cover on the way back (look.video), or on its own when replaced
  let vidOp = 0, covers = true;
  if (fading) {
    vidOp = fading.from * (1 - (now - fading.at) / VIDEO_FADE_OUT_MS);
    covers = fading.covers;
    if (vidOp <= 0) { vidOp = 0; freeVideo(fading.video); fading = null; }
  } else if (mv && mv.shown) {
    vidOp = clamp((now - mv.shownAt) / VIDEO_FADE_IN_MS, 0, 1) * look.video;
    covers = videoCoversStill();
  }
  if (look.vid) setStyle(bigMotion, "transform", `translate3d(${look.vid.x.toFixed(1)}px,${look.vid.y.toFixed(1)}px,0) scale(${look.vid.s.toFixed(4)})`);
  // never exactly 1: at full opacity Chromium on Windows may hand the video to a
  // DirectComposition overlay, whose commits stalled this page for 150-400 ms at a time
  setStyle(bigMotion, "opacity", Math.min(vidOp, 0.995).toFixed(3));
  if (mv && mv.shown && !fading) mv.op = vidOp;

  // still cover: from the collapsed cover's rect to the Fit or Fill placement.
  // Under a video that does not cover it (a tall video in Fit), it gives way.
  const artOp = look.art.op * (covers ? 1 : 1 - vidOp);
  setStyle(bigArt, "transform", `translate3d(${look.art.x.toFixed(2)}px,${look.art.y.toFixed(2)}px,0) scale(${look.art.s.toFixed(5)})`);
  setStyle(bigArt, "opacity", artOp.toFixed(3));
  setStyle(bigClip, "borderRadius", `${look.art.r.toFixed(1)}px`);
  setStyle(shadowSlot, "opacity", look.shadowSlot.toFixed(3));
  setStyle(shadowBig, "opacity", look.shadowBig.toFixed(3));
  setStyle(bigBgEl, "opacity", look.bg.toFixed(3));
  setStyle(bigInfo, "opacity", look.info.toFixed(3));
  setStyle(bigChrome, "opacity", look.chrome.toFixed(3));
}
$("cover").addEventListener("click", () => setExpanded(true));

// ---- motion artwork (optional, unofficial; see README) ----
// While the cover is expanded and the track has a motion video, a muted
// looping <video> (the source closest to this window's shape) fades in over
// the still cover once it can play through and the cover has landed. In Fit a
// second, small, blurred copy kept in sync fills the space around it. Paused
// while the page is hidden or the song is paused; on collapse it shrinks and
// fades with the cover and is released once the cover is back in its slot;
// removed on track change, error, or when the setting turns off. Reduced
// motion: never played (and no badge).
const bigMotion = $("bigMotion"), bgMotion = $("bigBgMotion");
const VIDEO_FADE_IN_MS = 600, VIDEO_FADE_OUT_MS = 250;
let mv = null;                   // { url, trackId, variant, aspect, video, ready, shown, shownAt, op }
let fading = null;               // { video, from, at, covers } a replaced video fading out
let bgv = null;                  // { video, ready } blurred backdrop copy (Fit only)
const motionFailed = new Set();  // urls that errored (not retried by this page)

function wantedMotion() {
  const t = ag.track;
  if (!t || still || reduced || ag.settings.motion_artwork === false) return null;
  const c = chooseArt(t.motion, innerWidth, innerHeight);
  return c.url && !motionFailed.has(c.url) ? c : null;
}
function newVideo() {
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("muted", "");
  video.setAttribute("playsinline", "");
  video.disablePictureInPicture = true;
  return video;
}
function freeVideo(video) {
  try { video.pause(); } catch { /* ignore */ }
  video.removeAttribute("src");
  try { video.load(); } catch { /* ignore */ }  // frees the decoder
  video.remove();
}
function dropMotion() {
  dropBackdrop();
  if (!mv) return;
  const old = mv;
  mv = null;
  try { old.video.pause(); } catch { /* ignore */ }
  // a visible video fades out on its own (track change, setting off); otherwise it goes now
  if (overlayOn && old.shown && old.op > 0.01) {
    if (fading) freeVideo(fading.video);
    fading = { video: old.video, from: old.op, at: animNow, covers: videoCoversStill() };
  } else freeVideo(old.video);
  if (!overlayOn && fading) { freeVideo(fading.video); fading = null; }
  gVid = null;
}
function syncMotion() {
  syncCoverLive();
  const want = wantedMotion();
  if (!want) { dropMotion(); return; }
  // same song, same video: keep playing (also while it shrinks back on close)
  if (mv && mv.url === want.url && mv.trackId === ag.track.id) {
    if (overlayOn) layoutExpanded();
    motionPlayState();
    syncBackdrop();
    return;
  }
  // a new video starts only for an open (or opening) cover
  if (expTarget !== 1) { dropMotion(); return; }
  dropMotion();
  const video = newVideo();
  video.autoplay = true;
  video.style.opacity = "0";  // until it is shown (a replaced one may still be fading out)
  const cur = { url: want.url, trackId: ag.track.id, variant: want.variant, aspect: want.aspect, video, ready: false, shown: false, shownAt: 0, op: 0 };
  mv = cur;
  video.addEventListener("loadedmetadata", () => { if (mv === cur && overlayOn) layoutExpanded(); });
  video.addEventListener("canplaythrough", () => { if (mv === cur) { cur.ready = true; motionPlayState(); } });
  video.addEventListener("error", () => {
    if (mv !== cur) return;
    motionFailed.add(cur.url);
    dropMotion();
  });
  bigMotion.appendChild(video);
  video.src = want.url;
  layoutExpanded();
  motionPlayState();
}
const motionRunning = () => !document.hidden && !!(ag.playback && ag.playback.playing);
// The normal cover plays the video too (coverlive.js), except while the expanded cover is up
// (it plays its own copy): the still shows then, hidden anyway.
const coverLive = createCoverLive({ host: $("cover") });
function syncCoverLive() {
  coverLive.sync({
    track: ag.track, trackId: ag.track && ag.track.id, settings: ag.settings, reduced, still,
    width: innerWidth, height: innerHeight, running: motionRunning() && !overlayOn,
  });
}
function motionPlayState() {
  syncCoverLive();
  const run = motionRunning();
  for (const v of [mv && mv.ready && mv.video, bgv && bgv.ready && bgv.video]) {
    if (!v) continue;
    if (run) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
    else v.pause();
  }
  if (!run && mv && !mv.ready) mv.video.pause();
}
// every frame while expanded: show once it can play and the cover has landed
let lastDriftCheck = 0;
function motionArtFrame(now) {
  if (mv && !mv.shown && mv.ready && !fading && expTarget === 1 && Math.abs(expP - 1) <= 0.02 && Math.abs(expV) < 0.5) {
    mv.shown = true;
    mv.shownAt = now;
    mv.video.style.opacity = "";
    syncBackdrop();
  }
  // keep the blurred copy in step with the sharp one (about once a second)
  if (bgv && bgv.ready && mv && now - lastDriftCheck > 1000) {
    lastDriftCheck = now;
    const a = mv.video, b = bgv.video, d = a.duration;
    if (d > 0 && !a.paused) {
      let diff = Math.abs(a.currentTime - b.currentTime);
      diff = Math.min(diff, d - diff);
      if (diff > 0.15) b.currentTime = a.currentTime;
    }
  }
}

// blurred moving backdrop: only in Fit, only while a motion video is showing.
// Small (a tenth of the screen) and scaled up in CSS, so the blur is cheap. It
// sits in the backdrop, so on close it fades out with it.
function syncBackdrop() {
  const want = !!(mv && mv.shown && overlayOn && coverMode === "fit" && !still && !reduced);
  if (!want) { dropBackdrop(); return; }
  if (bgv) return;
  const video = newVideo();
  const cur = { video, ready: false };
  bgv = cur;
  video.addEventListener("canplay", () => {
    if (bgv !== cur || cur.ready || !mv) return;
    cur.ready = true;
    try { video.currentTime = mv.video.currentTime; } catch { /* ignore */ }
    motionPlayState();
    bgMotion.classList.add("on");
  }, { once: false });
  video.addEventListener("error", () => { if (bgv === cur) dropBackdrop(); });
  bgMotion.classList.remove("on");
  bgMotion.appendChild(video);
  video.src = mv.url;
}
function dropBackdrop() {
  if (!bgv) return;
  const old = bgv;
  bgv = null;
  bgMotion.classList.remove("on");
  try { old.video.pause(); } catch { /* ignore */ }
  if (overlayOn) setTimeout(() => freeVideo(old.video), 400);  // after the fade-out
  else freeVideo(old.video);
}

document.addEventListener("visibilitychange", motionPlayState);
addEventListener("resize", () => {
  if (overlayOn) layoutExpanded();
  if (mv || expTarget === 1) syncMotion();
  else syncCoverLive();
});
expandEl.addEventListener("pointerdown", (e) => {
  suppressClick = false;
  pressAt = { x: e.clientX, y: e.clientY };
  if (e.button !== 0 || panDrag || e.target.closest("#modeBtn, #bigCtl") || !panning()) return;
  panAnim = null;   // grabbing it mid-reset keeps it where it is
  panDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, start: curPan(), g: panGeom(), moved: false };
  try { expandEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
});
expandEl.addEventListener("pointermove", (e) => {
  const d = panDrag;
  if (!d || d.id !== e.pointerId) return;
  const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
  if (!d.moved) {
    if (Math.hypot(dx, dy) <= PAN_CLICK_PX) return;
    d.moved = true;
    expandEl.classList.add("panning");
  }
  panPos = dragPan(d.start, dx, dy, d.g, innerWidth, innerHeight);
  applyPan();
});
expandEl.addEventListener("pointerup", (e) => {
  if (!panDrag || panDrag.id !== e.pointerId) return;
  if (panDrag.moved) suppressClick = true;
  endPanDrag(true);
});
expandEl.addEventListener("pointercancel", () => endPanDrag(true));
expandEl.addEventListener("lostpointercapture", () => endPanDrag(true));
expandEl.addEventListener("dragstart", (e) => e.preventDefault());
expandEl.addEventListener("click", (e) => {
  if (e.target.closest("#modeBtn, #bigCtl")) return;
  // the end of a drag (in Fill, or a press that wandered off in Fit), not a click
  const wandered = pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > PAN_CLICK_PX;
  pressAt = null;
  if (suppressClick || wandered) { suppressClick = false; return; }
  // In Fill a double-click resets the crop, so a single click waits a moment to
  // see whether a second one follows before it collapses the cover.
  if (panning()) {
    if (e.detail >= 2) { clearTimeout(clickTimer); resetPan(); return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { if (expTarget === 1) setExpanded(false); }, CLICK_WAIT_MS);
    return;
  }
  toggleExpanded();
});
renderModeBtn();

// ---- toolbar ----
const app = window.afterglow;
const hasView = !!app && typeof app.cycleView === "function";
$("tView").hidden = !hasView;
function callApp(fn) { try { const r = fn(); if (r && typeof r.catch === "function") r.catch(() => {}); } catch { /* ignore */ } }
$("tView").addEventListener("click", (e) => { callApp(() => app.cycleView()); e.currentTarget.blur(); });
// Settings opens a small panel with this view's look (its "All settings…" link opens the window).
export const QUICK_SETTINGS = viewQuickOptions("album"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Album", groups: QUICK_SETTINGS, anchor: $("tSettings"), row: $("toolbar"), avoid: [$("controls"), $("pillRow")] });
$("tGlow").addEventListener("click", (e) => { ag.setSettings({ glow_enabled: ag.settings.glow_enabled === false }); e.currentTarget.blur(); });
$("tMotion").addEventListener("click", (e) => { ag.setSettings({ reduced_motion: ag.settings.reduced_motion !== true }); e.currentTarget.blur(); });
$("tAll").addEventListener("click", (e) => {
  const on = !(ag.monitors && ag.monitors.all_enabled === false);
  ag.setSettings({ all_monitors_enabled: !on });
  e.currentTarget.blur();
});
function setToggle(btn, on, label) {
  btn.classList.toggle("on", on);
  btn.setAttribute("aria-pressed", String(on));
  btn.title = label;
  btn.setAttribute("aria-label", label);
}
function renderToolbar() {
  setToggle($("tGlow"), ag.settings.glow_enabled !== false, ag.settings.glow_enabled !== false ? "Glow: on (click to turn off)" : "Glow: off (click to turn on)");
  setToggle($("tMotion"), ag.settings.reduced_motion === true, ag.settings.reduced_motion === true ? "Reduced motion: on (click to turn off)" : "Reduced motion: off (click to turn on)");
  const all = !(ag.monitors && ag.monitors.all_enabled === false);
  setToggle($("tAll"), all, all ? "All monitors: on (click to turn all off)" : "All monitors: off (click to turn all on)");
}

// ---- look options (options.js, card.js) ----
// Read at start and on every settings message; applied live through data-* attributes on
// <body> (album.css, card.css), CSS variables and a few cached values. Nothing reloads.
function applyOptions() {
  const next = readOptions(ag.settings, qs);
  const key = JSON.stringify(next);
  if (key === optsKey) return;
  const first = optsKey === "";
  optsKey = key;
  const prev = opts;
  opts = next;
  const look = lookOf(opts);
  for (const [k, v] of Object.entries(look.data)) if (body.dataset[k] !== v) body.dataset[k] = v;
  for (const [k, v] of Object.entries(look.vars)) rootStyle.setProperty(k, v);
  if (opts.glow === "off") { setStyle(glowsEl, "opacity", "0"); setStyle(glowsEl, "transform", ""); }
  if (first) return;   // the start-up code below does the rest
  if (prev.colors !== opts.colors) { applyColors(ag.track || {}); syncBackLayer(); }
  if (ag.track && prev.album !== opts.album) {
    setAlbumText(els.album, ag.track, opts.album);
    setAlbumText($("bigAlbum"), ag.track, opts.album);
  }
  renderControls();
  applyLyricsOpen();
  measureBar();
  needMeasure = true;
  // the cover may have moved or changed size under an open expanded view
  if (overlayOn) layoutExpanded();
}

// ---- motion (wall-clock only; no lyric-driven animation in this view) ----
const still = qs.get("still") === "1";
const mq = matchMedia("(prefers-reduced-motion: reduce)");
const reducedNow = () => qs.get("motion") === "reduced" || mq.matches || ag.settings.reduced_motion === true;
let reduced = false;
function syncReduced() {
  const r = reducedNow();
  if (r === reduced && body.classList.contains("reduced") === r) return;
  reduced = r;
  body.classList.toggle("reduced", r);
}
ag.on("settings", () => { syncReduced(); applyOptions(); renderToolbar(); syncMotion(); });
mq.addEventListener && mq.addEventListener("change", () => { syncReduced(); syncMotion(); });
syncReduced();

let springStart = -1e9;      // performance.now() of the last track change
const AUDIO_FRESH_MS = 1000;
let lastAudioAt = -1e9, pulse = 0, lastBeatSeen = false;
let level = 0.35, lastT = performance.now();
const STILL_PHASE = 0.45;

ag.on("audio", (m) => {
  lastAudioAt = performance.now();
  if (m && m.beat && !lastBeatSeen) pulse = 1;
  lastBeatSeen = !!(m && m.beat);
});

function motionFrame(now, dt) {
  // cover spring on track change (jumps to end state with ?still=1)
  let sc = 1;
  if (!still && !reduced) sc = 0.92 + 0.08 * spring(now - springStart);
  setStyle(coverEl, "transform", sc === 1 ? "" : `scale(${sc.toFixed(4)})`);

  // breathing glow (album_glow "off": not drawn at all)
  if (opts.glow === "off") return;
  let s, p = 0;
  if (still) s = STILL_PHASE;
  else {
    const fresh = now - lastAudioAt < AUDIO_FRESH_MS && ag.audio;
    const target = fresh ? Math.min(1, Math.max(0, ag.audio.level || 0)) : breath(now);
    level = smoothStep(level, target, dt, fresh ? 220 : 400);
    s = level;
    pulse = Math.max(0, pulse - dt / 320);
    p = fresh && !reduced ? pulse * pulse : 0;
  }
  const op = 0.62 + 0.38 * s;
  setStyle(glowsEl, "opacity", op.toFixed(3));
  setStyle(glowsEl, "transform", reduced ? "" : `scale(${(0.97 + 0.07 * s + 0.025 * p).toFixed(4)})`);
}
const coverEl = $("cover"), glowsEl = $("glows");

// ---- frame loop ----
// One requestAnimationFrame loop, rendering at most 60 times a second (?fps=0 lifts the cap).
const gate = frameGate();
function frame(now) {
  requestAnimationFrame(frame);
  now = now || performance.now();
  if (!gate(now)) return;
  const dt = Math.min(100, Math.max(0, now - lastT));
  lastT = now;
  motionFrame(now, dt);
  expandFrame(dt, now);
  const t = ag.track;
  if (t) {
    const pos = shownPositionMs(now);
    const sec = Math.floor(pos / 1000);
    if (sec !== lastSec) { lastSec = sec; els.elapsed.textContent = fmt(pos); }
    const tot = t.duration_ms ? fmt(t.duration_ms) : "--:--";
    if (tot !== lastTotal) { lastTotal = tot; els.total.textContent = tot; }
    const f = t.duration_ms ? Math.min(pos / t.duration_ms, 1) : 0;
    if (!barW && typeof ResizeObserver !== "function") measureBar();
    // redraw the bar only when it moves by a visible amount (a quarter pixel)
    if (Math.abs(f - lastFill) * (barW || 1000) > 0.25 || (drag.active && f !== lastFill)) {
      lastFill = f;
      setStyle(els.fill, "transform", `scaleX(${f.toFixed(5)})`);
      const x = f * barW;
      setStyle(els.thumb, "transform", `translate3d(${x.toFixed(1)}px,0,0)`);
      setStyle(els.tip, "transform", `translate3d(${x.toFixed(1)}px,0,0)`);
    }
    if (drag.active) { const tip = fmt(pos); if (els.tip.textContent !== tip) els.tip.textContent = tip; }
    lyricsFrame(ag.positionMs(), dt);
  }
}

ag.on("track", () => { showTrack(ag.track); updatePaused(); });
ag.on("playback", () => {
  updatePaused();
  renderControls();
  motionPlayState();
  // a playback message that confirms a requested seek lets the bar follow the player again
});
ag.on("lyrics", () => updateLyrics(false));
ag.on("monitors", renderToolbar);

// idle: controls, pills and toolbar fade out together with the cursor
addEventListener("afterglow:idle", (e) => body.classList.toggle("ui-idle", !!(e.detail && e.detail.idle)));

addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
  // Esc = a click on the expanded cover (collapse, or reverse a collapse still moving);
  // handled only while the overlay is up, so the desktop app can use Esc otherwise
  else if (e.key === "Escape") { if (toggleExpanded()) e.preventDefault(); }
  else if ((e.key === "f" || e.key === "F") && expTarget === 1 && !e.repeat) setCoverMode(coverMode === "fill" ? "fit" : "fill");
  else if (e.key === " " || e.code === "Space") {
    e.preventDefault();
    if (!e.repeat && canDo("play_pause")) ag.control("play_pause");
  } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && canDo("seek") && ag.track) {
    e.preventDefault();
    const dur = ag.track.duration_ms || Infinity;
    const to = clamp((pendingSeek ? shownPositionMs(performance.now()) : ag.positionMs()) + (e.key === "ArrowRight" ? 5000 : -5000), 0, dur);
    if (ag.control("seek", to)) pendingSeek = { ms: Math.round(to), at: performance.now(), playing: !!(ag.playback && ag.playback.playing) };
  }
});
addEventListener("keyup", (e) => { if (e.key === " " || e.code === "Space") e.preventDefault(); });

applyOptions();
applyColors({});
applyLyricsOpen();
renderToolbar();
renderControls();
measureBar();
requestAnimationFrame(frame);

// ---- background behind the view (settings.album_background: black, art or color) ----
// Like mountBackdrop (shared/backdrop.js), but the album colours follow album_colors: with a
// fixed colour theme the soft colour fields use the theme too.
const bdStill = qs.has("still") && qs.get("still") !== "0";
const bdUrlMode = ALBUM_BACKGROUNDS.includes(qs.get("bg")) ? qs.get("bg") : null;
const backLayer = createBackdrop({ still: bdStill });
function syncBackLayer() {
  const t = ag.track, theme = themePalette(opts.colors);
  const track = t && theme ? { ...t, color: theme[0], palette: theme } : t;
  backLayer.update({ mode: bdUrlMode || backgroundMode(ag.settings, "album"), track, reduced: reducedNow(),
    settings: ag.settings, playing: !(ag.playback && ag.playback.playing === false) });
}
ag.on("settings", syncBackLayer);
ag.on("track", syncBackLayer);
mq.addEventListener && mq.addEventListener("change", syncBackLayer);
syncBackLayer();
