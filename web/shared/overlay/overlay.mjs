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
// ?rate=5..60 (updates a second, default OUT_RATE; for comparing on one machine).
//
// Settings message fields read (all optional): glow_style ("orbit" | "pulse" | "drift" | "ambient",
// default "orbit"), glow_enabled (bool, default true), glow_brightness (0..1,
// default 1), glow_beat_sensitivity (0..1, default 0.7), glow_border_px (4..8,
// default 6), reduced_motion (bool, default false), accent_color ("album" or "#rrggbb",
// default "album": a fixed colour replaces the track's palette).

import {
  GlowModel, normStyle, edgeHeads, ringStops, ambientRingStops, ambientEdgeStops,
  fadeStops, fadeAt, cometAt, layerDepths, glowTone, vivid, mixOklab, driftSample,
  BANDS, SOFT_PIECES, CORNER_BAND, bandBoxes,
  frameLook, frameKey, opacityCss, OutputPacer, outRate,
} from "./glow.mjs";

const params = new URLSearchParams(location.search);
const wallpaper = params.get("wallpaper") === "1" && window.parent !== window;
const root = document.documentElement;
const glow = document.getElementById("glow");
// Four edge bands: the only boxes anything is drawn in.
const bandEls = Object.fromEntries(BANDS.map((k) => [k, document.querySelector(`.edge.${k}`)]));
// One palette layer per band per palette slot (two slots: the cross-fade).
const slots = [0, 1].map((i) => BANDS.map((k) => bandEls[k].querySelector(`.pal[data-slot="${i}"]`)));
const queryStyle = normStyle(params.get("style")) || "orbit";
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
  driftTables[i] = { core: buildDriftLut(pal, vivid), glow: buildDriftLut(pal, glowTone) };
}
addEventListener("resize", () => { measure(); wake(true); });

// -- drift style ----------------------------------------------------------------------
// Four slim edge canvases along the perimeter (middle of the screen untouched),
// painted from two tiny offscreen blur strips (0.25x and 0.5x) plus crisp core.
const DRIFT_TAU = Math.PI * 2;
const DRIFT_MARGIN = 6;
const DRIFT_RADIUS = 14;
const DRIFT_PAD = 24;
const ALPHA_STR = Array.from({ length: 1001 }, (_, i) => `${(i / 1000).toFixed(3)})`);
const driftTables = [null, null];
const driftNodes = Object.fromEntries(BANDS.map((k) => [k, document.querySelector(`.de.${k}`)]));
const makeScratch = () => { const c = document.createElement("canvas"); return { c, ctx: c.getContext("2d") }; };
const driftScratch = {
  h2: makeScratch(), h3: makeScratch(),
  v2: makeScratch(), v3: makeScratch(),
};
let driftGeom = [];
let driftHw = new Float32Array(0);
let driftStopIdx = new Int32Array(0);
let driftStopAng = new Float64Array(0);
let driftCoreStr = [];
let driftGlowStr = [];
let driftStrips = [];
let driftDpr = 1;

function buildDriftLut(palette, tone) {
  const pal = palette.map(tone);
  const rgb = new Uint8Array(256 * 3);
  const prefix = new Array(256);
  for (let i = 0; i < 256; i++) {
    const seg = (i / 256) * 3;
    const j = Math.min(2, Math.floor(seg));
    const v = parseInt(mixOklab(pal[j], pal[(j + 1) % 3], seg - j).slice(1), 16);
    const r = v >> 16, g = (v >> 8) & 255, b = v & 255;
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
    prefix[i] = `rgba(${r},${g},${b},`;
  }
  return { rgb, prefix };
}

