// Glow overlay page. The main process runs the feed (web/shared/client.js) and
// forwards messages here through the preload bridge; this page turns them into
// layer opacities and comet positions, at most OUT_RATE (20) times a second: the
// beat springs and the palette move far slower than the screen refreshes, and a
// frame here costs the GPU its band area. A beat is the exception: its flare and
// wave are timed windows (40-150 ms), so for 300 ms after a beat every screen frame
// updates (out.beatLive) and a beat's values are the ones the screen's own rate
// shows at every ?rate=. The push keeps easing after that burst, at the cap's rate,
// from the exact values the burst left. A frame whose rounded values are the ones
// already on screen writes nothing (frameLook in glow.mjs). The frame loop stops
// while nothing changes (steady glow, reduced motion, faded out, hidden).
//
// Everything lives in four edge bands (index.html, overlay.css): only the
// border is ever drawn in, so each band holds just the pieces that fall in it
// and no composited layer is bigger than that band.
//
// URL options (defaults until the settings message says otherwise):
// ?border=4..8 (core border px), ?motion=reduced, ?style=orbit|pulse|drift|ambient,
// ?rate=5..60 (updates a second, default OUT_RATE; for comparing on one machine),
// ?drift=cpu (drift without WebGL) or ?drift=gpu (WebGL even when it is software).
//
// Settings message fields read (all optional): glow_style ("orbit" | "pulse" | "drift" | "ambient",
// default "drift"), glow_enabled (bool, default true), glow_brightness (0..1,
// default 1), glow_beat_sensitivity (0..1, default 0.7), glow_border_px (4..8,
// default 6), reduced_motion (bool, default false), accent_color ("album" or "#rrggbb",
// default "album": a fixed colour replaces the track's palette).

import {
  GlowModel, normStyle, edgeHeads, ringStops, ambientRingStops, ambientEdgeStops,
  fadeStops, fadeAt, cometAt, layerDepths, glowTone, vivid,
  DRIFT, DRIFT_WAVES, driftPath, driftLocate, driftLevel, driftWaveOffsets, driftColorShift, driftColorTable,
  BANDS, SOFT_PIECES, CORNER_BAND, bandBoxes,
  frameLook, frameKey, opacityCss, OutputPacer, outRate, frameRate,
} from "./glow.mjs";

const params = new URLSearchParams(location.search);
const wallpaper = params.get("wallpaper") === "1" && window.parent !== window;
const root = document.documentElement;
const glow = document.getElementById("glow");
// Four edge bands: the only boxes anything is drawn in.
const bandEls = Object.fromEntries(BANDS.map((k) => [k, document.querySelector(`.edge.${k}`)]));
// One palette layer per band per palette slot (two slots: the cross-fade).
const slots = [0, 1].map((i) => BANDS.map((k) => bandEls[k].querySelector(`.pal[data-slot="${i}"]`)));
const queryStyle = normStyle(params.get("style")) || "drift";
const model = new GlowModel({ style: queryStyle });

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

// -- configuration ---------------------------------------------------------------
function borderPx(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(Math.round(n), 4, 8) : null;
}
const queryBorder = borderPx(params.get("border")) ?? 6;
let settingsBorder = null;
let shownBorder = null;
function applyBorder() {
  const bw = settingsBorder ?? queryBorder;
  if (bw === shownBorder) return;
  shownBorder = bw;
  root.style.setProperty("--bw", `${bw}px`);
  measure();
}

const mq = matchMedia("(prefers-reduced-motion: reduce)");
const forcedReduced = params.get("motion") === "reduced";
let settingsReduced = false;
function applyReduced() {
  model.setReducedMotion(forcedReduced || settingsReduced || mq.matches);
  wake();
}
mq.addEventListener("change", applyReduced);

function handleSettings(s) {
  if (!s) return;
  settingsReduced = s.reduced_motion === true;
  settingsBorder = borderPx(s.glow_border_px);
  applyBorder();
  model.setStyle(normStyle(s.glow_style) || queryStyle); // switching cross-fades (GlowModel)
  model.setEnabled(s.glow_enabled !== false);
  model.setBrightness(typeof s.glow_brightness === "number" ? s.glow_brightness : 1);
  model.setBeatSensitivity(typeof s.glow_beat_sensitivity === "number" ? s.glow_beat_sensitivity : undefined);
  model.setAccent(s, performance.now());
  applyReduced();
}

// -- feed ----------------------------------------------------------------------------
function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  const now = performance.now();
  switch (msg.type) {
    case "snapshot":
      handleSettings(msg.settings);
      model.setConnected(!!msg.connected, now);
      model.setTrack(msg.track || null, now);
      model.setPlayback(!!(msg.playback && msg.playback.playing), now);
      break;
    case "status": model.setConnected(!!msg.connected, now); break;
    case "track": model.setTrack(msg.track || null, now); break;
    case "playback": model.setPlayback(!!msg.playing, now); break;
    case "settings": handleSettings(msg); break;
    case "audio":
      model.setAudio(msg, now);
      if (model.ignoresAudio() || model.isHidden(now) || model.isAudioSettled(now)) return; // audio changes nothing on screen
      // A beat starts the flare now; the level itself can wait for the next update.
      wake(model.lastBeatMs === now);
      return;
    default: return;
  }
  wake(true); // settings, a new track, a status change: show it at once
}

// -- layers ----------------------------------------------------------------------------
// Per palette slot (two, for the cross-fade) and per band: the border layers,
// then the comet layers, holding only the pieces that fall in that band. Soft
// layers have edge strips (.e) and corner squares (.k); see overlay.css.
const CORNERS = ["tl", "tr", "br", "bl"];
const COMETS = 2;           // opposite each other; the second a little dimmer
const COMET_ALPHA = [1, 0.7];
const el = (cls, tag = "div") => {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
};

