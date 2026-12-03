import { autoHideCursor } from "../../shared/cursor.js";
import { AfterglowClient } from "../../shared/client.js";
import { spring, breath, smoothStep } from "./motion.js";
import { splitTitle } from "./title.js";
import { chooseArt, coverGeometry, normMode, ASPECT } from "./motionart.js";
import { frameGate } from "../../shared/framecap.js";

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

const ag = new AfterglowClient();
const els = {
  artA: $("artA"), artB: $("artB"), artPh: $("artPh"),
  title: $("title"), artist: $("artist"), info: $("info"), fill: $("fill"),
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
let shownArt;              // art_url currently displayed (null = placeholder)
let shownPal = "";
let glowFront = $("glowA"), glowBack = $("glowB");
let artFront = null;       // front <img>, or null while the placeholder shows
let artBack = els.artA;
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

function applyColors(t) {
  const p = palOf(t);
  const key = p.join();
  if (key === shownPal) return;
  shownPal = key;
  rootStyle.setProperty("--c1", p[0]);
  rootStyle.setProperty("--c2", p[1]);
  rootStyle.setProperty("--c3", p[2]);
  rootStyle.setProperty("--accent", p[0]);
  glowBack.style.background = glowBg(p);
  glowBack.classList.add("on");
  glowFront.classList.remove("on");
  [glowFront, glowBack] = [glowBack, glowFront];
}

function setArt(url) {
  if (url === shownArt) return;
  shownArt = url;
  syncBigArt();
  if (!url) {
    if (artFront) artFront.classList.remove("on");
    artFront = null;
    els.artPh.classList.add("on");
    return;
  }
  const img = artBack;
  const show = () => {
    if (shownArt !== url || img.getAttribute("src") !== url) return;
    img.classList.add("on");
    if (artFront && artFront !== img) artFront.classList.remove("on");
    els.artPh.classList.remove("on");
    artFront = img;
    artBack = img === els.artA ? els.artB : els.artA;
  };
  img.classList.remove("on");
  img.onload = show;
  img.onerror = () => {};
  img.src = url;
  if (img.complete && img.naturalWidth) show();
}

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
function setBigText(t) { fillTitle($("bigTitle"), $("bigArtist"), t); }
function setText(t) {
  fillTitle(els.title, els.artist, t);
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
  } else {
    // same song, details corrected: update in place, nothing restarts
    if (!els.info.classList.contains("swap")) setText(t);
    applyColors(t);
    setArt(t.art_url || null);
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
  row.hidden = !c || !shown || !ag.track;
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
  if (!seekable && dragging) endDrag(false);
}

$("controls").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn || btn.hidden) return;
  ag.control(btn.dataset.act);
  btn.blur();
});

// ---- seeking on the progress bar ----
let dragging = false, dragFrac = 0, pendingSeek = null, dragPointer = -1;
let barW = 0;
const measureBar = () => { barW = els.bar.clientWidth; lastFill = -1; };
if (typeof ResizeObserver === "function") new ResizeObserver(measureBar).observe(els.bar);
addEventListener("resize", measureBar);

function fracFromEvent(e) {
  const r = els.bar.getBoundingClientRect();
  return r.width ? clamp((e.clientX - r.left) / r.width, 0, 1) : 0;
}
function endDrag(commit) {
  if (!dragging) return;
  dragging = false;
  els.progress.classList.remove("dragging");
  const dur = ag.track && ag.track.duration_ms;
  if (commit && dur && canDo("seek")) {
    const ms = Math.round(dragFrac * dur);
    if (ag.control("seek", ms)) pendingSeek = { ms, at: performance.now(), playing: !!(ag.playback && ag.playback.playing) };
  }
  lastSec = -1;
}
els.barHit.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !els.progress.classList.contains("seekable")) return;
  dragging = true;
  dragPointer = e.pointerId;
  dragFrac = fracFromEvent(e);
  measureBar();
  els.progress.classList.add("dragging");
  try { els.barHit.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  e.preventDefault();
});
els.barHit.addEventListener("pointermove", (e) => { if (dragging && e.pointerId === dragPointer) dragFrac = fracFromEvent(e); });
els.barHit.addEventListener("pointerup", (e) => {
  if (!dragging || e.pointerId !== dragPointer) return;
  dragFrac = fracFromEvent(e);
  endDrag(true);
});
els.barHit.addEventListener("pointercancel", () => endDrag(false));
els.barHit.addEventListener("lostpointercapture", () => { if (dragging) endDrag(false); });

