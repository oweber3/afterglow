// Shared background layer behind a view's content: "black" (nothing), "art" (the cover,
// enlarged, heavily blurred and darkened), "color" (two or three large, soft fields of the
// album's colours on a dark base, drifting very slowly) or "cover" (the album art itself, sharp,
// filling the screen under a light scrim; drag on empty background to pan it, double-click to
// reset, like the Album view's Fill. The crop is remembered per album and screen: pan.js).
//
//   import { mountBackdrop } from "../../shared/backdrop.js";
//   mountBackdrop(ag, "neon", { reduced: () => isReduced() });
//
// It follows `settings.<view>_background` (prefs.js backgroundMode) and the track by itself.
// Cheap by design: every picture is painted once (per track) into a small canvas that CSS
// stretches over the screen, so no blur is ever animated; the drift moves three small canvases
// with transforms, at most 30 times a second, and stops under reduced motion and ?still=1.
//
// The drift normally has a requestAnimationFrame loop of its own. A view that already draws slow
// motion in its own loop should pass `stepped: true` (createBackdrop) and call step(now) from that
// loop instead: one loop, one frame per update. Two loops that each write on their own 30 Hz grid
// land on 60 different frames of a 60 Hz screen, and the compositor then composites the screen
// twice as often for the same picture (see the Album view).
// Changes cross-fade with CSS opacity transitions. With "black" the layer is removed entirely and
// the page is exactly as it was without it.
//
// The layer is a fixed element at z-index -1 (under everything the view draws). While it shows,
// <html> gets the class `ag-bd`: the page background moves to <html> (black) and <body> turns
// transparent; a view whose own elements paint an opaque base adds `html.ag-bd` rules to make
// that base transparent, so its own effects (vignettes, glows) stay on top of the backdrop.
//
// Live album art (Apple Music motion artwork, unofficial; README "Motion artwork"): in "cover" mode
// the track's muted looping /motion/<file>.mp4 plays over the still cover, with the same crop math,
// scrim and dragging (the still stays under it until the video can show, and stays on any error).
// The tall 3:4 rendition is used on a portrait screen when the track has one. It needs
// settings.motion_artwork and settings.motion_backgrounds (both on unless set false), and never
// plays under reduced motion, ?still=1, a frame cap under 24 fps, or while the page is hidden
// (paused then) or the song is paused. Nothing extra is downloaded: only track.motion is played.
// "art" (blurred) keeps the blurred still: see README.
//
// URL overrides for testing: ?bg=black|art|color|cover, ?still=1.

import { backgroundMode, backgroundsFor, BACKGROUNDS } from "./prefs.js";
import { createGate, frameCap } from "./framecap.js";
import { effectPixels, effectScale, renderQuality } from "./quality.js";
import { poolsKey, renderPoolsScene } from "./pools.js";
import {
  dragPan, canPan, easePan, coverRect, cropPosition, albumKey, readPans, rememberPan,
  PAN_CLICK_PX, PAN_RESET_MS, NO_PAN_SELECTOR,
} from "./pan.js";

// ---- pure helpers (tests/test_backdrop.mjs) -------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i;
export const FIELD_VALUE = [0.34, 0.27, 0.22]; // HSV value (brightness) cap of each colour field
export const BASE_VALUE = 0.075;               // the dark base under the fields
export const ART_TARGET = 0.12;                // mean brightness the art is darkened to
export const ART_DIM_MIN = 0.5, ART_DIM_MAX = 0.88;
// "cover": a lighter scrim than the blurred art's, so the picture still looks like the real
// thing, brought to COVER_TARGET (for the brighter of its mean and its bright parts).
export const COVER_TARGET = 0.26;
export const COVER_DIM_MIN = 0.35, COVER_DIM_MAX = 0.66;
export const FADE_TRACK_MS = 1200, FADE_MODE_MS = 500, FADE_REDUCED_MS = 200;
export const DRIFT_FPS = 30;

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}
export function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