// Which pieces of each layer fall in which band: the layout tables live in
// glow.mjs with the band boxes they are tested against.
const built = slots.map((palByBand) => {
  const bands = {};
  BANDS.forEach((band, bi) => {
    const s = { groups: {}, strips: {}, sprites: {}, corners: {} };
    for (const name of ["flare", "bloom", "halo"]) {
      const g = el(`grp ${name} mid soft`);
      for (const [tag, piece] of SOFT_PIECES[band]) g.appendChild(el(`${tag} ${piece}`));
      s.groups[name] = g;
      palByBand[bi].appendChild(g);
    }
    const core = el("grp core");
    core.appendChild(el(`e ${band}`));
    s.groups.core = core;
    palByBand[bi].appendChild(core);
    const makeEdgeMod = () => {
      const mod = el("mod");
      const taper = el("taper");
      const breath = el("breath");
      breath.appendChild(el("pool"));
      taper.appendChild(breath);
      mod.appendChild(taper);
      return mod;
    };
    for (const [key, cls] of [["abloom", "grp amb bloom mid soft"], ["ahalo", "grp amb halo mid soft"]]) {
      const g = el(cls);
      for (const [tag, piece] of SOFT_PIECES[band]) {
        const node = el(`${tag} ${piece}`);
        if (tag === "e") {
          node.appendChild(el("sh"));
          node.appendChild(makeEdgeMod());
        }
        g.appendChild(node);
      }
      s.groups[key] = g;
      palByBand[bi].appendChild(g);
    }
    const acore = el("grp amb core");
    const coreStrip = el(`e ${band}`);
    coreStrip.appendChild(el("sh"));
    coreStrip.appendChild(makeEdgeMod());
    acore.appendChild(coreStrip);
    s.groups.acore = acore;
    palByBand[bi].appendChild(acore);
    // Comets: a sprite per comet on the band's strip (faint tail -> bright head),
    // slid along it with translate; the glow layer adds a canvas per corner.
    for (const layer of ["cglow", "ccore"]) {
      const g = el(layer === "cglow" ? "grp comet cglow mid" : "grp comet ccore");
      const strip = el(`e ${band}`);
      s.strips[layer] = strip;
      s.sprites[layer] = [];
      for (let k = 0; k < COMETS; k++) {
        const c = el(`cm k${k}`);
        strip.appendChild(c);
        s.sprites[layer].push(c);
      }
      g.appendChild(strip);
      if (layer === "cglow") {
        for (const k of CORNER_BAND[band]) {
          const c = el(`kc ${k} vacant`, "canvas");
          g.appendChild(c);
          s.corners[k] = { node: c, ctx: c.getContext("2d"), img: null, active: false };
        }
      }
      s.groups[layer] = g;
      palByBand[bi].appendChild(g);
    }
    bands[band] = s;
  });
  return { bands };
});
const groups = (name) => built.flatMap((s) => BANDS.map((b) => s.bands[b].groups[name]));
const coreGroups = groups("core");
const haloGroups = groups("halo");
const bloomGroups = groups("bloom");
const flareGroups = groups("flare");
const acoreGroups = groups("acore");
const ahaloGroups = groups("ahalo");
const abloomGroups = groups("abloom");
const cometGroups = [...groups("ccore"), ...groups("cglow")];

// -- geometry and gradients -------------------------------------------------------------
// Inward falloff shared by every soft layer: --fade for the strips (0 at the
// edge -> layer depth), --rfade for the corners (radius from the inner corner
// point: value at radius r is the strip's value at depth (depth - r)).
const FADE = fadeStops(20);
const a4 = (x) => Math.max(0, x).toFixed(4);
root.style.setProperty("--fade", FADE.map(([t, a]) => `rgb(0 0 0 / ${a4(a)}) ${(t * 100).toFixed(2)}%`).join(", "));
root.style.setProperty("--rfade", FADE.slice().reverse().map(([t, a]) => `rgb(0 0 0 / ${a4(a)}) ${((1 - t) * 100).toFixed(2)}%`).join(", "));

let geo = null;
function measure() {
  const w = innerWidth;
  const h = innerHeight;
  const p = 2 * (w + h);
  const tail = Math.round(0.2 * p);
  const pad = Math.round(Math.max(24, 0.012 * p));
  const d = layerDepths(w, h, shownBorder ?? queryBorder);
  const bands = bandBoxes(w, h, shownBorder ?? queryBorder);
  geo = { w, h, p, tail, pad, bands, ...d };
  glow.style.setProperty("--cl", `${tail + pad}px`);
  glow.style.setProperty("--hf", `${((tail / (tail + pad)) * 100).toFixed(2)}%`);
  root.style.setProperty("--hd", `${bands.t.h}px`); // band depth: the deepest layer
  const cn = Math.ceil(d.bloom / CORNER_SCALE); // soft content: half resolution, scaled up
  for (const s of built) {
    for (const band of BANDS) {
      const b = s.bands[band];
      b.groups.halo.style.setProperty("--w", `${d.halo}px`);
      b.groups.bloom.style.setProperty("--w", `${d.bloom}px`);
      b.groups.flare.style.setProperty("--w", `${d.flare}px`);
      b.groups.ahalo.style.setProperty("--w", `${d.halo}px`);
      b.groups.abloom.style.setProperty("--w", `${d.bloom}px`);
      b.groups.cglow.style.setProperty("--w", `${d.bloom}px`);
      for (const k of Object.keys(b.corners)) {
        const c = b.corners[k];
        c.node.width = c.node.height = cn;
        c.img = c.ctx.createImageData(cn, cn); // reused every frame
        c.active = false; // resizing cleared it; hidden until a comet is in it
        c.node.classList.add("vacant");
      }
    }
  }
  cornerMaps = null;
  lastXform.clear();
  shownLook.fill(null);
  measureDrift(w, h);
}

