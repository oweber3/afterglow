// Vinyl: a record player on a desk in the evening. The album being played stands beside it and
// turns on the record's label, the lyrics are written on the wall, and each album that has finished
// goes on the pile.
import { createClient } from "../../shared/demo.js";
import { isDemo, isEmbed } from "../../shared/demo.js";
import { lineIndexAt } from "../../shared/timing.js";
import { GAP, mountStatus, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { textScale, lyricsFont } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { dprOf, renderQuality } from "../../shared/quality.js";
import { followQuality, frameGate } from "../../shared/framecap.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { autoHideCursor } from "../../shared/cursor.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { SCENES } from "./scene.js";
import { carry, easeCarry, layoutFor, pilePose, placePlate, standPose } from "./geometry.js";
import { coverOf, createPile, loadPile, sameCover, savePile, seedOf } from "./pile.js";
import { createStage, loadImage } from "./stage.js";
import { createWall } from "./lyrics.js";

const TURN = 2 * Math.PI * (100 / 3) / 60000;  // 33 1/3 rpm, in radians a millisecond
const CARRY_MS = 1500, FADE_MS = 700;
const ART_WAIT_MS = 2500;   // a new song's cover can follow its title: wait before showing none

const ag = createClient();
const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const forceReduced = params.get("still") === "1" || params.get("motion") === "reduced";

autoHideCursor();
followQuality(ag);
const gate = frameGate();
const bar = mountControlBar(ag);
mountQuickPanel(ag, { title: "Vinyl", groups: viewQuickOptions("vinyl"), bar });
const status = mountStatus(document, { visuallyHidden: true });
const wall = createWall([...document.querySelectorAll("#wall .line")]);
const stage = createStage($("stage"), { onRestore: restore });

let reduced = false, scale = 1, quality, font = "view";
let layout = "", shownRoom = "", loop, dirty = true;
let lines = null, note = "";

function wake() { dirty = true; loop?.sync(); }

// ---- the room ------------------------------------------------------------------------------

function resize() {
  const width = innerWidth, height = innerHeight;
  if (!width || !height) return;
  layout = layoutFor(width, height);
  const scene = SCENES[layout], place = placePlate(scene, width, height);
  // Text and covers stay sharp in Balanced; it is the frame rate that drops there.
  const dpr = Math.min(2, dprOf());
  const small = place.scale * dpr <= .55 ? "-small" : "";
  const src = `room/${layout}${small}.webp`;

  const img = $("room");
  if (img.getAttribute("src") !== src) img.src = src;
  img.style.width = `${scene.width * place.scale}px`;
  img.style.transform = `translate(${place.x}px, ${place.y}px)`;

  const [x, y, w, h] = scene.lyrics;
  const css = { x: place.x + x * place.scale, y: place.y + y * place.scale, w: w * place.scale, h: h * place.scale };
  // Between the two layouts' shapes the plate is cut at the sides: the words stay on the screen.
  const right = Math.min(css.x + css.w, width * .96);
  css.x = Math.max(css.x, width * .04);
  css.w = right - css.x;
  for (const key of "xywh") root.style.setProperty(`--wall-${key}`, `${css[key].toFixed(1)}px`);
  const room = Math.min(width, scene.safe[2] * place.scale), tall = scene.safe[3] * place.scale;
  wall.layout(Math.min(tall * .083, room * .1) * scale, css.h, Math.max(13, tall * .026));

  if (stage) {
    stage.resize(width, height, dpr, scene, place);
    if (shownRoom !== src) loadRoom(src, `room/${layout}-pile.webp`);
  }
  wake();
}

let roomAsked = "";
async function loadRoom(src, light) {
  if (roomAsked === src) return;
  roomAsked = src;
  try {
    const images = await Promise.all([loadImage(src), loadImage(light)]);
    if (roomAsked !== src) return;
    stage.setRoom(...images);
    shownRoom = src;
    $("stage").classList.add("on");
  } catch (err) {
    console.warn(err);     // the plain room stays, with the lyrics on it
    if (roomAsked === src) roomAsked = "";
  }
  wake();
}

// ---- the covers ----------------------------------------------------------------------------

// A preview's demo song is not something that was played.
const keeps = !isDemo() && !isEmbed();
let storage = null;
try { storage = keeps ? localStorage : null; } catch { /* unavailable */ }
const covers = createPile(storage && loadPile(storage));

const textures = new Map();    // "url|big" -> {texture, image}
let on = { url: null }, before = null;    // the stand's cover, and the one the label fades from
let pile = [];                 // [{url, seed, texture, since}] as drawn
let flying = null;             // {url, seed, texture, from}
let fadeFrom = -Infinity, swap = false;
let turn = 0, speed = 0, last = 0;
let waiting = 0;               // the wait for a new song's cover

async function cover(url, big) {
  if (!url || !stage) return null;
  const key = `${url}|${big ? 1 : 0}`;
  let entry = textures.get(key);
  if (!entry) {
    entry = loadImage(url).then((image) => ({ image, texture: stage.cover(image, big) }));
    textures.set(key, entry);
    entry.catch(() => textures.delete(key));
  }
  return (await entry).texture;
}

// Forget the pictures nothing on screen uses any more.
function tidy() {
  const used = new Set([`${on.url}|1`, `${before?.url}|1`, `${flying?.url}|1`, ...pile.map((c) => `${c.url}|0`)]);
  for (const [key, entry] of textures) {
    if (used.has(key)) continue;
    textures.delete(key);
    entry.then((e) => stage.forget(e.texture), () => {});
  }
}

const sleeveOf = (c) => ({ url: c.url, seed: seedOf(c.url || c.album || c.id), texture: null, since: -Infinity });

function fillPile() {
  const old = new Map(pile.map((c) => [c.seed, c]));
  pile = covers.pile.map((c) => old.get(sleeveOf(c).seed) || sleeveOf(c));
  for (const c of pile) {
    if (c.texture || !c.url) continue;
    cover(c.url, false).then((t) => { c.texture = t; wake(); }, () => {
      covers.drop(c.url);      // its picture is gone from the app's cache
      pile = pile.filter((other) => other !== c);
      wake();
    });
  }
}

let turnNumber = 0;
async function putOn(next) {
  const mine = ++turnNumber;
  let texture = null;
  try { texture = await cover(next.url, true); } catch { /* a blank sleeve */ }
  if (mine !== turnNumber) return;
  land();
  const how = covers.show(next);
  if (how === "same") return;
  before = on;
  on = { url: covers.stand.url, texture, seed: seedOf(next.url || next.album || next.id) };
  fadeFrom = performance.now();
  swap = how === "swap";
  if (how === "stack" && before.seed !== undefined) {
    flying = { ...before, from: performance.now() };
    if (reduced) land();
    else {
      // Everything on the pile but the one on its way there.
      const arriving = covers.pile[covers.pile.length - 1];
      fillPile();
      pile = pile.filter((c) => c.seed !== sleeveOf(arriving).seed);
      cover(before.url, false).catch(() => {});
    }
  } else fillPile();
  if (storage) savePile(storage, covers);
  wake();
}

function land() {
  if (!flying) return;
  const { url, seed, texture } = flying;
  flying = null;
  fillPile();
  // Its own small picture takes over from the big one once that is ready.
  const top = pile[pile.length - 1];
  if (top && top.seed === seed && !top.texture && url) top.texture = texture;
  if (top && top.url) cover(top.url, false).then((t) => { top.texture = t; tidy(); wake(); }, () => {});
}

function trackChanged() {
  clearTimeout(waiting);
  const track = ag.track;
  if (track && stage) {
    const next = coverOf(track);
    if (next.url || sameCover(covers.stand, next)) putOn(next);
    else waiting = setTimeout(() => putOn(next), ART_WAIT_MS);
  }
  lyricsChanged();
}

function restore() {     // the graphics driver started over: every picture has to go up again
  textures.clear();
  shownRoom = roomAsked = "";
  before = null;
  flying = null;
  pile = [];
  fillPile();
  if (on.url) cover(on.url, true).then((t) => { on.texture = t; wake(); }, () => {});
  resize();
}

// ---- the words -----------------------------------------------------------------------------

const playingNow = () => !!ag.track && ag.playback?.track_id === ag.track.id && ag.playback.playing;

function lyricsChanged() {
  lines = timedLines(ag.track, ag.lyrics, ag.syncedLines);
  note = statusOf({ connected: ag.connected, track: ag.track, lyrics: ag.lyrics, syncedLines: ag.syncedLines }).text;
  wake();
}

function write() {
  if (!lines) { wall.say(note); status.set(note); return; }
  const position = ag.playback?.track_id === ag.track.id ? ag.livePositionMs() : -Infinity;
  const line = lines[lineIndexAt(lines, position)];
  if (line && line.text.trim() && position < line.end_ms) {
    wall.show(line, position);
    status.set(line.text.trim());
  } else {
    wall.say(GAP);
    status.set(GAP);
  }
}

// ---- settings and the frame ----------------------------------------------------------------

function settingsChanged() {
  reduced = forceReduced || motion.matches || ag.settings.reduced_motion === true;
  root.classList.toggle("reduced", reduced);
  const nextScale = textScale(ag.settings, "vinyl"), nextQuality = renderQuality(ag.settings);
  if (nextScale !== scale || nextQuality !== quality) {
    scale = nextScale;
    quality = nextQuality;
    resize();
  }
  const nextFont = lyricsFont(ag.settings);
  if (nextFont !== font) {
    font = nextFont;
    loadLyricsFont(document.fonts, font).then(() => {
      if (font !== nextFont) return;
      applyLyricsFontVars(font, root.style);
      wall.refit();
    });
  }
  wake();
}

const fading = (now) => now - fadeFrom < FADE_MS;
const moving = (now) => !!flying || fading(now) || speed > 0;

function frame(now) {
  if (!gate(now)) return;
  const playing = playingNow();
  const full = dirty || !!flying || fading(now);
  dirty = false;
  write();

  const dt = Math.min(100, Math.max(0, now - last));
  last = now;
  // The platter takes a moment to come up to speed, and to run down.
  const wanted = playing && !reduced ? 1 : 0;
  speed = reduced ? 0 : wanted > speed ? Math.min(1, speed + dt / 900) : Math.max(0, speed - dt / 1300);
  turn = (turn + dt * TURN * speed) % (2 * Math.PI);

  if (!stage?.ready) return;
  if (!full && !speed) return;
  const clock = performance.now();
  const blend = reduced ? 1 : Math.min(1, Math.max(0, (clock - fadeFrom) / FADE_MS));
  let flight = null;
  if (flying) {
    const t = Math.min(1, (clock - flying.from) / CARRY_MS);
    const scene = SCENES[layout], e = easeCarry(t);
    flight = { art: flying.texture, t: e, pose: carry(standPose(scene), pilePose(scene, pile.length, flying.seed), e) };
    if (t >= 1) { land(); flight = null; dirty = true; }
  }
  stage.draw({
    art: on.texture, before: before?.texture, blend, turn: -turn,
    // The next cover is already behind the one being taken off the stand.
    standBlend: swap ? blend : 1,
    pile: pile.map((c) => ({ art: c.texture, seed: c.seed, alpha: 1 })),
    flying: flight,
  }, full ? undefined : "record");
  if (blend >= 1 && before && !flying) { before = null; tidy(); }
}

ag.on("settings", settingsChanged);
ag.on("track", trackChanged);
ag.on("lyrics", lyricsChanged);
ag.on("status", lyricsChanged);
ag.on("playback", wake);
motion.addEventListener("change", settingsChanged);
addEventListener("resize", resize);
document.fonts.addEventListener("loadingdone", () => wall.refit());
addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
      event.target?.closest?.("input, textarea, select, [contenteditable], .ag-cb, .ag-qp")) return;
  if (event.key === "[" || event.key === "]") {
    ag.setOffset(ag.lyricsOffsetMs + (event.key === "[" ? -50 : 50));
    wake();
  }
});

if (covers.stand) putOn(covers.stand);
fillPile();
settingsChanged();
resize();
trackChanged();
loop = startVisibleLoop(frame, { wanted: () => dirty || playingNow() || moving(performance.now()) });
