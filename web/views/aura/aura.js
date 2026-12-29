// Aura: big, soft colour fields from the album art drift and breathe with the music behind calm,
// readable lyrics: the current line large in the middle, the lines before and after it small
// and faded, the word being sung picked out with a soft glow in the album's colour.
import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { wordTimings } from "../../shared/timing.js";
import { timedLines } from "../../shared/lyricstatus.js";
import { frameGate, createGate, quietCap, frameCap, followQuality } from "../../shared/framecap.js";
import { effectScale, renderQuality } from "../../shared/quality.js";
import { textScale, accentFor, lyricsFont, lyricsAlign } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { auraOptions } from "./options.js";
import { createField, colorsFromImage, fieldColors, tone, baseColor, idleBreath } from "./field.js";
import { stackAt, slotsFor, stackPlacement, SLOT_LOOK, approach, wordStates, wordLook, fadeToward, WORD_FADE_MS, GLOW_FADE_MS, QUICK_FADE_MS } from "./stack.js";
import { createCard, songFraction, posterNote, trackGrainHole, recordAngle } from "./card.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("aura"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Aura", groups: QUICK_SETTINGS, bar: mountControlBar(ag, { avoidTop: ["#card"] }) });

const params = new URLSearchParams(location.search);
const STILL = params.get("still") === "1";
const LYRIC_VMIN = 9;  // the current line's size in vmin at text size 100% (aura.css --lyric-size)
const LYRIC_MIDDLE = 0.54;   // where the stack is centred, from the top (aura.css: .line { top: 54% })
const EDGE = 2;              // vmin kept clear of the top and bottom of the screen by the stack
const T_STILL = 23; // drift seconds of the frozen picture under ?still=1
const root = document.documentElement;
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) root.classList.add("still");
const reduced = () =>
  params.get("motion") === "reduced" || !!(ag.settings && ag.settings.reduced_motion) || !!(mq && mq.matches);

const stackEl = document.getElementById("stack");
const restEl = document.getElementById("rest");
const poster = document.getElementById("poster");
const posterTitle = document.getElementById("poster-title");
const posterArtist = document.getElementById("poster-artist");
const posterNoteEl = document.getElementById("poster-note");
const card = createCard(document);
const grainHole = trackGrainHole(document, window);
const field = createField(document.getElementById("field"));

// ---- options ----
let opt = auraOptions(ag.settings, location.search);
let fieldScale = 1;
let ts = 1;
let fontWanted = "view";
const artEl = document.getElementById("card-art");
let artSteps = false;   // Balanced: the loop turns the record, so it turns 30 times a second
let artMs = 0;          // how long it has been turning
const rows = new Map(); // line key -> {el, words: [{el, state}], y, s, o, h, slot}
const remeasure = () => { for (const r of rows.values()) r.h = 0; };
function applySettings() {
  opt = auraOptions(ag.settings, location.search);
  fieldScale = effectScale(renderQuality(ag.settings));
  // Quality: Balanced draws ambient motion at 30 fps. A CSS animation runs at the screen's rate
  // whatever the frame cap says, so the record is turned here then (recordAngle keeps its speed).
  const steps = renderQuality(ag.settings) === "balanced";
  if (steps !== artSteps) {
    artSteps = steps;
    root.classList.toggle("art-steps", steps);
    artMs = 0;
    artEl.style.rotate = "";
  }
  const v = textScale(ag.settings, "aura");
  if (v !== ts) { ts = v; root.style.setProperty("--ts", String(ts)); remeasure(); }
  const left = lyricsAlign(ag.settings) === "left";
  if (left !== root.classList.contains("left")) { root.classList.toggle("left", left); remeasure(); }
  root.classList.toggle("reduced", reduced());
  // lyrics_font: load the font first, then switch and measure again in the same frame (no jump)
  const f = lyricsFont(ag.settings);
  if (f !== fontWanted) {
    fontWanted = f;
    loadLyricsFont(document.fonts, f).then(() => {
      if (fontWanted !== f) return;
      applyLyricsFontVars(f, root.style);
      remeasure();
    });
  }
  colorsDirty = true;
}
ag.on("settings", applySettings);
if (mq && mq.addEventListener) mq.addEventListener("change", applySettings);
if (document.fonts) document.fonts.addEventListener("loadingdone", remeasure);
window.addEventListener("resize", () => {
  remeasure();
  fieldScale = effectScale(renderQuality(ag.settings));
});