// Per slot: the palette's border ring and comet colours, rebuilt when the
// palette or the size changes (a repaint, once).
const shownLook = [null, null];
const cometTables = [null, null];
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16} ${(n >> 8) & 255} ${n & 255} / ${a4(a)})`;
};
function applyLook(i, pal, sides = null) {
  const sidesKey = sides ? `${sides.top.join()}|${sides.right.join()}|${sides.bottom.join()}|${sides.left.join()}` : "";
  const bw = shownBorder ?? queryBorder;
  const key = `${pal.join()}|${sidesKey}|${geo.w}x${geo.h}|${bw}`;
  if (shownLook[i] === key) return;
  shownLook[i] = key;
  const ring = (tone) => {
    const { fromDeg, stops } = ringStops(pal, geo.w, geo.h, 200, 48, tone);
    return `conic-gradient(from ${fromDeg}deg at 50% 50%, ${stops.map(([c, deg]) => `${c} ${deg.toFixed(2)}deg`).join(", ")})`;
  };
  const ringCore = ring(undefined);
  const ringGlow = ring(glowTone);
  const ambRing = (tone) => {
    if (!sides) return tone ? ringGlow : ringCore;
    const { fromDeg, stops } = ambientRingStops(sides, geo.w, geo.h, 200, 96, tone);
    return `conic-gradient(from ${fromDeg}deg at 50% 50%, ${stops.map(([c, deg]) => `${c} ${deg.toFixed(2)}deg`).join(", ")})`;
  };
  const ambCore = ambRing(undefined);
  const ambGlow = ambRing(glowTone);
  const ambSrc = sides || pal;
  const edgeGrad = (edge, inset, tone) => {
    const { dir, stops } = ambientEdgeStops(ambSrc, edge, geo.w, geo.h, inset, 32, tone, 21);
    return `linear-gradient(${dir}, ${stops.map(([c, p]) => `${c} ${p.toFixed(2)}%`).join(", ")})`;
  };
  for (const s of slots[i]) {
    s.style.setProperty("--ring", ringCore);
    s.style.setProperty("--ring-glow", ringGlow);
    s.style.setProperty("--ring-amb-glow", ambGlow);
  }
  for (const band of BANDS) {
    const b = built[i].bands[band];
    const coreInset = band === "t" || band === "b" ? 0 : bw;
    b.groups.acore.style.setProperty("--amb-e", edgeGrad(band, coreInset, vivid));
    b.groups.ahalo.style.setProperty("--amb-e", edgeGrad(band, geo.halo, glowTone));
    b.groups.abloom.style.setProperty("--amb-e", edgeGrad(band, geo.bloom, glowTone));
  }
  // Comet sprite: tail end at 0, head at --hf, the light ahead fading out by 100 %.
  const { tail, pad } = geo;
  const len = tail + pad;
  const cs = [];
  for (let j = 0; j <= 24; j++) {
    const o = tail * (1 - (j / 24) ** 0.8);  // denser towards the head
    const [c, a] = cometAt(o, tail, pad, pal);
    cs.push(`${rgba(c, a)} ${(((tail - o) / len) * 100).toFixed(2)}%`);
  }
  for (let j = 1; j <= 6; j++) {
    const o = -pad * (j / 6);
    const [c, a] = cometAt(o, tail, pad, pal);
    cs.push(`${rgba(c, a)} ${(((tail - o) / len) * 100).toFixed(2)}%`);
  }
  for (const s of slots[i]) s.style.setProperty("--comet", cs.join(", "));
  // Lookup table for the corners: 1 px steps from `pad` ahead to the tail end,
  // r, g, b (0..255) and alpha (0..1).
  const n = tail + pad + 1;
  const rgb = new Uint8Array(n * 3);
  const alpha = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const [c, a] = cometAt(j - pad, tail, pad, pal);
    const v = parseInt(c.slice(1), 16);
    rgb[j * 3] = v >> 16;
    rgb[j * 3 + 1] = (v >> 8) & 255;
    rgb[j * 3 + 2] = v & 255;
    alpha[j] = a;
  }
  cometTables[i] = { rgb, alpha, n };
  driftTables[i] = { core: driftColorTable(pal, vivid), glow: driftColorTable(pal, glowTone) };
  driftLutVersion++;
}
addEventListener("resize", () => { measure(); wake(true); });

// -- drift style ----------------------------------------------------------------------
// Four slim edge canvases along the perimeter (middle of the screen untouched), one per
// band. Each pixel's light comes from the smooth field in glow.mjs (driftPath, driftLocate,
// driftShade): drawn by a small WebGL shader at the screen's full resolution, so the glow
// has no steps and the line stays crisp, for next to no main-thread work (a few numbers a
// frame). Without WebGL (or with ?drift=cpu) the same field is computed here, at a third of the
// resolution, into the canvas's pixels. The contexts are made the first time drift shows.
const DRIFT_WAVE_GLSL = DRIFT_WAVES
  .map((w, k) => `${w.amp.toFixed(4)} * sin(TAU * ${w.freq.toFixed(1)} * u + uOff[${k}])`)
  .join(" + ");
const DRIFT_VS = `attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
// The shader is driftLocate + driftLevel + driftShade (glow.mjs), line for line; the
// tests hold the two copies to the same numbers.
const DRIFT_FS = `precision highp float;
uniform vec2 uOrigin;   // the strip's top left, screen px
uniform vec2 uPx;       // one canvas pixel across and down, in screen px
uniform float uBufH;    // drawing buffer height, device px
uniform vec4 uRect;     // the line's rectangle: L, T, R, B
uniform vec4 uBox;      // cx, cy, W / 2 - r, H / 2 - r
uniform vec4 uPath;     // r, turn, perimeter, inner edge of the strips (from the line)
uniform vec4 uS;        // arc length where the bottom, left, top and right edges start
uniform vec4 uOff;      // wave offsets (driftWaveOffsets)
uniform float uBw;      // border scale (the setting over 6)
uniform float uShift;   // colour shift (driftColorShift)
uniform vec2 uW;        // palette weights
uniform sampler2D uLut; // 256 x 4: line colour 0, glow colour 0, line colour 1, glow colour 1
const float TAU = 6.283185307179586;
const float HALF_PI = 1.5707963267948966;
float edgeS(int e, vec2 q) {
  if (e == 0) return q.y >= uBox.y ? q.y - uBox.y : uS.w + (q.y - uRect.y - uPath.x);
  if (e == 1) return uS.x + (uRect.z - uPath.x - q.x);
  if (e == 2) return uS.y + (uRect.w - uPath.x - q.y);
  return uS.z + (q.x - uRect.x - uPath.x);
}
float cornerS(vec2 q, vec2 a, vec2 e, vec2 x, int fromE, int toE) {
  vec2 v = q - a;
  float t = clamp(atan(dot(v, x), dot(v, e) + 1e-6) / HALF_PI, 0.0, 1.0);
  float s0 = edgeS(fromE, a + e * uPath.y);
  float s1 = edgeS(toE, a + x * uPath.y);
  if (s1 < s0) s1 += uPath.z;
  return mix(s0, s1, t);
}
void main() {
  vec2 q = uOrigin + vec2(gl_FragCoord.x, uBufH - gl_FragCoord.y) * uPx;
  float aa = uPx.x;      // the line's anti-aliasing: one device pixel
  vec2 b = abs(q - uBox.xy) - uBox.zw;
  float d = -(length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - uPath.x);
  float turn = uPath.y;
  bool inR = q.x > uRect.z - turn, inL = q.x < uRect.x + turn;
  bool inB = q.y > uRect.w - turn, inT = q.y < uRect.y + turn;
  float s;
  if (inB && inR) s = cornerS(q, vec2(uRect.z - turn, uRect.w - turn), vec2(1.0, 0.0), vec2(0.0, 1.0), 0, 1);
  else if (inB && inL) s = cornerS(q, vec2(uRect.x + turn, uRect.w - turn), vec2(0.0, 1.0), vec2(-1.0, 0.0), 1, 2);
  else if (inT && inL) s = cornerS(q, vec2(uRect.x + turn, uRect.y + turn), vec2(-1.0, 0.0), vec2(0.0, -1.0), 2, 3);
  else if (inT && inR) s = cornerS(q, vec2(uRect.z - turn, uRect.y + turn), vec2(0.0, -1.0), vec2(1.0, 0.0), 3, 0);
  else {
    float dr = uRect.z - q.x, dl = q.x - uRect.x, db = uRect.w - q.y, dt = q.y - uRect.y;
    float m = min(min(dr, dl), min(db, dt));
    s = m == dr ? edgeS(0, q) : m == db ? edgeS(1, q) : m == dl ? edgeS(2, q) : edgeS(3, q);
  }
  float u = fract(s / uPath.z);
  float level = clamp((${DRIFT_WAVE_GLSL} + 0.62) / 1.32, 0.0, 1.0);
  float alpha = 0.015 + 0.985 * pow(level, 1.5);
  float hw = (0.35 + 2.85 * pow(level, 1.15)) * uBw;
  float ad = abs(d);
  float beyond = max(0.0, ad - hw);
  float sigma = 2.0 + 1.6 * hw, reach = 3.0 + 1.6 * hw;
  float glowA = alpha * (0.7 * exp(-(beyond / sigma) * (beyond / sigma)) + 0.3 * exp(-beyond / reach));
  if (d > 0.0) glowA *= 1.0 - smoothstep(uPath.w - 12.0, uPath.w, d);
  float coreA = clamp((hw - ad) / aa + 0.5, 0.0, 1.0) * alpha;
  float hot = clamp(1.0 - ad / max(hw * 0.7, aa), 0.0, 1.0) * level * 0.5;
  float f = fract(u - uShift) + 0.5 / 256.0;
  vec3 lineC = uW.x * texture2D(uLut, vec2(f, 0.125)).rgb + uW.y * texture2D(uLut, vec2(f, 0.625)).rgb;
  vec3 glowC = uW.x * texture2D(uLut, vec2(f, 0.375)).rgb + uW.y * texture2D(uLut, vec2(f, 0.875)).rgb;
  lineC = mix(lineC, vec3(1.0), hot);
  // The line over its glow, screen-blended (premultiplied), dithered so the long soft
  // falloff shows no 8-bit bands.
  vec3 rgb = 1.0 - (1.0 - glowC * glowA) * (1.0 - lineC * coreA);
  float a = 1.0 - (1.0 - glowA) * (1.0 - coreA);
  float n = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  a = clamp(a + n, 0.0, 1.0);
  gl_FragColor = vec4(clamp(rgb + n, 0.0, a), a);
}`;
const DRIFT_UNIFORMS = ["uOrigin", "uPx", "uBufH", "uRect", "uBox", "uPath", "uS", "uOff", "uBw", "uShift", "uW", "uLut"];
const DRIFT_CPU_SCALE = 1 / 3; // the fallback's resolution (the compositor scales it up smoothly)
const driftMode = params.get("drift"); // "cpu": skip WebGL (to compare); anything else: WebGL when there is one
const driftTables = [null, null];
let driftLutVersion = 0;     // bumped when a palette's colours change: each strip re-uploads
const driftNodes = Object.fromEntries(BANDS.map((k) => [k, document.querySelector(`.de.${k}`)]));
let driftP = null;           // the line (driftPath), null when the screen is too small
let driftStrips = [];
let driftGpu = true;         // every strip has WebGL (decides the update rate)