// WCAG relative luminance of a "#rrggbb" (0 black .. 1 white).
export function relativeLuminance(hex) {
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// WCAG contrast ratio between two colours (1..21).
export function contrast(a, b) {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// The colour cut down to at most brightness `maxV` (HSV value), hue kept, saturation nudged up
// a little so the darkened colour still reads as a colour rather than grey-brown.
export function darken(hex, maxV) {
  const [h, s, v] = rgbToHsv(hexToRgb(hex));
  return rgbToHex(hsvToRgb(h, Math.min(1, s * 1.08), Math.min(v, maxV)));
}

// The colours of the "color" backdrop for a track: {base, fields: [3 colours]}, all dark enough
// for white (and accent-coloured) lyrics. From track.palette, else track.color, else a neutral
// dark grey. Invalid entries are skipped.
export function backdropColors(track) {
  const src = [];
  if (track && Array.isArray(track.palette)) for (const c of track.palette) if (typeof c === "string" && HEX.test(c)) src.push(c.toLowerCase());
  if (!src.length && track && typeof track.color === "string" && HEX.test(track.color)) src.push(track.color.toLowerCase());
  if (!src.length) src.push("#5a5a66");
  while (src.length < 3) src.push(src[src.length - 1]);
  const fields = src.slice(0, 3).map((c, i) => darken(c, FIELD_VALUE[i]));
  const [h, s] = rgbToHsv(hexToRgb(src[1]));
  const base = rgbToHex(hsvToRgb(h, Math.min(1, s * 0.9), BASE_VALUE));
  return { base, fields };
}

// How much black goes over the blurred art (0..1) for a picture of mean brightness `lum` (0..1):
// enough to bring it to ART_TARGET, never less than ART_DIM_MIN or more than ART_DIM_MAX.
export function artDim(lum) {
  const l = Number.isFinite(lum) ? Math.max(0, Math.min(1, lum)) : 0.5;
  const d = l > 0 ? 1 - ART_TARGET / l : 0;
  return Math.max(ART_DIM_MIN, Math.min(ART_DIM_MAX, d));
}

// How bright a picture looks behind lyrics (0..1), from its pixels (RGBA bytes, every `step`th
// pixel): the brighter of its mean and the middle of its mean and its bright parts (the 90th
// percentile), so a dark cover with a white patch still gets enough dimming. Empty input: 0.5.
export function coverLum(data, step = 1) {
  if (!data || !data.length) return 0.5;
  const ls = [];
  for (let i = 0; i + 2 < data.length; i += 4 * Math.max(1, step | 0)) {
    ls.push((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255);
  }
  if (!ls.length) return 0.5;
  const mean = ls.reduce((a, b) => a + b, 0) / ls.length;
  ls.sort((a, b) => a - b);
  const p90 = ls[Math.min(ls.length - 1, Math.floor(ls.length * 0.9))];
  return Math.max(mean, (mean + p90) / 2);
}

// How much black goes over the sharp cover (0..1) for a picture of brightness `lum`: enough
// to bring it to COVER_TARGET, within COVER_DIM_MIN..COVER_DIM_MAX (always lighter than "art").
export function coverDim(lum) {
  const l = Number.isFinite(lum) ? Math.max(0, Math.min(1, lum)) : 0.5;
  const d = l > 0 ? 1 - COVER_TARGET / l : 0;
  return Math.max(COVER_DIM_MIN, Math.min(COVER_DIM_MAX, d));
}

// ---- live album art: which video (if any) a backdrop plays -----------------------------
export const VIDEO_MODES = ["cover"];     // the backgrounds that play the video ("art" keeps its still)
export const VIDEO_MIN_FPS = 24;          // under a frame cap this low the still is shown instead
const MOTION_URL = /^\/motion\/[\w.-]+\.mp4$/;
const motionUrl = (u) => (typeof u === "string" && MOTION_URL.test(u) ? u : null);

// The rendition for a W x H screen: tall (3:4) on a portrait screen when the track has one, else
// square, else whatever there is. Only plain /motion/<file>.mp4 paths. null: none.
export function motionSource(motion, W, H) {
  if (!motion || typeof motion !== "object") return null;
  const sq = motionUrl(motion.square), tall = motionUrl(motion.tall);
  return (H > W ? tall || sq : sq || tall) || null;
}

// The video URL a backdrop plays, or null (the still shows). o: { mode, track, settings, width,
// height, reduced, still, fps, failed (a Set of URLs that errored) }.
export function backdropVideo(o) {
  if (!o || !VIDEO_MODES.includes(o.mode) || !o.track || o.reduced || o.still) return null;
  const st = o.settings || {};
  if (st.motion_artwork === false || st.motion_backgrounds === false) return null;
  if (typeof o.fps === "number" && o.fps < VIDEO_MIN_FPS) return null;
  const url = motionSource(o.track.motion, o.width, o.height);
  return url && !(o.failed && o.failed.has(url)) ? url : null;
}

// What a scene shows; a new key means a new scene (cross-fade). Black, or nothing playing,
// is the empty key "".
export function sceneKey(mode, track) {
  if (!track || mode === "black" || !BACKGROUNDS.includes(mode)) return "";
  if (mode === "art" || mode === "cover") return mode + "|" + (track.art_url || "") + "|" + (track.art_url ? "" : (track.palette || []).join());
  if (mode === "pools") return "pools|" + poolsKey(track);
  return "color|" + backdropColors(track).fields.join();
}

// Where colour field i is at time t (ms): a slow Lissajous loop, in percent of the screen's
// larger side and a scale factor. Periods are long (three to four minutes: a few pixels a
// second) so the motion is barely noticed.
const LOOPS = [
  { x: -22, y: -18, ax: 9, ay: 7, px: 197000, py: 163000, ps: 211000, o: 0.0 },
  { x: 24, y: 16, ax: 8, ay: 9, px: 179000, py: 223000, ps: 181000, o: 2.1 },
  { x: 6, y: 30, ax: 10, ay: 6, px: 239000, py: 181000, ps: 251000, o: 4.2 },
];
export function fieldPose(i, t) {
  const L = LOOPS[i % LOOPS.length], T = 2 * Math.PI;
  return {
    x: L.x + L.ax * Math.sin((T * t) / L.px + L.o),
    y: L.y + L.ay * Math.sin((T * t) / L.py + L.o * 1.3),
    s: 1 + 0.12 * Math.sin((T * t) / L.ps + L.o * 0.7),
  };
}

// ---- DOM -----------------------------------------------------------------------------

const CSS = `
html.ag-bd { background: #000 !important; }
html.ag-bd body { background: transparent !important; }
.ag-backdrop { position: fixed; inset: 0; z-index: -1; pointer-events: none; overflow: hidden; contain: strict; }
.ag-bd-scene { position: absolute; inset: 0; opacity: 0; transition: opacity var(--ag-bd-fade, 500ms) ease; overflow: hidden; }
.ag-bd-scene.on { opacity: 1; }
.ag-bd-art { position: absolute; left: -6%; top: -6%; width: 112%; height: 112%; }
.ag-bd-field { position: absolute; left: 50%; top: 50%; width: 120vmax; height: 120vmax;
  margin: -60vmax 0 0 -60vmax; will-change: transform; }
.ag-bd-cover { position: absolute; left: 0; top: 0; max-width: none; transform-origin: 0 0; user-select: none; }
.ag-bd-video { position: absolute; left: 0; top: 0; max-width: none; transform-origin: 0 0; opacity: 0;
  transition: opacity 700ms ease; pointer-events: none; user-select: none; }
.ag-bd-video.on { opacity: 1; }
.ag-bd-scrim { position: absolute; inset: 0;
  background: radial-gradient(ellipse at 50% 50%, rgba(0,0,0,0) 45%, rgba(0,0,0,.38) 100%), rgba(0,0,0,var(--ag-bd-dim, .4)); }
html.ag-bd-panning, html.ag-bd-panning * { cursor: grabbing !important; user-select: none !important; }
`;

function addStyle() {
  if (document.getElementById("ag-backdrop-css")) return;
  const st = document.createElement("style");
  st.id = "ag-backdrop-css";
  st.textContent = CSS;
  document.head.appendChild(st);
}

// One soft round colour field, painted once on a small canvas (the CSS stretches it).
function fieldCanvas(color, scale) {
  const c = document.createElement("canvas");
  const size = effectPixels(96, scale), mid = size / 2;
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  const [r, gg, b] = hexToRgb(color);
  // a smooth (roughly gaussian) falloff instead of a linear one: no visible ring
  for (const [at, a] of [[0, 1], [0.25, 0.86], [0.5, 0.52], [0.75, 0.18], [0.9, 0.05], [1, 0]]) {
    g.addColorStop(at, `rgba(${r},${gg},${b},${a})`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  c.className = "ag-bd-field";
  return c;
}

// The art, blurred on a small canvas and darkened (more for bright covers), with a vignette.
function paintArt(canvas, img, track) {
  const ctx = canvas.getContext("2d");
  const cw = canvas.width, ch = canvas.height;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cw, ch);
  const r = Math.min(cw, ch) * 0.08;
  if (img) {
    ctx.filter = `blur(${r.toFixed(1)}px) saturate(1.15)`;
    const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight) * 1.25;
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
    ctx.filter = "none";
  } else {
    const { fields } = backdropColors(track);
    const g = ctx.createLinearGradient(0, 0, cw, ch);
    g.addColorStop(0, fields[0]);
    g.addColorStop(1, fields[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, cw, ch);
  }
  let lum = 0.5;
  try {
    const d = ctx.getImageData(0, 0, cw, ch).data;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) { sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++; }
    lum = sum / n / 255;
  } catch { /* a cross-origin picture: keep the middle value */ }
  ctx.fillStyle = `rgba(0,0,0,${artDim(lum).toFixed(3)})`;
  ctx.fillRect(0, 0, cw, ch);
  const v = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.3, cw / 2, ch / 2, Math.max(cw, ch) * 0.75);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.45)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, cw, ch);
}