// ---- colours: the art's own colours, else the palette; a fixed accent colour wins ----
let artColors = [];
let artFor = null;          // art_url the colours belong to
let colorsDirty = true;
let lastAccent = "";
function loadArt(track) {
  const url = track && track.art_url ? track.art_url : null;
  if (url === artFor) return;
  artFor = url;
  artColors = [];
  colorsDirty = true;
  if (!url) return;
  const img = new Image();
  img.onload = () => { if (artFor === url) { artColors = colorsFromImage(img); colorsDirty = true; } };
  img.src = url;
}
ag.on("track", () => { loadArt(ag.track); colorsDirty = true; });
let firstColors = true;
function syncColors() {
  const acc = accentFor(ag.track, ag.settings);
  const color = acc.color || "#f08a5d";
  if (color !== lastAccent) { lastAccent = color; root.style.setProperty("--accent", color); }
  if (!colorsDirty) return;
  colorsDirty = false;
  const fixed = !!(ag.settings && typeof ag.settings.accent_color === "string" && ag.settings.accent_color.startsWith("#"));
  const list = fieldColors(fixed ? [] : artColors, acc.palette || (acc.color ? [acc.color] : []));
  field.setColors(list.map((c) => tone(c, opt.tone)), baseColor(list[0]), firstColors || STILL);
  firstColors = false;
}

// ---- film grain, made once ----
(function grain() {
  const c = document.createElement("canvas");
  c.width = c.height = 160;
  const x = c.getContext("2d");
  const img = x.createImageData(160, 160);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  document.getElementById("grain").style.backgroundImage = `url(${c.toDataURL()})`;
})();

// ---- music level: follows ag.audio when it is fresh, else a slow idle breath ----
let level = 0, beat = 0, lastAudioAt = -1e9;
ag.on("audio", () => { lastAudioAt = performance.now(); if (ag.audio && ag.audio.beat) beat = 1; });
function breathAt(now, dt, playing) {
  const fresh = now - lastAudioAt < 500 && ag.audio;
  const target = fresh ? Math.min(1, Math.max(0, ag.audio.level || 0)) : playing ? idleBreath(now) * 0.6 : 0.25;
  level = approach(level, target, dt, target > level ? 140 : 650);   // quick swell, slow release
  beat = approach(beat, 0, dt, 260);
  return Math.min(1, level * 0.85 + beat * 0.25);
}

// ---- lyric rows ----
function makeRow(key, line) {
  const el = document.createElement("div");
  el.className = "line";
  const words = wordTimings(line);
  const spans = words.map((w, i) => {
    const s = document.createElement("span");
    s.className = w.adlib ? "w adlib" : "w";
    // two invisible copies under the letters carry the word's shadow and glow (aura.css)
    for (const cls of ["sh", "gl"]) {
      const c = document.createElement("span");
      c.className = cls;
      c.setAttribute("aria-hidden", "true");
      c.textContent = w.text;
      s.appendChild(c);
    }
    s.appendChild(document.createTextNode(w.text));
    el.appendChild(s);
    if (i < words.length - 1) el.appendChild(document.createTextNode(" "));
    return { el: s, gl: s.children[1], state: "", wo: 1, go: 0, ws: "", gs: "", done: false };
  });
  stackEl.appendChild(el);
  return { key, el, timings: words, words: spans, y: 0, s: 1, o: 0, h: 0, slot: null, st: "", op: "", cur: false };
}
function rowFor(key, line) {
  let r = rows.get(key);
  if (!r) { r = makeRow(key, line); rows.set(key, r); }
  return r;
}