function measureDrift(vw, vh) {
  const D = Math.min(DRIFT.depth, Math.floor(Math.min(vw, vh) / 16) * 8);
  driftP = D >= 16 ? driftPath(vw, vh) : null;
  if (!driftP) { driftStrips.forEach((st) => { st.w = 0; }); return; }
  const specs = [
    { key: "t", x: 0, y: 0, w: vw, h: D },
    { key: "b", x: 0, y: vh - D, w: vw, h: D },
    { key: "l", x: 0, y: D, w: D, h: vh - 2 * D },
    { key: "r", x: vw - D, y: D, w: D, h: vh - 2 * D },
  ];
  const old = Object.fromEntries(driftStrips.map((st) => [st.key, st]));
  driftStrips = specs.map((sp) => {
    const node = driftNodes[sp.key];
    // The canvas sits in its band, so its offsets are band-relative.
    node.style.left = `${sp.x - geo.bands[sp.key].x}px`; node.style.top = `${sp.y - geo.bands[sp.key].y}px`;
    node.style.width = `${sp.w}px`; node.style.height = `${sp.h}px`;
    const st = Object.assign(old[sp.key] || { node, gfx: null }, sp);
    sizeStrip(st);
    return st;
  });
}

// The canvas's pixels: the screen's own (up to 2x) for WebGL, a third for the fallback.
function sizeStrip(st) {
  const scale = st.gfx?.cpu ? DRIFT_CPU_SCALE : Math.min(devicePixelRatio || 1, 2);
  const bw = Math.max(1, Math.round(st.w * scale)), bh = Math.max(1, Math.round(st.h * scale));
  if (st.node.width !== bw) st.node.width = bw;
  if (st.node.height !== bh) st.node.height = bh;
  st.px = st.w / bw; // screen px per canvas pixel, across
  st.py = st.h / bh; // and down
  if (st.gfx?.cpu) cpuStripMaps(st);
}

