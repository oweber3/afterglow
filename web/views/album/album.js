import { autoHideCursor } from "../../shared/cursor.js";
import { AfterglowClient } from "../../shared/client.js";
import { spring, breath, smoothStep } from "./motion.js";

autoHideCursor();

const $ = (id) => document.getElementById(id);
const rootStyle = document.documentElement.style;
const body = document.body;
const lyricsOn = new URLSearchParams(location.search).get("lyrics") === "1";
if (lyricsOn) body.classList.add("lyr-on");

const ag = new AfterglowClient();
const els = {
  artA: $("artA"), artB: $("artB"), artPh: $("artPh"),
  title: $("title"), artist: $("artist"), info: $("info"), fill: $("fill"),
  elapsed: $("elapsed"), total: $("total"), lyr: $("lyr"), scroll: $("lyrScroll"),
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

function applyColors(t) {
  const p = palOf(t);
  const key = p.join();
  if (key === shownPal) return;
  shownPal = key;
  rootStyle.setProperty("--c1", p[0]);
  rootStyle.setProperty("--c2", p[1]);
  rootStyle.setProperty("--c3", p[2]);
  glowBack.style.background = glowBg(p);
  glowBack.classList.add("on");
  glowFront.classList.remove("on");
  [glowFront, glowBack] = [glowBack, glowFront];
}

function setArt(url) {
  if (url === shownArt) return;
  shownArt = url;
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

function setText(t) {
  els.title.textContent = t.title || "";
  els.artist.textContent = t.artist || "";
}

function showTrack(t) {
  if (!t) {
    body.classList.add("idle");
    body.classList.remove("paused");
    shownId = null;
    return;
  }
  body.classList.remove("idle");
  if (t.id !== shownId) {
    const first = shownId === null && !body.dataset.seen;
    body.dataset.seen = "1";
    shownId = t.id;
    springStart = performance.now();
    lastSec = -1; lastTotal = ""; lastFill = -1;
    applyColors(t);
    setArt(t.art_url || null);
    clearTimeout(swapTimer);
    if (first) setText(t);
    else {
      els.info.classList.add("swap");
      swapTimer = setTimeout(() => { if (ag.track) setText(ag.track); els.info.classList.remove("swap"); }, 300);
    }
    updateLyrics(true);
  } else {
    // same song, details corrected: update in place, nothing restarts
    if (!els.info.classList.contains("swap")) setText(t);
    applyColors(t);
    setArt(t.art_url || null);
  }
}

function updatePaused() {
  const pb = ag.playback;
  body.classList.toggle("paused", !!ag.track && !(pb && pb.playing));
}

// ---- plain lyrics fallback (?lyrics=1) ----
let lyrText = "", lyrKey = "";
function updateLyrics(force) {
  if (!lyricsOn) return;
  const l = ag.lyrics;
  const ok = !!(l && ag.track && l.track_id === ag.track.id);
  let text = "";
  if (ok) {
    if (l.status === "plain" && l.plain) text = l.plain;
    else if (l.status === "synced") text = (l.lines || []).map((x) => x.text).join("\n");
  }
  const key = (ok ? l.track_id : "") + "|" + text.length;
  if (!force && key === lyrKey) return;
  lyrKey = key;
  lyrText = text;
  els.scroll.textContent = text;
  els.lyr.classList.toggle("has", !!text);
  els.scroll.style.transform = "translate3d(0,0,0)";
}

function lyricsFrame(pos) {
  if (!lyricsOn || !lyrText) return;
  const box = els.lyr.clientHeight, h = els.scroll.offsetHeight;
  const dur = ag.track && ag.track.duration_ms;
  const frac = Math.min(pos / (dur || 240000), 1);
  // slow scroll spread over the whole song; short text stays put
  const startY = box * 0.12, endY = Math.min(startY, box * 0.88 - h);
  const y = startY + (endY - startY) * frac;
  els.scroll.style.transform = `translate3d(0,${y.toFixed(1)}px,0)`;
}

// ---- motion (wall-clock only; no lyric-driven animation in this view) ----
const qs = new URLSearchParams(location.search);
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
ag.on("settings", syncReduced);
mq.addEventListener && mq.addEventListener("change", syncReduced);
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

function motionFrame(now) {
  const dt = Math.min(100, Math.max(0, now - lastT));
  lastT = now;
  // cover spring on track change (jumps to end state with ?still=1)
  let sc = 1;
  if (!still && !reduced) sc = 0.92 + 0.08 * spring(now - springStart);
  coverEl.style.transform = sc === 1 ? "" : `scale(${sc.toFixed(4)})`;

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
  glowsEl.style.opacity = op.toFixed(3);
  glowsEl.style.transform = reduced ? "" : `scale(${(0.97 + 0.07 * s + 0.025 * p).toFixed(4)})`;
}
const coverEl = $("cover"), glowsEl = $("glows");

// ---- frame loop ----
function frame(now) {
  motionFrame(now || performance.now());
  const t = ag.track;
  if (t) {
    const pos = ag.positionMs();
    const sec = Math.floor(pos / 1000);
    if (sec !== lastSec) { lastSec = sec; els.elapsed.textContent = fmt(pos); }
    const tot = t.duration_ms ? fmt(t.duration_ms) : "--:--";
    if (tot !== lastTotal) { lastTotal = tot; els.total.textContent = tot; }
    const f = t.duration_ms ? Math.min(pos / t.duration_ms, 1) : 0;
    if (Math.abs(f - lastFill) > 0.0001) { lastFill = f; els.fill.style.transform = `scaleX(${f.toFixed(5)})`; }
    lyricsFrame(pos);
  }
  requestAnimationFrame(frame);
}

ag.on("track", () => { showTrack(ag.track); updatePaused(); });
ag.on("playback", updatePaused);
ag.on("lyrics", () => updateLyrics(false));

addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});

applyColors({});
requestAnimationFrame(frame);