function drawStack(track, lines, pos, dt, red, still) {
  const st = stackAt(lines, pos);
  const slots = slotsFor(lines, st);
  const used = new Set();
  const heights = {};
  const vmin = Math.min(innerWidth, innerHeight) / 100;
  for (const [idx, slot] of slots) {
    const r = rowFor(`${track.id}|${idx}`, lines[idx]);
    used.add(r.key);
    if (!r.h) r.h = r.el.offsetHeight || 1;
    heights[slot] = r.h;
    if (r.slot === null) {
      // new row: starts in its own slot, faded out (it glides into place from there)
      r.slot = slot; r.s = SLOT_LOOK[slot].s; r.o = 0; r.y = NaN;
    }
    r.slot = slot;
  }
  const lineRow = 1.16 * LYRIC_VMIN * vmin * ts;
  // A very long line wraps taller than the window: the stack shrinks (offsets and sizes together)
  // until it fits the room above and below its middle, so no word is ever drawn off the screen.
  const middle = LYRIC_MIDDLE * innerHeight;
  const { y, fit } = stackPlacement(heights, 3.2 * vmin * ts, lineRow, middle - EDGE * vmin, innerHeight - middle - EDGE * vmin);
  const tau = red ? 0 : 520;
  for (const [key, r] of rows) {
    const gone = !used.has(key);
    const slot = gone ? (r.slot < 0 ? -2 : r.slot > 0 ? 2 : -2) : r.slot;
    const look = SLOT_LOOK[slot];
    const ty = gone ? r.y : y[slot] * fit;
    if (!Number.isFinite(r.y)) r.y = ty;
    r.y = approach(r.y, ty, dt, tau);
    r.s = approach(r.s, look.s * fit, dt, tau);
    r.o = approach(r.o, gone ? 0 : look.o, dt, still ? 0 : red ? 140 : gone ? 260 : 420);  // a still: no fades
    if (gone && r.o < 0.01) { r.el.remove(); rows.delete(key); continue; }
    const cur = !gone && slot === 0;
    if (cur !== r.cur) { r.cur = cur; r.el.classList.toggle("cur", cur); }
    if (cur) {
      const states = wordStates(r.timings, pos);
      r.words.forEach((w, i) => { if (w.state !== states[i]) { w.el.classList.remove(w.state || "x"); w.el.classList.add(states[i]); w.state = states[i]; } });
    }
    fadeWords(r, dt, red || still);
    const left = root.classList.contains("left");
    const tf = `translate(${left ? "0" : "-50%"},-50%) translate3d(0,${r.y.toFixed(1)}px,0) scale(${r.s.toFixed(4)})`;
    const op = r.o.toFixed(3);
    if (tf !== r.st) { r.el.style.transform = tf; r.st = tf; }
    if (op !== r.op) { r.el.style.opacity = op; r.op = op; }
  }
  return st;
}
// Quality: Balanced. The words' fades are CSS transitions, which run at the screen's rate whatever
// the frame cap says; with a word lit every moment of a song they kept the page drawing about 50
// times a second. So at Balanced (html.art-steps turns the transitions off) the loop fades them, at
// its 30 fps, by the same targets and lengths, writing a word's opacity (and its glow's) only when
// the value it would draw changes, and not at all once it has landed: a settled word costs nothing.
// aura.css keeps a layer under the current line's words for those writes, so they are blended by
// the compositor instead of painting the word's blurred shadows again every frame. At Full the
// inline values are cleared once and the transitions take over.
function fadeWords(r, dt, quick) {
  for (const w of r.words) {
    const look = wordLook(w.state, r.cur);
    if (!artSteps) {
      if (w.ws) { w.el.style.opacity = ""; w.ws = ""; }
      if (w.gs) { w.gl.style.opacity = ""; w.gs = ""; }
      w.wo = look.w; w.go = look.g;   // where a switch to Balanced starts from
      w.done = false;
      continue;
    }
    if (w.done && w.wo === look.w && w.go === look.g) continue;   // landed on its target: nothing to draw
    w.wo = fadeToward(w.wo, look.w, dt, quick ? QUICK_FADE_MS : WORD_FADE_MS);
    w.go = fadeToward(w.go, look.g, dt, quick ? QUICK_FADE_MS : GLOW_FADE_MS);
    const ws = w.wo.toFixed(3), gs = w.go.toFixed(3);
    if (ws !== w.ws) { w.el.style.opacity = ws; w.ws = ws; }
    if (gs !== w.gs) { w.gl.style.opacity = gs; w.gs = gs; }
    w.done = w.wo === look.w && w.go === look.g;
  }
}
function clearStack() {
  for (const r of rows.values()) r.el.remove();
  rows.clear();
}