function initGpu(node) {
  if (driftMode === "cpu") return null;
  let gl = null;
  try {
    gl = node.getContext("webgl", {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: "low-power",
      // A software WebGL would cost more than the fallback below.
      failIfMajorPerformanceCaveat: driftMode !== "gpu",
    });
  } catch { gl = null; }
  if (!gl) return null;
  const g = { gl, lost: gl.isContextLost(), failed: false, lut: -1 };
  // A shader that will not build (now, or after the GPU comes back): the strip goes over to the
  // CPU copy on a fresh canvas (this one has a WebGL context, so it can never take a 2D one).
  if (!g.lost) g.failed = !buildGpu(g);
  node.addEventListener("webglcontextlost", (e) => { e.preventDefault(); g.lost = true; });
  node.addEventListener("webglcontextrestored", () => {
    g.lost = false;
    g.failed = !buildGpu(g);
    g.lut = -1;
    wake(true);
  });
  return g;
}

// The strip's canvas swapped for a fresh one drawn by the CPU copy (opacity and classes come along).
function stripToCpu(st) {
  const fresh = st.node.cloneNode(false);
  st.node.replaceWith(fresh);
  layers.drift[BANDS.indexOf(st.key)] = fresh;
  driftNodes[st.key] = fresh;
  st.node = fresh;
  st.gfx = { cpu: true, ctx: fresh.getContext("2d") };
  sizeStrip(st);
}

function buildGpu(g) {
  const { gl } = g;
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, DRIFT_VS), fs = shader(gl.FRAGMENT_SHADER, DRIFT_FS);
  if (!vs || !fs) return false;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);  // the palette runs round
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  g.loc = Object.fromEntries(DRIFT_UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)]));
  gl.uniform1i(g.loc.uLut, 0);
  return true;
}

// The four rows of the colour table: line and glow colours for both palette slots.
const lutPixels = new Uint8Array(256 * 4 * 4);
function fillLut() {
  lutPixels.fill(0);
  for (let slot = 0; slot < 2; slot++) {
    const t = driftTables[slot];
    if (!t) continue;
    for (const [row, rgb] of [[slot * 2, t.core], [slot * 2 + 1, t.glow]]) {
      for (let i = 0; i < 256; i++) {
        const o = (row * 256 + i) * 4;
        lutPixels[o] = rgb[i * 3]; lutPixels[o + 1] = rgb[i * 3 + 1]; lutPixels[o + 2] = rgb[i * 3 + 2]; lutPixels[o + 3] = 255;
      }
    }
  }
  return lutPixels;
}

function drawGpu(st, f) {
  const g = st.gfx, { gl, loc } = g, p = driftP;
  if (g.lut !== driftLutVersion) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.lut());
    g.lut = driftLutVersion;
  }
  gl.viewport(0, 0, st.node.width, st.node.height);
  gl.uniform2f(loc.uOrigin, st.x, st.y);
  gl.uniform2f(loc.uPx, st.px, st.py);
  gl.uniform1f(loc.uBufH, st.node.height);
  gl.uniform4f(loc.uRect, p.L, p.T, p.R, p.B);
  gl.uniform4f(loc.uBox, p.cx, p.cy, p.W / 2 - p.r, p.H / 2 - p.r);
  gl.uniform4f(loc.uPath, p.r, p.turn, p.perim, DRIFT.depth - DRIFT.margin);
  gl.uniform4f(loc.uS, p.sB, p.sL, p.sT, p.sR);
  gl.uniform4fv(loc.uOff, f.offsets);
  gl.uniform1f(loc.uBw, f.bw);
  gl.uniform1f(loc.uShift, f.shift);
  gl.uniform2f(loc.uW, f.w0, f.w1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

// The fallback: where each canvas pixel is on the line (u, d), worked out once per size.
function cpuStripMaps(st) {
  const { width: cw, height: ch } = st.node;
  st.gfx.u = new Float32Array(cw * ch);
  st.gfx.d = new Float32Array(cw * ch);
  st.gfx.img = st.gfx.ctx.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const { u, d } = driftLocate(driftP, st.x + (x + 0.5) * st.px, st.y + (y + 0.5) * st.py);
      st.gfx.u[y * cw + x] = u;
      st.gfx.d[y * cw + x] = d;
    }
  }
}

// Per frame, everything that depends only on u, at CPU_N steps round the line (about 2 px
// apart): the per-pixel work is then two exponentials and a blend.
const CPU_N = 4096;
const cpuTab = {
  alpha: new Float32Array(CPU_N), hw: new Float32Array(CPU_N), sigma: new Float32Array(CPU_N),
  reach: new Float32Array(CPU_N), hot: new Float32Array(CPU_N),
  line: new Float32Array(CPU_N * 3), glow: new Float32Array(CPU_N * 3),
};
function fillCpuTable(f) {
  const t0 = driftTables[0], t1 = driftTables[1];
  for (let i = 0; i < CPU_N; i++) {
    const u = i / CPU_N;
    const level = driftLevel(u, f.offsets);
    const hw = (0.35 + 2.85 * Math.pow(level, 1.15)) * f.bw;
    cpuTab.alpha[i] = 0.015 + 0.985 * Math.pow(level, 1.5);
    cpuTab.hw[i] = hw;
    cpuTab.sigma[i] = 2.0 + 1.6 * hw;
    cpuTab.reach[i] = 3.0 + 1.6 * hw;
    cpuTab.hot[i] = level * 0.5;
    // Between the table's two nearest steps, as the shader's texture lookup blends them.
    const x = ((((u - f.shift) % 1) + 1) % 1) * 256, x0 = Math.min(255, x | 0), t = x - x0;
    const j = x0 * 3, k = ((x0 + 1) % 256) * 3;
    const at = (tab, c) => tab[j + c] + (tab[k + c] - tab[j + c]) * t;
    for (let c = 0; c < 3; c++) {
      cpuTab.line[i * 3 + c] = ((t0 ? at(t0.core, c) * f.w0 : 0) + (t1 ? at(t1.core, c) * f.w1 : 0)) / 255;
      cpuTab.glow[i * 3 + c] = ((t0 ? at(t0.glow, c) * f.w0 : 0) + (t1 ? at(t1.glow, c) * f.w1 : 0)) / 255;
    }
  }
}