// The sharp cover's brightness, measured once per picture on a tiny canvas (0.5 when it can't
// be read, e.g. a cross-origin picture).
function measureCover(img) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 24, 24);
    return coverLum(ctx.getImageData(0, 0, 24, 24).data);
  } catch { return 0.5; }
}

// Where the "cover" crops are kept: per screen, as the Album view keeps its own (shared by
// every view on that screen, so switching view keeps the crop).
function panStoreKey() {
  let m = null;
  try { m = new URLSearchParams(location.search).get("monitor"); } catch { /* no location */ }
  const s = window.screen || {};
  return "afterglow.backdrop.pan." + (m || `${s.availLeft ?? 0},${s.availTop ?? 0},${s.width}x${s.height}`);
}
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode etc. */ } },
};

// The layer itself. Usually through mountBackdrop below. `stepped`: no loop of its own for the
// drift; the caller's frame loop calls step(now) (see the top of this file).
export function createBackdrop({ still = false, stepped = false } = {}) {
  addStyle();
  const root = document.createElement("div");
  root.className = "ag-backdrop";
  root.setAttribute("aria-hidden", "true");
  document.body.prepend(root);

  let mode = "black", track = null, reduced = false, settings = {}, playing = true;
  const failed = new Set();  // video URLs that errored (not retried by this page)
  let key = null;            // what the newest scene shows (null: nothing applied yet)
  let scale = 1;
  let quality = "full";
  let scenes = [];           // [{el, key, fields: [canvas]}], oldest first
  let raf = 0, gate = null, t0 = performance.now();
  const T_STILL = 20000;     // the frozen pose under ?still=1
  const PAN_KEY = panStoreKey();

  function setHtmlClass() {
    document.documentElement.classList.toggle("ag-bd", scenes.some((s) => s.key !== ""));
  }

  function poseFields(t) {
    for (const s of scenes) {
      s.fields.forEach((el, i) => {
        const p = fieldPose(i, t);
        el.style.transform = `translate3d(${p.x.toFixed(3)}vmax,${p.y.toFixed(3)}vmax,0) scale(${p.s.toFixed(4)})`;
      });
    }
  }

  // whether the drifting fields can move at all right now (a loop of its own, or step())
  function canDrift() {
    return document.visibilityState !== "hidden" && !still && !reduced && scenes.some((s) => s.fields.length);
  }
  function wantLoop() {
    return !stepped && canDrift();
  }
  // Stepped by the view's own loop: put the fields where they are at `now`. Does nothing when the
  // drift is stopped (?still=1, reduced motion, a hidden page, no colour fields on screen).
  function step(now) {
    if (!canDrift()) return;
    poseFields(now - t0);
  }
  function loop(now) {
    raf = 0;
    if (!wantLoop()) return;
    raf = requestAnimationFrame(loop);
    if (gate(now)) poseFields(now - t0);
  }
  function syncLoop() {
    if (wantLoop()) {
      if (!raf) { gate = createGate(Math.min(DRIFT_FPS, frameCap())); raf = requestAnimationFrame(loop); }
    } else if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }

  function makeScene(k) {
    const el = document.createElement("div");
    el.className = "ag-bd-scene";
    const s = { el, key: k, fields: [], ready: null };
    if (k === "") {
      el.style.background = "#000";
    } else if (k.startsWith("pools|")) {
      s.ready = renderPoolsScene(el, {
        track,
        quality,
        still,
        paused: reduced || document.visibilityState === "hidden",
      });
    } else if (k.startsWith("color|")) {
      const { base, fields } = backdropColors(track);
      el.style.background = base;
      s.fields = fields.map((color) => fieldCanvas(color, scale));
      el.append(...s.fields);
    } else if (k.startsWith("cover|") && track.art_url) {
      makeCover(s, track);
    } else {
      const canvas = document.createElement("canvas");
      const W = innerWidth || 1, H = innerHeight || 1, B = 200;
      canvas.width = effectPixels(W >= H ? B : B * W / H, scale);
      canvas.height = effectPixels(W >= H ? B * H / W : B, scale);
      canvas.className = "ag-bd-art";
      el.appendChild(canvas);
      const t = track;
      if (t.art_url) {
        s.ready = new Promise((resolve) => {   // fade in once the picture is painted
          const img = new Image();
          img.onload = () => { paintArt(canvas, img, t); resolve(); };
          img.onerror = () => { paintArt(canvas, null, t); resolve(); };
          img.src = t.art_url;
        });
      } else {
        paintArt(canvas, null, t);
      }
    }
    return s;
  }

  // ---- "cover": the sharp art, cover-fitted, panned by dragging --------------------------
  // s.cover = { img, aspect, key (albumKey), pos ({x, y} or null = the default crop), rect }.
  // Painted once per picture; it moves only while it is dragged (or eased back on a
  // double-click), so nothing runs per frame while idle.
  function makeCover(s, t) {
    const img = new Image();
    img.className = "ag-bd-cover";
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    const scrim = document.createElement("div");
    scrim.className = "ag-bd-scrim";
    const key = albumKey(t);
    const saved = key ? readPans(store.get(PAN_KEY))[key] : null;
    s.cover = { img, aspect: 1, key, pos: saved ? { x: saved[0], y: saved[1] } : null, rect: null, vid: null };
    s.el.append(img, scrim);
    s.ready = new Promise((resolve) => {   // fade in once the picture is ready
      img.onload = () => {
        s.cover.aspect = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
        scrim.style.setProperty("--ag-bd-dim", coverDim(measureCover(img)).toFixed(3));
        layoutCover(s);
        resolve();
      };
      img.onerror = () => {                // no picture after all: the blurred mode's fallback
        dropVideo(s);
        img.remove(); scrim.remove(); s.cover = null;
        const canvas = document.createElement("canvas");
        const scale = effectScale(renderQuality(settings));
        canvas.width = effectPixels(200, scale); canvas.height = effectPixels(120, scale);
        canvas.className = "ag-bd-art";
        s.el.appendChild(canvas);
        paintArt(canvas, null, t);
        syncListeners();
        resolve();
      };
      img.src = t.art_url;
    });
  }
  const coverPos = (c) => c.pos || cropPosition(innerWidth, innerHeight);
  function layoutCover(s) {
    const c = s && s.cover;
    if (!c) return;
    const W = innerWidth || 1, H = innerHeight || 1;
    const pos = coverPos(c);
    const place = (el, r) => {
      el.style.width = r.w.toFixed(1) + "px";
      el.style.height = r.h.toFixed(1) + "px";
      el.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
    };
    let r = coverRect(c.aspect, W, H, pos);
    place(c.img, r);
    if (c.vid) {   // the video has its own shape (tall is 3:4) but the same crop position
      const vr = coverRect(c.vid.aspect, W, H, pos);
      place(c.vid.video, vr);
      if (c.vid.shown) r = vr;   // what is dragged is what is seen
    }
    c.rect = r;
  }

  // ---- live album art: the video over the cover's still ------------------------------------
  const videoWanted = () => backdropVideo({
    mode, track, settings, reduced, still, fps: frameCap(), failed, width: innerWidth || 1, height: innerHeight || 1,
  });
  function freeVideo(video) {
    try { video.pause(); } catch { /* ignore */ }
    video.removeAttribute("src");
    try { video.load(); } catch { /* ignore */ }  // frees the decoder
    video.remove();
  }
  function dropVideo(s) {
    const v = s && s.cover && s.cover.vid;
    if (!v) return;
    s.cover.vid = null;
    freeVideo(v.video);
    layoutCover(s);
  }
  const videoRunning = () => !document.hidden && playing && !reduced && !still;
  function videoPlayState() {
    const run = videoRunning();
    for (const s of scenes) {
      const v = s.cover && s.cover.vid;
      if (!v || !v.ready) continue;
      if (run) { const p = v.video.play(); if (p && p.catch) p.catch(() => {}); }
      else v.video.pause();
    }
  }
  function makeVideo(s, url) {
    const c = s.cover;
    const video = document.createElement("video");
    video.className = "ag-bd-video";
    video.muted = true; video.loop = true; video.playsInline = true; video.preload = "auto";
    video.setAttribute("muted", ""); video.setAttribute("playsinline", "");
    video.disablePictureInPicture = true;
    video.draggable = false;
    const v = { video, url, aspect: 1, ready: false, shown: false };
    c.vid = v;
    video.addEventListener("loadedmetadata", () => {
      if (c.vid !== v) return;
      if (video.videoWidth && video.videoHeight) v.aspect = video.videoWidth / video.videoHeight;
      layoutCover(s);
    });
    video.addEventListener("loadeddata", () => {   // a frame to show: fade in over the still
      if (c.vid !== v || v.ready) return;
      v.ready = true;
      v.shown = true;
      layoutCover(s);
      void video.offsetWidth;
      video.classList.add("on");
      videoPlayState();
    });
    video.addEventListener("error", () => {         // back to the still, for good on this page
      failed.add(url);
      if (c.vid === v) dropVideo(s);
    });
    s.el.insertBefore(video, s.el.querySelector(".ag-bd-scrim"));
    video.src = url;
  }
  // The newest scene plays the video wanted now (none: it goes); other scenes are left alone
  // (an older one is fading out).
  function syncVideo() {
    const s = scenes[scenes.length - 1];
    if (!s || !s.cover) return;
    const want = videoWanted();
    const cur = s.cover.vid;
    if (cur && cur.url === want) { videoPlayState(); return; }
    if (cur) dropVideo(s);
    if (want) makeVideo(s, want);
  }
  function disposeScene(s) {
    if (s.cover && s.cover.vid) { freeVideo(s.cover.vid.video); s.cover.vid = null; }
    s.el.remove();
  }
  // the newest scene, when it is a cover that can move on this screen
  function pannable() {
    const s = scenes[scenes.length - 1];
    const c = s && s.cover;
    return c && c.rect && canPan(c.rect, innerWidth, innerHeight) ? s : null;
  }
  function rememberCover(c, pos) {
    if (c.key) store.set(PAN_KEY, JSON.stringify(rememberPan(readPans(store.get(PAN_KEY)), c.key, pos)));
  }
  const ownTarget = (e) => !!(e.target && e.target.closest && e.target.closest(NO_PAN_SELECTOR));

  let drag = null;           // { id, x0, y0, start, g, s, moved }
  let anim = null;           // { s, from, to, at } double-click reset in progress
  let resetRaf = 0;
  let swallowClick = false;  // the click that ends a drag
  function onDown(e) {
    swallowClick = false;
    if (drag || e.button !== 0 || !e.isPrimary || ownTarget(e)) return;
    const s = pannable();
    if (!s) return;
    anim = null;               // grabbing it mid-reset keeps it where it is
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, start: coverPos(s.cover), g: s.cover.rect, s, moved: false };
  }
  function onMove(e) {
    const d = drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (d.s.cover && d.s.cover.rect) d.g = d.s.cover.rect;
    if (!d.moved) {
      if (Math.hypot(dx, dy) <= PAN_CLICK_PX) return;   // still a click
      d.moved = true;
      document.documentElement.classList.add("ag-bd-panning");
      try { document.documentElement.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      try { getSelection().removeAllRanges(); } catch { /* ignore */ }
    }
    if (!d.s.cover) return;
    d.s.cover.pos = dragPan(d.start, dx, dy, d.g, innerWidth, innerHeight);
    layoutCover(d.s);
  }
  function endDrag(e) {
    const d = drag;
    if (!d || (e && e.pointerId !== d.id)) return;
    drag = null;
    document.documentElement.classList.remove("ag-bd-panning");
    try { document.documentElement.releasePointerCapture(d.id); } catch { /* ignore */ }
    if (!d.moved) return;
    swallowClick = !!e && e.type === "pointerup";
    if (d.s.cover) rememberCover(d.s.cover, d.s.cover.pos);
  }
  // the click that ends a drag is not a click on whatever is under the pointer
  function onClick(e) {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  }
  function onDblClick(e) {
    if (ownTarget(e)) return;
    const s = pannable();
    if (!s || !s.cover.pos) return;
    const c = s.cover;
    rememberCover(c, null);    // the default crop needs no entry: forget the album
    if (still || reduced) { c.pos = null; layoutCover(s); return; }
    anim = { s, from: { ...c.pos }, to: cropPosition(innerWidth, innerHeight), at: performance.now() };
    syncReset();
  }
  function resetFrame(now) {
    resetRaf = 0;
    const a = anim;
    if (!a) return;
    const c = a.s.cover;
    if (!c) { anim = null; return; }
    const t = (now - a.at) / PAN_RESET_MS;
    c.pos = easePan(a.from, a.to, t);
    if (t >= 1) { c.pos = null; anim = null; }
    layoutCover(a.s);
    syncReset();
  }
  function syncReset() {
    if (anim && document.visibilityState !== "hidden") {
      if (!resetRaf) resetRaf = requestAnimationFrame(resetFrame);
    } else if (resetRaf) {
      cancelAnimationFrame(resetRaf);
      resetRaf = 0;
    }
  }
  function onResize() {
    for (const s of scenes) layoutCover(s);
  }
  // listeners only while a cover shows: nothing at all for the other modes
  let listening = false;
  function syncListeners() {
    const want = scenes.some((s) => s.cover);
    if (want === listening) return;
    listening = want;
    const f = want ? "addEventListener" : "removeEventListener";
    window[f]("pointerdown", onDown, true);
    window[f]("pointermove", onMove, true);
    window[f]("pointerup", endDrag, true);
    window[f]("pointercancel", endDrag, true);
    window[f]("click", onClick, true);
    window[f]("dblclick", onDblClick);
    window[f]("resize", onResize);
    if (!want) { if (drag) endDrag(null); anim = null; swallowClick = false; }
  }

  document.addEventListener("visibilitychange", videoPlayState);
  function syncPoolsMotion() {
    const paused = still || reduced || document.visibilityState === "hidden";
    for (const el of root.querySelectorAll(".ag-pools")) el.classList.toggle("is-still", paused);
  }
  function syncAnimationVisibility() {
    syncLoop();
    syncReset();
    syncPoolsMotion();
  }
  document.addEventListener("visibilitychange", syncAnimationVisibility);

  function apply() {
    const k = sceneKey(mode, track);
    const nextQuality = renderQuality(settings);
    const nextScale = effectScale(nextQuality);
    const usesEffectCanvas = k.startsWith("art|") || k.startsWith("color|");
    const usesPoolsQuality = k.startsWith("pools|");
    if (k === key && (!usesEffectCanvas || scale === nextScale) && (!usesPoolsQuality || quality === nextQuality)) return;
    const first = key === null;
    const modeChange = key !== null && key.split("|")[0] !== k.split("|")[0];
    key = k;
    scale = nextScale;
    quality = nextQuality;
    if (first && k === "") return;           // black from the start: nothing to add
    const s = makeScene(k);
    const ms = still || first ? 0 : reduced ? FADE_REDUCED_MS : modeChange ? FADE_MODE_MS : FADE_TRACK_MS;
    s.el.style.setProperty("--ag-bd-fade", ms + "ms");
    root.appendChild(s.el);
    scenes.push(s);
    if (drag) endDrag(null);                 // a new scene: a drag on the old one ends here
    anim = null;
    setHtmlClass();
    syncListeners();
    poseFields(still ? T_STILL : performance.now() - t0);
    const done = () => {
      // fully covered: drop the older scenes; a finished fade to black removes everything
      const i = scenes.indexOf(s);
      if (i < 0) return;
      for (const old of scenes.slice(0, i)) disposeScene(old);
      scenes = scenes.slice(i);
      if (s.key === "") { disposeScene(s); scenes = []; }
      setHtmlClass();
      syncListeners();
      syncLoop();
    };
    const show = () => {
      if (!s.el.isConnected) return;
      if (ms === 0) { s.el.classList.add("on"); done(); return; }
      void s.el.offsetWidth;                 // commit opacity 0 first so the transition runs
      s.el.classList.add("on");
      setTimeout(done, ms + 60);
    };
    if (s.ready) s.ready.then(() => { show(); syncVideo(); }); else show();
    syncLoop();
  }

  window.addEventListener("resize", apply);

  return {
    // Any of {mode, track, reduced}; applied together (one cross-fade at most).
    update(o) {
      if ("mode" in o) mode = BACKGROUNDS.includes(o.mode) ? o.mode : "black";
      if ("track" in o) track = o.track || null;
      if ("reduced" in o) reduced = !!o.reduced;
      if ("settings" in o) settings = o.settings && typeof o.settings === "object" ? o.settings : {};
      if ("playing" in o) playing = o.playing !== false;
      apply();
      syncVideo();
      syncLoop();
      syncPoolsMotion();
    },
    get mode() { return mode; },
    get element() { return root; },
    // the drifting fields at time `now` (performance.now()): for a view that draws them in its own
    // frame loop (createBackdrop({ stepped: true }))
    step,
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      document.removeEventListener("visibilitychange", videoPlayState);
      window.removeEventListener("resize", apply);
      for (const s of scenes) disposeScene(s);
      root.remove();
      scenes = [];
      anim = null;
      syncReset();
      document.removeEventListener("visibilitychange", syncAnimationVisibility);
      syncListeners();
      document.documentElement.classList.remove("ag-bd");
    },
  };
}