// position shown on the bar: the drag, a just-requested seek, or the live position
function shownPositionMs(now) {
  const dur = ag.track && ag.track.duration_ms;
  if (dragging) return dragFrac * (dur || 0);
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
let lyricsOpen = lyricsParam || store.get(LYR_KEY) === "1";
function applyLyricsOpen() {
  body.classList.toggle("lyr-open", lyricsOpen);
  const pill = $("lyrPill");
  pill.classList.toggle("on", lyricsOpen);
  pill.setAttribute("aria-pressed", String(lyricsOpen));
  pill.title = lyricsOpen ? "Hide lyrics" : "Show lyrics";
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
  if (!lyricsOpen) return;
  const l = ag.lyrics;
  const t = ag.track;
  const ok = !!(l && t && l.track_id === t.id);
  let mode = "", text = "", note = "";
  let ls = [];
  if (ok && l.status === "synced" && Array.isArray(l.lines) && l.lines.length) { mode = "synced"; ls = l.lines; }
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
  const ms = Math.max(0, ln.start_ms - ag.lyricsOffsetMs);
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
  if (!lyricsOpen) return;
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
  const lp = pos + ag.lyricsOffsetMs;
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
//   "fit"  (default, unchanged from before): the whole cover at the largest
//          size that fits, over a blurred copy of the art.
//   "fill" (opt-in): the art covers the screen edge to edge (cropped, biased a
//          little upward on landscape).
// Each layer (still, video) is laid out at its Fill size (covering the
// window) and scaled down for Fit, so switching is a transform-only spring:
// no layout, no video restart.
let expTarget = 0, expP = 0, expV = 0, coverRect = null;
let modeTarget = 0, modeP = 0, modeV = 0;        // 0 = fit, 1 = fill
const expandEl = $("expand"), bigArt = $("bigArt"), modeBtn = $("modeBtn"), bigCtl = $("bigCtl");
const MODE_KEY = "afterglow.album.cover." + monitorKey();
let coverMode = normMode(store.get(MODE_KEY));
modeTarget = modeP = coverMode === "fill" ? 1 : 0;

let gStill = null;   // coverGeometry for the still cover (square)
let gVid = null;     // and for the motion video, when there is one
function layoutLayer(el, aspect) {
  const g = coverGeometry(aspect, innerWidth, innerHeight);
  el.style.width = `${g.w.toFixed(1)}px`;
  el.style.height = `${g.h.toFixed(1)}px`;
  el.style.marginLeft = `${(-g.w / 2).toFixed(1)}px`;
  el.style.marginTop = `${(-g.h / 2).toFixed(1)}px`;
  // the shadow is drawn before the scale: keep it the size it was in Fit
  el.style.setProperty("--sk", (1 / g.fitScale).toFixed(4));
  return g;
}
function layoutExpanded() {
  gStill = layoutLayer(bigArt, ASPECT.still);
  if (mv) {
    gVid = layoutLayer(bigMotion, mvAspect(mv));
    expandEl.classList.toggle("motion-cover", mv.shown && !videoCoversStill());
  }
}
const mvAspect = (m) => (m.video.videoWidth && m.video.videoHeight ? m.video.videoWidth / m.video.videoHeight : m.aspect);
// in Fit the video box contains the still box (else the still fades out under it)
const videoCoversStill = () => !!(gVid && gStill) &&
  gVid.w * gVid.fitScale >= gStill.w * gStill.fitScale - 1 && gVid.h * gVid.fitScale >= gStill.h * gStill.fitScale - 1;

function syncBigArt() {
  const url = shownArt || null;
  for (const [wrap, img] of [[bigArt, $("bigArtImg")], [$("bigBg"), $("bigBgImg")]]) {
    if (url) { if (img.getAttribute("src") !== url) img.src = url; wrap.classList.add("has"); }
    else { wrap.classList.remove("has"); img.removeAttribute("src"); }
  }
}

// the progress bar and player controls move into the expanded view while it is open
let ctlHolder = null;
function moveControls(intoExpanded) {
  const prog = els.progress, row = $("controls");
  if (intoExpanded && !ctlHolder) {
    const top = prog.offsetTop - parseFloat(getComputedStyle(prog).marginTop || "0");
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

function setExpanded(on) {
  if (on && !ag.track) return;
  const v = on ? 1 : 0;
  if (v === expTarget) return;
  expTarget = v;
  if (on) {
    const r = $("coverWrap").getBoundingClientRect();
    coverRect = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
    moveControls(true);
    syncBigArt();
    layoutExpanded();
    expandEl.classList.remove("closing");
    expandEl.classList.add("open");
    expandEl.setAttribute("aria-hidden", "false");
    if (still || reduced) { expP = 1; expV = 0; }
    syncMotion();
  } else {
    expandEl.setAttribute("aria-hidden", "true");
    moveControls(false);
    syncMotion();
    if (still || reduced) { expP = 0; expV = 0; expandEl.classList.remove("open"); setStyle(bigArt, "transform", ""); }
    else expandEl.classList.add("closing");
  }
}
// spring (stiffness 300, damping 20, mass 1) integrated in small steps
function stepSpring(p, v, target, dt) {
  let left = Math.min(dt, 64) / 1000;
  while (left > 0) {
    const h = Math.min(left, 0.004);
    v += (300 * (target - p) - 20 * v) * h;
    p += v * h;
    left -= h;
  }
  return [p, v];
}
function expandFrame(dt, now) {
  if (!expandEl.classList.contains("open")) return;
  if (!(still || reduced)) {
    [expP, expV] = stepSpring(expP, expV, expTarget, dt);
    [modeP, modeV] = stepSpring(modeP, modeV, modeTarget, dt);
    if (expTarget === 0 && Math.abs(expP) < 0.004 && Math.abs(expV) < 0.05) {
      expP = 0; expV = 0;
      expandEl.classList.remove("open", "closing");
      setStyle(bigArt, "transform", "");
      return;
    }
  } else { expP = expTarget; modeP = modeTarget; modeV = 0; }
  motionArtFrame(now);
  if (!coverRect || !gStill) return;
  const W = innerWidth, H = innerHeight;
  // still cover: from the collapsed cover's rect to the Fit or Fill placement
  const m = gStill.fitScale + (1 - gStill.fitScale) * modeP;
  const s0 = coverRect.w / gStill.w;
  const sc = s0 + (m - s0) * expP;
  const dx = (coverRect.x - W / 2) * (1 - expP) + gStill.offX * modeP * expP;
  const dy = (coverRect.y - H / 2) * (1 - expP) + gStill.offY * modeP * expP;
  setStyle(bigArt, "transform", `translate3d(${dx.toFixed(1)}px,${dy.toFixed(1)}px,0) scale(${sc.toFixed(4)})`);
  const rad = Math.max(0, (0.03 * Math.min(W, H)) / sc) * (1 - clamp(expP, 0, 1));
  setStyle(bigArt, "borderRadius", `${rad.toFixed(1)}px`);
  // motion video: appears once the cover has landed, so it follows the mode only
  if (mv && gVid) {
    const mvS = gVid.fitScale + (1 - gVid.fitScale) * modeP;
    setStyle(bigMotion, "transform", `translate3d(${(gVid.offX * modeP).toFixed(1)}px,${(gVid.offY * modeP).toFixed(1)}px,0) scale(${mvS.toFixed(4)})`);
  }
}
$("cover").addEventListener("click", () => setExpanded(true));

// ---- motion artwork (optional, unofficial; see README) ----
// While the cover is expanded and the track has a motion video, a muted
// looping <video> (the source closest to this window's shape) fades in over
// the still cover once it can play through. In Fit a second, small, blurred
// copy kept in sync fills the space around it. Paused while the page is
// hidden or the song is paused; removed on track change, error, collapse, or
// when the setting turns off. Reduced motion: never played (and no badge).
const bigMotion = $("bigMotion"), motionBadge = $("motionBadge"), bgMotion = $("bigBgMotion");
let mv = null;                   // { url, trackId, variant, aspect, video, ready, shown }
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
  gVid = null;
  expandEl.classList.remove("motion-cover");
  bigMotion.classList.remove("on");
  bigMotion.classList.add("closing");
  try { old.video.pause(); } catch { /* ignore */ }
  setTimeout(() => {  // after the fade-out
    freeVideo(old.video);
    if (!mv) bigMotion.classList.remove("closing");
  }, 250);
}
function syncMotion() {
  const want = wantedMotion();
  motionBadge.hidden = !want;
  if (!want || expTarget !== 1) { dropMotion(); return; }
  // same song, same video: keep playing; a new song starts over from the still cover
  if (mv && mv.url === want.url && mv.trackId === ag.track.id) {
    layoutExpanded();
    motionPlayState();
    syncBackdrop();
    return;
  }
  dropMotion();
  const video = newVideo();
  video.autoplay = true;
  const cur = { url: want.url, trackId: ag.track.id, variant: want.variant, aspect: want.aspect, video, ready: false, shown: false };
  mv = cur;
  video.addEventListener("loadedmetadata", () => { if (mv === cur) layoutExpanded(); });
  video.addEventListener("canplaythrough", () => { if (mv === cur) { cur.ready = true; motionPlayState(); } });
  video.addEventListener("error", () => {
    if (mv !== cur) return;
    motionFailed.add(cur.url);
    dropMotion();
    motionBadge.hidden = true;
  });
  bigMotion.classList.remove("closing", "on");
  bigMotion.appendChild(video);
  video.src = want.url;
  layoutExpanded();
  motionPlayState();
}
const motionRunning = () => !document.hidden && !!(ag.playback && ag.playback.playing);
function motionPlayState() {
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
  if (mv && !mv.shown && mv.ready && expTarget === 1 && Math.abs(expP - 1) <= 0.02) {
    mv.shown = true;
    bigMotion.classList.add("on");
    expandEl.classList.toggle("motion-cover", !videoCoversStill());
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
// Small (a tenth of the screen) and scaled up in CSS, so the blur is cheap.
function syncBackdrop() {
  const want = !!(mv && mv.shown && expTarget === 1 && coverMode === "fit" && !still && !reduced);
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
  setTimeout(() => freeVideo(old.video), 400);  // after the fade-out
}

document.addEventListener("visibilitychange", motionPlayState);
addEventListener("resize", () => {
  if (expTarget === 1) layoutExpanded();
  if (mv || expTarget === 1) syncMotion();
});
expandEl.addEventListener("click", (e) => {
  if (e.target.closest("#modeBtn, #bigCtl")) return;
  setExpanded(false);
});
renderModeBtn();

// ---- toolbar ----
const app = window.afterglow;
const hasView = !!app && typeof app.cycleView === "function";
const hasSettings = !!app && typeof app.openSettings === "function";
$("tView").hidden = !hasView;
$("tSettings").hidden = !hasSettings;
function callApp(fn) { try { const r = fn(); if (r && typeof r.catch === "function") r.catch(() => {}); } catch { /* ignore */ } }
$("tView").addEventListener("click", (e) => { callApp(() => app.cycleView()); e.currentTarget.blur(); });
$("tSettings").addEventListener("click", (e) => { callApp(() => app.openSettings()); e.currentTarget.blur(); });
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
ag.on("settings", () => { syncReduced(); renderToolbar(); syncMotion(); });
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

  // breathing glow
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
    if (Math.abs(f - lastFill) * (barW || 1000) > 0.25 || (dragging && f !== lastFill)) {
      lastFill = f;
      setStyle(els.fill, "transform", `scaleX(${f.toFixed(5)})`);
      const x = f * barW;
      setStyle(els.thumb, "transform", `translate3d(${x.toFixed(1)}px,0,0)`);
      setStyle(els.tip, "transform", `translate3d(${x.toFixed(1)}px,0,0)`);
    }
    if (dragging) { const tip = fmt(pos); if (els.tip.textContent !== tip) els.tip.textContent = tip; }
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
  else if (e.key === "Escape") setExpanded(false);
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

applyColors({});
applyLyricsOpen();
renderToolbar();
renderControls();
measureBar();
requestAnimationFrame(frame);