// driftShade per pixel, from the table (the same formulas).
const DRIFT_INNER = DRIFT.depth - DRIFT.margin;
function drawCpu(st) {
  const { u: us, d: ds, img, ctx } = st.gfx;
  const px = img.data, aa = st.px;
  const { alpha, hw: hws, sigma, reach, hot: hots, line, glow: glowC } = cpuTab;
  for (let i = 0, o = 0; i < us.length; i++, o += 4) {
    const n = (us[i] * CPU_N) | 0, d = ds[i], ad = d < 0 ? -d : d;
    const al = alpha[n], hw = hws[n];
    const beyond = ad > hw ? ad - hw : 0;
    const z = beyond / sigma[n];
    let ga = al * (0.7 * Math.exp(-z * z) + 0.3 * Math.exp(-beyond / reach[n]));
    if (d > DRIFT_INNER - 12) {
      const t = d >= DRIFT_INNER ? 1 : (d - DRIFT_INNER + 12) / 12;
      ga *= 1 - t * t * (3 - 2 * t);
    }
    let ca = (hw - ad) / aa + 0.5;
    ca = (ca < 0 ? 0 : ca > 1 ? 1 : ca) * al;
    let h = 1 - ad / Math.max(hw * 0.7, aa);
    h = (h < 0 ? 0 : h) * hots[n];
    const a = 1 - (1 - ga) * (1 - ca);
    if (a <= 0) { px[o + 3] = 0; continue; }
    for (let c = 0; c < 3; c++) {
      const l = line[n * 3 + c] + (1 - line[n * 3 + c]) * h;
      px[o + c] = ((1 - (1 - glowC[n * 3 + c] * ga) * (1 - l * ca)) / a) * 255; // straight colour
    }
    px[o + 3] = a * 255;
  }
  ctx.putImageData(img, 0, 0);
}

function renderDrift(out) {
  if (!driftP) return;
  const [w0, w1] = out.weights;
  const active0 = !!(out.palettes[0] && driftTables[0]) && w0 > 0.001;
  const active1 = !!(out.palettes[1] && driftTables[1]) && w1 > 0.001;
  if (!active0 && !active1) return;
  const offsets = driftWaveOffsets(out.driftPos, out.driftTimeMs, out.driftPhases);
  const f = {
    offsets,
    shift: driftColorShift(out.driftPos, out.driftTimeMs),
    bw: (shownBorder ?? queryBorder) / 6,
    w0: active0 && active1 ? w0 : active0 ? 1 : 0,
    w1: active0 && active1 ? w1 : active1 ? 1 : 0,
    lut: fillLut,
  };
  let cpuReady = false;
  let gpu = true;
  for (const st of driftStrips) {
    if (!st.w || !st.h) continue;
    if (!st.gfx) {
      st.gfx = initGpu(st.node) || { cpu: true, ctx: st.node.getContext("2d") };
      sizeStrip(st);
    }
    if (st.gfx.failed) stripToCpu(st);
    if (!st.gfx.cpu) {
      if (st.gfx.lost) gpu = false;
      else drawGpu(st, f);
      continue;
    }
    gpu = false;
    if (!cpuReady) { fillCpuTable(f); cpuReady = true; }
    drawCpu(st);
  }
  driftGpu = gpu;
}

// -- comets (orbit style) -----------------------------------------------------------
// Positions are in "edge coordinates": u = distance of the head along the
// edge's direction of travel from its starting corner (edgeHeads). A sprite
// covers [u - tail, u + pad] there. The border line's strips: top and bottom
// span the whole edge, left and right [bw, len - bw]; the glow's strips span
// [depth, len - depth] and the corners are small canvases (drawCorners).
const lastXform = new Map();
const lastVacant = new Map();
function placeSprites(si, layer, heads, inset) {
  const { w, h, tail, pad } = geo;
  const used = { t: false, r: false, b: false, l: false };
  for (let k = 0; k < COMETS; k++) {
    for (const e of BANDS) {
      const len = e === "t" || e === "b" ? w : h;
      const lo = layer === "ccore" && (e === "t" || e === "b") ? 0 : inset; // strip span in edge coordinates
      const hi = len - lo;
      let u = heads[k][e];
      if (u > geo.p - pad) u -= geo.p; // about to enter this edge: its leading light already shows
      let tf;
      if (u - tail >= hi || u + pad <= lo) tf = "translate3d(-99999px,0,0)";
      else {
        used[e] = true;
        // sprite's near end along the strip's own x/y axis
        const pos = (e === "t" || e === "r" ? u - tail : len - u - pad) - lo;
        tf = e === "t" || e === "b" ? `translate3d(${pos.toFixed(1)}px,0,0)` : `translate3d(0,${pos.toFixed(1)}px,0)`;
      }
      const key = `${si}${layer}${e}${k}`;
      if (lastXform.get(key) === tf) continue;
      lastXform.set(key, tf);
      built[si].bands[e].sprites[layer][k].style.transform = tf;
    }
  }
  // A strip with no comet on it is hidden, so the compositor skips it.
  for (const e of BANDS) {
    const key = `${si}${layer}${e}`;
    if (lastVacant.get(key) === !used[e]) continue;
    lastVacant.set(key, !used[e]);
    built[si].bands[e].strips[layer].classList.toggle("vacant", !used[e]);
  }
}