function measureDrift(vw, vh) {
  driftGeom = [];
  driftStrips = [];
  const w = vw - DRIFT_MARGIN * 2, h = vh - DRIFT_MARGIN * 2;
  if (w <= 40 || h <= 40) return;
  const r = Math.min(DRIFT_RADIUS, w * 0.45, h * 0.45);
  const l = DRIFT_MARGIN, t = DRIFT_MARGIN, cx = vw * 0.5, cy = vh * 0.5, raw = [];
  const line = (x0, y0, x1, y1, nx, ny) => {
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 24));
    for (let i = 0; i < n; i++) raw.push([x0 + (x1 - x0) * (i / n), y0 + (y1 - y0) * (i / n), nx, ny]);
  };
  const arc = (ax, ay, a0) => {
    const n = Math.max(4, Math.round((Math.PI * 0.5 * r) / 2));
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 0.5, nx = Math.cos(a), ny = Math.sin(a);
      raw.push([ax + r * nx, ay + r * ny, nx, ny]);
    }
  };
  line(l + w, cy, l + w, t + h - r, 1, 0);   arc(l + w - r, t + h - r, 0);
  line(l + w - r, t + h, l + r, t + h, 0, 1); arc(l + r, t + h - r, Math.PI * 0.5);
  line(l, t + h - r, l, t + r, -1, 0);        arc(l + r, t + r, Math.PI);
  line(l + r, t, l + w - r, t, 0, -1);        arc(l + w - r, t + r, Math.PI * 1.5);
  line(l + w, t + r, l + w, cy, 1, 0);

  let perim = 0, prevAng = 0;
  const dists = raw.map((p, i) => {
    const q = raw[(i + 1) % raw.length], d = perim;
    perim += Math.hypot(q[0] - p[0], q[1] - p[1]);
    return d;
  });
  driftGeom = raw.map((p, i) => {
    const ang = Math.max(prevAng, i === 0 ? 0 : ((Math.atan2(p[1] - cy, p[0] - cx) / DRIFT_TAU) + 1) % 1);
    prevAng = ang;
    return [p[0], p[1], p[2], p[3], dists[i] / perim, ang];
  });
  driftHw = new Float32Array(driftGeom.length);

  // Place gradient stops about every 24 px along straight edges and finely round corners.
  const stopIdxList = [];
  let lastDist = -Infinity, lastAng = -Infinity;
  for (let i = 0; i < driftGeom.length; i++) {
    const ang = driftGeom[i][5];
    if (i === 0 || dists[i] - lastDist >= 24 || ang - lastAng >= 0.004) {
      stopIdxList.push(i);
      lastDist = dists[i];
      lastAng = ang;
    }
  }
  driftStopIdx = Int32Array.from(stopIdxList);
  driftStopAng = Float64Array.from(stopIdxList, (idx) => driftGeom[idx][5]);
  driftCoreStr = new Array(stopIdxList.length);
  driftGlowStr = new Array(stopIdxList.length);

  const D = Math.min(32, Math.floor(Math.min(vw, vh) / 16) * 8);
  if (D < 16) { driftGeom = []; return; }
  driftDpr = Math.min(devicePixelRatio || 1, 1.5);
  const oyB = Math.max(0, Math.floor((vh - D - DRIFT_PAD) / 8) * 8);
  const oxR = Math.max(0, Math.floor((vw - D - DRIFT_PAD) / 8) * 8);
  const oyV = Math.max(0, D - DRIFT_PAD);
  const bhV = Math.max(0, Math.min(vh - oyV, vh - 2 * D + 2 * DRIFT_PAD));
  const cut = D + DRIFT_PAD + 24;
  const N = driftGeom.length;
  const sliceArc = (pred) => {
    let firstOutside = -1;
    for (let i = 0; i < N; i++) {
      if (!pred(driftGeom[i])) { firstOutside = i; break; }
    }
    if (firstOutside < 0) return Int32Array.from({ length: N }, (_, k) => k);
    let start = -1, count = 0;
    for (let k = 0; k < N; k++) {
      const idx = (firstOutside + k) % N;
      if (pred(driftGeom[idx])) {
        if (start < 0) start = idx;
        count++;
      } else if (start >= 0) break;
    }
    const out = new Int32Array(count);
    for (let k = 0; k < count; k++) out[k] = (start + k) % N;
    return out;
  };
  const stopSlice = (pts) => {
    const a0 = driftGeom[pts[0]][5], a1 = driftGeom[pts[pts.length - 1]][5];
    const wraps = a0 > a1;
    const out = [];
    for (let s = 0; s < driftStopAng.length; s++) {
      const a = driftStopAng[s];
      if (wraps ? (a >= a0 || a <= a1) : (a >= a0 && a <= a1)) out.push(s);
    }
    return { idx: Int32Array.from(out), wraps };
  };
  const specs = [
    { key: "t", x: 0, y: 0, w: vw, h: D, ox: 0, oy: 0, s2: driftScratch.h2, s3: driftScratch.h3, pred: (g) => g[1] <= cut },
    { key: "b", x: 0, y: vh - D, w: vw, h: D, ox: 0, oy: oyB, s2: driftScratch.h2, s3: driftScratch.h3, pred: (g) => g[1] >= vh - cut },
    { key: "l", x: 0, y: D, w: D, h: vh - 2 * D, ox: 0, oy: oyV, s2: driftScratch.v2, s3: driftScratch.v3, pred: (g) => g[0] <= cut },
    { key: "r", x: vw - D, y: D, w: D, h: vh - 2 * D, ox: oxR, oy: oyV, s2: driftScratch.v2, s3: driftScratch.v3, pred: (g) => g[0] >= vw - cut },
  ];
  const sizeMip = (b2, b3, bw, bh) => {
    const w3 = Math.max(1, Math.ceil((bw + 16) / 8)), h3 = Math.max(1, Math.ceil((bh + 16) / 8));
    for (const [b, m] of [[b2, 2], [b3, 1]]) {
      const cw = w3 * m, ch = h3 * m;
      if (b.c.width !== cw) b.c.width = cw;
      if (b.c.height !== ch) b.c.height = ch;
    }
  };
  sizeMip(driftScratch.h2, driftScratch.h3, vw, D + DRIFT_PAD);
  sizeMip(driftScratch.v2, driftScratch.v3, D + DRIFT_PAD, bhV);
  driftStrips = specs.map((sp) => {
    const node = driftNodes[sp.key];
    // The canvas sits in its band, so its offsets are band-relative.
    node.style.left = `${sp.x - geo.bands[sp.key].x}px`; node.style.top = `${sp.y - geo.bands[sp.key].y}px`;
    node.style.width = `${sp.w}px`; node.style.height = `${sp.h}px`;
    node.width = Math.max(1, Math.round(sp.w * driftDpr));
    node.height = Math.max(1, Math.round(sp.h * driftDpr));
    const pts = sliceArc(sp.pred);
    const stops = stopSlice(pts);
    return { ...sp, pts, stops, ctx: node.getContext("2d") };
  });
}