// Wire a backdrop to a view: follows `settings.<view>_background` (or `modeFor(settings)` when
// given; a view with its own ?bg= handling decides it there), the track, and reduced motion
// (`reduced()`, re-read on every settings message and on the OS setting changing). Otherwise
// ?bg= overrides the mode. ?still=1 freezes the drift.
// `stepped`: no drift loop of its own; the view calls the returned layer's step(now) from its own
// frame loop on a 30 Hz clock, so the drift lands in frames the view draws anyway (one clock, not
// two out of phase: see createBackdrop and the Album view).
export function mountBackdrop(ag, view, { reduced = () => false, modeFor = null, stepped = false } = {}) {
  const qs = new URLSearchParams(location.search);
  const still = qs.has("still") && qs.get("still") !== "0";
  const urlMode = backgroundsFor(view).includes(qs.get("bg")) ? qs.get("bg") : null;
  const bd = createBackdrop({ still, stepped });
  const pick = () => (modeFor ? modeFor(ag.settings) : urlMode || backgroundMode(ag.settings, view));
  const sync = () => bd.update({
    mode: pick(), track: ag.track, reduced: reduced(), settings: ag.settings,
    playing: !(ag.playback && ag.playback.playing === false),
  });
  ag.on("settings", sync);
  ag.on("track", sync);
  ag.on("playback", sync);
  try { matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", sync); } catch { /* old engine */ }
  sync();
  return bd;
}