// Corners of the comet glow: a small canvas per corner, filled pixel by
// pixel while a comet passes (into a reused buffer: no garbage per frame).
// Inside a corner square the comet runs on quarter circles round the square's
// inner corner point: the direction towards the edge before the corner is
// perimeter position (corner - depth), the one towards the edge after it
// (corner + depth), linear in angle between; the fade is the same radial one
// as the border's corners. Per pixel, both are looked up from maps made once
// per size. (Only one comet can be in a corner at a time: they are half the
// perimeter apart.)
const CORNER_GEO = {   // perimeter position of the corner; inner point; directions before / after
  tr: { s: (w) => w,          at: (d) => [0, d], before: [0, -1], after: [1, 0] },
  br: { s: (w, h) => w + h,   at: () => [0, 0],  before: [1, 0],  after: [0, 1] },
  bl: { s: (w, h) => 2 * w + h, at: (d) => [d, 0], before: [0, 1], after: [-1, 0] },
  tl: { s: () => 0,           at: (d) => [d, d], before: [-1, 0], after: [0, -1] },
};
const CORNER_SCALE = 2;  // corner canvases are drawn at half resolution (the glow is soft)
let cornerMaps = null; // corner -> {soff: Float32Array (perimeter offset per pixel), fade: Float32Array}
function makeCornerMaps(d) {
  const maps = {};
  const n = Math.ceil(d / CORNER_SCALE);
  const f = d / n; // screen px per canvas px
  for (const k of CORNERS) {
    const g = CORNER_GEO[k];
    const [cx, cy] = g.at(d);
    const soff = new Float32Array(n * n);
    const fade = new Float32Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const vx = (x + 0.5) * f - cx;
        const vy = (y + 0.5) * f - cy;
        const q = clamp(Math.atan2(vx * g.after[0] + vy * g.after[1], vx * g.before[0] + vy * g.before[1]) / (Math.PI / 2), 0, 1);
        soff[y * n + x] = -d + q * 2 * d;
        fade[y * n + x] = fadeAt(1 - Math.hypot(vx, vy) / d);
      }
    }
    maps[k] = { soff, fade };
  }
  return maps;
}

function drawCorners(si, phase) {
  const { w, h, p, tail, pad, bloom: d } = geo;
  const table = cometTables[si];
  if (!table) return;
  for (const band of BANDS) for (const k of CORNER_BAND[band]) {
    const c = built[si].bands[band].corners[k];
    const sc = CORNER_GEO[k].s(w, h);
    let live = -1;
    let off = 0;
    for (let m = 0; m < COMETS && live < 0; m++) {
      off = ((phase + m / COMETS) * p - sc) % p; // head relative to the corner, wrapped to (-p/2, p/2]
      if (off > p / 2) off -= p;
      if (off <= -p / 2) off += p;
      if (off - tail < d && off + pad > -d) live = m;
    }
    if (live < 0) {
      if (c.active) {
        c.active = false;
        c.node.classList.add("vacant");
      }
      continue;
    }
    if (!c.active) {
      c.active = true;
      c.node.classList.remove("vacant");
    }
    cornerMaps ||= makeCornerMaps(d);
    const { soff, fade } = cornerMaps[k];
    const px = c.img.data;
    const { rgb, alpha, n } = table;
    const kA = 255 * COMET_ALPHA[live];
    for (let i = 0, j = 0; i < soff.length; i++, j += 4) {
      const idx = (off - soff[i] + pad + 0.5) | 0; // distance behind the head, + pad (|0: no Math.round)
      if (!(idx >= 0 && idx < n) || fade[i] === 0) {
        px[j + 3] = 0;
        continue;
      }
      px[j] = rgb[idx * 3];
      px[j + 1] = rgb[idx * 3 + 1];
      px[j + 2] = rgb[idx * 3 + 2];
      px[j + 3] = alpha[idx] * fade[i] * kA;
    }
    c.ctx.putImageData(c.img, 0, 0);
  }
}

function placeComets(si, phase) {
  const heads = [];
  for (let k = 0; k < COMETS; k++) heads.push(edgeHeads(phase + k / COMETS, geo.w, geo.h));
  placeSprites(si, "ccore", heads, shownBorder ?? queryBorder);
  placeSprites(si, "cglow", heads, geo.bloom);
  drawCorners(si, phase);
}

// -- rendering -----------------------------------------------------------------------
// Opacity is written straight onto the composited layers (not through
// inherited custom properties, which would restyle every strip), and only when
// its byte changed (1/255). frameLook (glow.mjs) owns the look's formulas and
// rounds them, so the same picture is the same numbers: a frame that would write
// the values already on screen writes nothing, and the compositor has no reason
// to draw a new frame.
const layers = { vis: [glow], core: coreGroups, halo: haloGroups, bloom: bloomGroups,
  flare: flareGroups, acore: acoreGroups, ahalo: ahaloGroups, abloom: abloomGroups,
  ccore: groups("ccore"), cglow: groups("cglow"), drift: BANDS.map((k) => driftNodes[k]),
  w0: slots[0], w1: slots[1] };
const written = new Map();
function setOpacity(name, q) {
  if (written.get(name) === q) return;
  written.set(name, q);
  const s = opacityCss(q);
  for (const e of layers[name]) e.style.opacity = s;
}

// The layers' opacities and flags for one look (frameLook in glow.mjs).
function applyFrame(look) {
  glow.classList.toggle("off", look.off);
  glow.classList.toggle("reduced", look.reduced);
  setOpacity("vis", look.vis);
  if (look.off) return;
  setOpacity("core", look.core);
  setOpacity("halo", look.halo);
  setOpacity("bloom", look.bloom);
  setOpacity("flare", look.flare);
  setOpacity("acore", look.acore);
  setOpacity("ahalo", look.ahalo);
  setOpacity("abloom", look.abloom);
  setOpacity("ccore", look.ccore);
  setOpacity("cglow", look.cglow);
  setOpacity("drift", look.drift);
  setOpacity("w0", look.w0);
  setOpacity("w1", look.w1);
  // A layer at 0 is hidden as well as transparent, so the compositor skips it.
  for (const g of coreGroups) g.classList.toggle("idle", look.core === 0);
  for (const g of haloGroups) g.classList.toggle("idle", look.halo === 0);
  for (const g of bloomGroups) g.classList.toggle("idle", look.bloom === 0);
  for (const g of flareGroups) g.classList.toggle("idle", look.flare === 0);
  for (const g of acoreGroups) g.classList.toggle("idle", look.acore === 0);
  for (const g of ahaloGroups) g.classList.toggle("idle", look.ahalo === 0);
  for (const g of abloomGroups) g.classList.toggle("idle", look.abloom === 0);
  for (const g of cometGroups) g.classList.toggle("idle", look.ccore === 0);
  glow.classList.toggle("drift-off", look.drift === 0);
  // Both palettes on screen: only then do the two palette layers have to add up
  // (plus-lighter, a layer of its own in each band). With one palette, drawing
  // it plainly is exactly the same picture.
  glow.classList.toggle("xfade", look.xfade);
  glow.classList.toggle("empty0", look.empty0);
  glow.classList.toggle("empty1", look.empty1);
}