let restOn = false, posterOn = false, posterKey = "", posterNoteText = "";
function setRest(on) { if (on !== restOn) { restOn = on; restEl.classList.toggle("on", on); } }
// The poster: the song when it has no lyric to read, and with nothing playing just its note, so the
// screen is never blank ("Nothing playing", "Waiting for Afterglow…").
function setPoster(track, on, note = "") {
  const k = track ? (track.title || "") + "\n" + (track.artist || "") : "";
  if (on && k !== posterKey) {
    posterKey = k;
    posterTitle.textContent = track ? track.title || "" : "";
    posterArtist.textContent = track ? track.artist || "" : "";
  }
  if (note !== posterNoteText) { posterNoteText = note; posterNoteEl.textContent = note; }
  if (on !== posterOn) { posterOn = on; poster.classList.toggle("on", on); }
}

// ---- the loop: lyrics at up to 60 fps; the colour fields at 30 (they move slowly) ----
const gate = frameGate();
const fieldGate = createGate(Math.min(30, frameCap()));
let last = performance.now(), lastField = last, drift = T_STILL;
let lastTrackId = null;
function frame(now) {
  const playing = !!(ag.playback && ag.playback.playing);
  gate.setFps(quietCap(playing));
  if (!gate(now)) return;
  const dt = Math.min(100, now - last);
  last = now;
  const red = reduced();
  const track = ag.track;
  root.classList.toggle("paused", !playing);
  syncColors();

  // the record, when the frame cap turns it (Quality: Balanced). Turned while the song plays and
  // holds its angle while it is paused, as the CSS animation does; no motion at all when still.
  if (artSteps) {
    if (STILL || red) {
      if (artMs) { artMs = 0; artEl.style.rotate = ""; }
    } else if (playing && dt > 0) {
      artMs += dt;
      artEl.style.rotate = recordAngle(artMs).toFixed(2) + "deg";
    }
  }

  // colour fields
  if (fieldGate(now)) {
    const fdt = Math.min(200, now - lastField);
    lastField = now;
    const b = breathAt(now, fdt, playing);
    const still = STILL || red;
    if (!still) drift += (fdt / 1000) * opt.speed * (playing ? 1 : 0.35);
    field.paint({
      t: drift, breath: still ? 0.35 : b, dt: fdt, alpha: opt.tone.alpha, core: opt.edge.core, blur: opt.edge.blur,
      vw: innerWidth, vh: innerHeight, pulse: opt.pulse && !still, scale: fieldScale,
    });
  }

  // lyrics
  if (track && track.id !== lastTrackId) { lastTrackId = track.id; clearStack(); }
  const lyr = ag.lyrics;
  // Timed lines, or plain lyrics laid out on an even share of the song: untimed lyrics are read as
  // text, as in every look (shared/lyricstatus.js).
  const lines = timedLines(track, lyr, ag.syncedLines);
  const reading = !!lines;
  if (reading) {
    const st = drawStack(track, lines, ag.livePositionMs(), dt, red || STILL, STILL);
    setRest(st.rest && st.current < 0);
  } else {
    if (rows.size) clearStack();
    setRest(false);
  }
  setPoster(track, !reading, reading ? "" : posterNote(track, lyr, ag.syncedLines, ag.connected));
  card.update(track, opt.card && reading, songFraction(ag.positionMs(), track && track.duration_ms));
  grainHole.tick(now);
}
applySettings();
loadArt(ag.track);
startVisibleLoop(frame);

window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});