function traceStripRibbon(targetCtx, pts, scale) {
  const n = pts.length;
  targetCtx.beginPath();
  for (let k = 0; k < n; k++) {
    const i = pts[k], g = driftGeom[i], hw = driftHw[i] * scale;
    const x = g[0] + g[2] * hw, y = g[1] + g[3] * hw;
    k === 0 ? targetCtx.moveTo(x, y) : targetCtx.lineTo(x, y);
  }
  for (let k = n - 1; k >= 0; k--) {
    const i = pts[k], g = driftGeom[i], hw = driftHw[i] * scale;
    targetCtx.lineTo(g[0] - g[2] * hw, g[1] - g[3] * hw);
  }
  targetCtx.closePath();
}

function makeStripGrad(targetCtx, cx, cy, stopMeta, strs) {
  const grad = targetCtx.createConicGradient(0, cx, cy);
  const { idx, wraps } = stopMeta;
  for (let k = 0; k < idx.length; k++) {
    const s = idx[k];
    grad.addColorStop(driftStopAng[s], strs[s]);
  }
  if (wraps) grad.addColorStop(1, strs[0]);
  return grad;
}

function renderDrift(out) {
  if (!driftGeom.length) return;
  const [w0, w1] = out.weights;
  const t0 = out.palettes[0] ? driftTables[0] : null;
  const t1 = out.palettes[1] ? driftTables[1] : null;
  const active0 = t0 && w0 > 0.001, active1 = t1 && w1 > 0.001;
  if (!active0 && !active1) return;

  const bwScale = (shownBorder ?? queryBorder) / 6;
  const tSec = out.driftTimeMs * 0.001;
  const colorShift = out.driftPos * 0.65 - tSec * 0.02;

  for (let i = 0; i < driftGeom.length; i++) {
    driftHw[i] = driftSample(driftGeom[i][4], out.driftPos, out.driftTimeMs, out.driftPhases).halfWidth * bwScale;
  }

  for (let s = 0; s < driftStopIdx.length; s++) {
    const g = driftGeom[driftStopIdx[s]], u = g[4];
    const alpha = driftSample(u, out.driftPos, out.driftTimeMs, out.driftPhases).alpha;
    const f = (((u - colorShift) % 1) + 1) % 1;
    const idx = Math.min(255, Math.floor(f * 256));
    const aIdx = Math.min(1000, Math.max(0, Math.round(alpha * 1000)));
    const aStr = ALPHA_STR[aIdx];
    if (active0 && active1) {
      const j = idx * 3, c0 = t0.core.rgb, c1 = t1.core.rgb, g0 = t0.glow.rgb, g1 = t1.glow.rgb;
      driftCoreStr[s] = `rgba(${Math.round(c0[j] * w0 + c1[j] * w1)},${Math.round(c0[j + 1] * w0 + c1[j + 1] * w1)},${Math.round(c0[j + 2] * w0 + c1[j + 2] * w1)},${aStr}`;
      driftGlowStr[s] = `rgba(${Math.round(g0[j] * w0 + g1[j] * w1)},${Math.round(g0[j + 1] * w0 + g1[j + 1] * w1)},${Math.round(g0[j + 2] * w0 + g1[j + 2] * w1)},${aStr}`;
    } else {
      const tbl = active0 ? t0 : t1;
      driftCoreStr[s] = tbl.core.prefix[idx] + aStr;
      driftGlowStr[s] = tbl.glow.prefix[idx] + aStr;
    }
  }

  const cx = geo.w * 0.5, cy = geo.h * 0.5;
  for (const sp of driftStrips) {
    const c2 = sp.s2.ctx, c3 = sp.s3.ctx;
    c2.setTransform(1, 0, 0, 1, 0, 0);
    c2.clearRect(0, 0, sp.s2.c.width, sp.s2.c.height);
    c2.setTransform(0.25, 0, 0, 0.25, -sp.ox * 0.25, -sp.oy * 0.25);
    c2.fillStyle = makeStripGrad(c2, cx, cy, sp.stops, driftGlowStr);
    traceStripRibbon(c2, sp.pts, 2.2);
    c2.fill();

    c3.globalCompositeOperation = "copy";
    c3.drawImage(sp.s2.c, 0, 0, sp.s3.c.width, sp.s3.c.height);
    c2.setTransform(1, 0, 0, 1, 0, 0);
    c2.globalCompositeOperation = "screen";
    c2.globalAlpha = 0.85;
    c2.drawImage(sp.s3.c, 0, 0, sp.s2.c.width, sp.s2.c.height);
    c2.globalAlpha = 1;
    c2.globalCompositeOperation = "source-over";

    const sc = sp.ctx;
    sc.setTransform(driftDpr, 0, 0, driftDpr, -sp.x * driftDpr, -sp.y * driftDpr);
    sc.clearRect(sp.x, sp.y, sp.w, sp.h);
    sc.drawImage(sp.s2.c, (sp.x - sp.ox) * 0.25, (sp.y - sp.oy) * 0.25, sp.w * 0.25, sp.h * 0.25, sp.x, sp.y, sp.w, sp.h);
    sc.globalCompositeOperation = "screen";
    sc.fillStyle = makeStripGrad(sc, cx, cy, sp.stops, driftCoreStr);
    traceStripRibbon(sc, sp.pts, 1.0);
    sc.fill();
    sc.globalCompositeOperation = "source-over";
  }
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
const pacer = new OutputPacer(outRate(params.get("rate")));
let rafId = 0;       // the next screen frame (0: not asked for)
let wakeTimer = 0;   // the wait before it, between two updates (0: none)
let pending = false; // a frame is scheduled one way or the other
let pauseTimer = 0;  // wakes the loop when the 5 s pause timer runs out
let lastOut = null;
let frames = 0;      // updates written since load (diagnostics)
function wake(force = false) {
  clearTimeout(pauseTimer);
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
    draw() {
      const wakeAt = lastOut?.wakeAtMs;
      if (pending || (wakeAt != null && performance.now() >= wakeAt)) frame();
    },
  };
} else if (window.afterglowOverlay) {
  window.afterglowOverlay.onMessage(handle);
  window.afterglowOverlay.ready();
}