let shownFrame = null;
function render(out) {
  const look = frameLook(out);
  const key = frameKey(look);
  if (key !== shownFrame) {
    shownFrame = key;
    applyFrame(look);
  }
  if (look.off) return; // faded out: nothing to move, and the layers are hidden
  out.palettes.forEach((pal, i) => {
    if (pal) applyLook(i, pal, out.sides ? out.sides[i] : null);
  });
  // Motion is separate from the look: it changes while the look holds, and each
  // writer skips what has not moved (lastXform, lastVacant).
  if (look.ccore > 0) {
    out.palettes.forEach((pal, i) => { if (pal && out.weights[i] > 0.001) placeComets(i, out.phase); });
  }
  if (look.drift > 0) renderDrift(out);
}

// At most OUT_RATE updates a second (20 unless ?rate= says otherwise), also on
// 144/240 Hz screens: the glow follows the beat and the palette, not the refresh
// rate, and every update costs the GPU the area it lights. Each update lands on
// the first screen frame it is due, and the model is stepped by the real time
// since the last one: its springs are solved exactly (glow.mjs), so a coarser
// step draws the same curve with fewer values in between. A beat, a settings
// change, a finished resize or a window coming back force the next frame, so
// nothing that starts suddenly is late.
//
// A beat is the one thing the cap would step over: its flare is held for 80 ms
// and its wave runs from 40 to 150 ms after it, so at 5 updates a second a beat
// landing just after an update would fall entirely between two of them. For 300 ms
// after a beat (out.beatLive) every screen frame updates instead, so the flare and
// the wave are the ones the screen's own rate shows; the cap takes over again at
// once, and what orbit's push still has to ease is drawn at the cap's rate, from the
// exact values the burst left. The beat's own time also cuts the interval it landed
// in (GlowModel.step), so the first frame after a beat does not carry the whole
// interval before it.
const baseRate = outRate(params.get("rate"));
const pacer = new OutputPacer(baseRate);
let rafId = 0;       // the next screen frame (0: not asked for)
let wakeTimer = 0;   // the wait before it, between two updates (0: none)
let pending = false; // a frame is scheduled one way or the other
let forced = false;  // and it may not wait for the pacer (a beat, a settings change, ...)
let pauseTimer = 0;  // wakes the loop when the 5 s pause timer runs out
let lastOut = null;
let frames = 0;      // updates written since load (diagnostics)
function wake(force = false) {
  clearTimeout(pauseTimer);
  if (force) forced = true;
  if (pending) {
    if (!force || rafId) return; // already due at the next screen frame
    clearTimeout(wakeTimer);
    wakeTimer = 0;
  }
  pending = true;
  if (wallpaper) return; // The look draws the glow in its own frames (shared/wallpaper-glow.js).
  const wait = force ? 0 : pacer.waitMs(performance.now());
  if (wait > 1) wakeTimer = setTimeout(() => { wakeTimer = 0; rafId = requestAnimationFrame(frame); }, wait);
  else rafId = requestAnimationFrame(frame);
}
const trace = params.get("trace") === "1" ? [] : null;
let traceBeat = -Infinity;
function frame() {
  rafId = 0;
  wakeTimer = 0;
  pending = false;
  forced = false;
  if (document.hidden) return; // nothing is on screen: visibilitychange wakes the loop
  const now = performance.now();
  pacer.mark(now);
  frames++;
  const out = model.step(now);
  lastOut = out;
  render(out);
  if (trace) {
    trace.push([Math.round(now), +out.visibility.toFixed(3), +out.brightness.toFixed(3), +out.flare.toFixed(3),
      +out.wave.toFixed(3),
      +out.weights[0].toFixed(3), model.lastBeatMs !== traceBeat ? 1 : 0,
      +out.orbit.toFixed(3), +out.phase.toFixed(4), +out.speed.toFixed(3)]);
    traceBeat = model.lastBeatMs;
    if (trace.length > 4000) trace.splice(0, 1000);
  }
  // Drift is all motion: drawn by the GPU, it glides at up to 60 updates a second (a few
  // uniforms a frame on the main thread). ?rate= still decides, for comparing.
  pacer.setRate(frameRate(out, { gpu: driftGpu && driftP !== null, base: baseRate, fixed: params.has("rate") }));
  if (!out.settled) {
    wake(out.beatLive);  // a beat: every screen frame for beatShowMs after it
  } else if (!wallpaper && out.wakeAtMs !== null) {
    pauseTimer = setTimeout(wake, Math.max(0, out.wakeAtMs - performance.now()) + 20);
  }
}

// For inspection from the main process (smoke tests and the perf tools).
window.__glow = {
  model, trace,
  get lastOut() { return lastOut; },
  get running() { return pending; },
  get rate() { return pacer.rateHz; },   // updates a second
  get frames() { return frames; },       // updates written so far
  frame() { wake(true); },               // show the model's state now (dev tools)
  setStyle(s) { model.setStyle(s); wake(true); }, // dev: live style switch (as a settings change would)
};

applyBorder();
applyReduced();
// A hidden window (the screen off, the display not drawing) needs no frames; coming
// back shows the current state at once instead of waiting out the update interval.
document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(true); });
if (wallpaper) {
  window.afterglowWallpaperGlow = {
    handle,
    // The host calls this every one of its frames: the pacer keeps the glow at its own rate
    // there too, unless the update may not wait (forced: a beat, a settings change).
    draw() {
      const now = performance.now();
      const wakeAt = lastOut?.wakeAtMs;
      if ((pending && (forced || pacer.due(now))) || (!pending && wakeAt != null && now >= wakeAt)) frame();
    },
  };
} else if (window.afterglowOverlay) {
  window.afterglowOverlay.onMessage(handle);
  window.afterglowOverlay.ready();
}
