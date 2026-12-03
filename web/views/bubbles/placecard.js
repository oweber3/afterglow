// Shared-location card for lines that name a place: a stylised map drawn by us (seeded by
// the place's name, so the same place always gets the same map), a pin that drops onto it
// when the place is sung, and the place's name. The pure parts (map generation, pin timing
// and motion) have no DOM and are tested in tests/test_bubbles_place.mjs.

// ---- seeded randomness --------------------------------------------------------
export function hashSeed(str) {   // FNV-1a, 32 bit
  let h = 0x811c9dc5;
  for (const ch of String(str)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
export function rng(seed) {       // mulberry32: deterministic 0..1
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const KIND_LABEL = {
  city: "City", arena: "Venue", bridge: "Bridge", landmark: "Landmark", street: "Street",
  neighborhood: "Neighbourhood", region: "Region", state: "State", country: "Country",
};
export function styleOf(kind) {
  if (kind === "bridge" || kind === "landmark") return "water";
  if (kind === "neighborhood" || kind === "street") return "dense";
  if (kind === "country" || kind === "state" || kind === "region") return "coast";
  return "grid";   // city, arena, anything else
}

// The map as primitives in unit space (x 0..1, y 0..1; aspect = width / height):
// {style, water: [[x,y]...] | null (polygon), land: polygon | null, roads: [{pts, w}],
//  blocks: [[x,y,w,h]], pin: [x,y]}. Road width w is relative (1 = minor road).
export function mapSpec(name, kind, aspect = 2) {
  const r = rng(hashSeed(String(name).toLowerCase() + "|" + kind));
  const style = styleOf(kind);
  const R = (a, b) => a + (b - a) * r();
  const out = { style, water: null, land: null, roads: [], blocks: [], pin: [0.5, 0.6] };
  const curve = (y0, amp, phase, n = 14) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const x = -0.05 + (1.1 * i) / n;
      pts.push([x, y0 + amp * Math.sin(phase + x * R(4.5, 5.5)) + amp * 0.4 * Math.sin(phase * 2 + x * 11)]);
    }
    return pts;
  };

  if (style === "coast") {
    // land on one side of a ragged coastline, sea on the other, a couple of faint borders
    const y0 = R(0.3, 0.45), ph = R(0, 6.28);
    const edge = curve(y0, R(0.06, 0.12), ph, 22).map(([x, y]) => [x, y + (r() - 0.5) * 0.05]);
    out.land = [...edge, [1.05, 1.05], [-0.05, 1.05]];
    for (let k = 0; k < 2; k++) {
      const x = R(0.15, 0.85);
      out.roads.push({ pts: [[x, y0 + 0.1], [x + R(-0.15, 0.15), 0.6], [x + R(-0.2, 0.2), 1.05]], w: 0.6, dash: true });
    }
    out.pin = [R(0.42, 0.58), Math.min(0.72, y0 + R(0.2, 0.3))];
    return out;
  }

  // a street network: a rotated grid, denser for neighbourhoods
  const dense = style === "dense";
  const step = dense ? R(0.09, 0.12) : R(0.14, 0.2);
  const ang = R(-0.5, 0.5);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const rot = ([u, v]) => [0.5 + (u * ca - v * sa) / aspect, 0.5 + (u * sa + v * ca)];
  const span = 1.3 * Math.max(1, aspect);
  const lines = [];
  for (let u = -span; u <= span; u += step) lines.push({ pts: [rot([u, -span]), rot([u, span])], w: 1 });
  for (let v = -span; v <= span; v += step * (dense ? 1 : R(0.8, 1.2))) lines.push({ pts: [rot([-span, v]), rot([span, v])], w: 1 });
  // a few major roads
  for (let k = 0; k < (dense ? 1 : 2); k++) lines[Math.floor(r() * lines.length)].w = 2.2;
  out.roads = lines;
  // faint blocks in some grid cells near the middle
  const nb = dense ? 26 : 14;
  for (let k = 0; k < nb; k++) {
    const u = (Math.floor(R(-6, 6)) + 0.5) * step, v = (Math.floor(R(-4, 4)) + 0.5) * step;
    const [x, y] = rot([u, v]);
    if (x < -0.05 || x > 1.05 || y < -0.05 || y > 1.05) continue;
    out.blocks.push([x, y, (step * R(0.45, 0.75)) / aspect, step * R(0.45, 0.75), ang]);
  }
  if (style === "water" || r() < 0.45) {
    // a river (city) or a wide channel (bridge, landmark), with a crossing for bridges
    const y0 = style === "water" ? R(0.3, 0.42) : R(0.15, 0.3);
    const width = style === "water" ? R(0.16, 0.22) : R(0.07, 0.1);
    const top = curve(y0, R(0.04, 0.08), R(0, 6.28));
    const bottom = top.map(([x, y]) => [x, y + width]).reverse();
    out.water = [...top, ...bottom];
    if (style === "water") {
      const x = R(0.38, 0.62);
      out.roads.push({ pts: [[x - 0.04, y0 - 0.12], [x + 0.04, y0 + width + 0.12]], w: 2.6, bridge: true });
      out.pin = [x + 0.02, Math.min(0.75, y0 + width + 0.2)];
    }
  }
  return out;
}

// ---- drawing (canvas; done once per card) ---------------------------------------
function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const n = m ? parseInt(m[1], 16) : 0x8899aa;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export function drawMap(canvas, spec, color) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  const tc = hexRgb(color);
  const ground = mix([24, 26, 32], tc, 0.14);
  const sea = mix([20, 44, 70], tc, 0.12);
  const P = ([x, y]) => [x * W, y * H];
  const poly = (pts) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(...P(p)) : ctx.moveTo(...P(p)))); ctx.closePath(); };
  ctx.fillStyle = css(spec.style === "coast" ? sea : ground);
  ctx.fillRect(0, 0, W, H);
  if (spec.land) { poly(spec.land); ctx.fillStyle = css(ground); ctx.fill(); }
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  const u = Math.min(W, H) / 100;
  for (const [x, y, w, h, a] of spec.blocks) {
    ctx.save();
    ctx.translate(x * W, y * H);
    ctx.rotate(a || 0);
    ctx.fillStyle = css(mix([255, 255, 255], tc, 0.3), 0.07);
    ctx.beginPath();
    ctx.roundRect(-(w * W) / 2, -(h * H) / 2, w * W, h * H, u * 1.2);
    ctx.fill();
    ctx.restore();
  }
  if (spec.water) {
    poly(spec.water);
    ctx.fillStyle = css(sea);
    ctx.fill();
    ctx.strokeStyle = css(mix(sea, [255, 255, 255], 0.15), 0.6);
    ctx.lineWidth = u * 0.5;
    ctx.stroke();
  }
  if (spec.land) {   // soft coastline glow
    poly(spec.land);
    ctx.strokeStyle = css(mix(sea, [255, 255, 255], 0.25), 0.55);
    ctx.lineWidth = u * 0.7;
    ctx.stroke();
  }
  for (const rd of spec.roads) {
    ctx.beginPath();
    rd.pts.forEach((p, i) => (i ? ctx.lineTo(...P(p)) : ctx.moveTo(...P(p))));
    ctx.setLineDash(rd.dash ? [u * 2, u * 2] : []);
    if (rd.bridge) {   // a deck with darker edges, over the water
      ctx.strokeStyle = "rgba(0,0,0,.45)"; ctx.lineWidth = u * 4.2; ctx.stroke();
      ctx.strokeStyle = css(mix([255, 255, 255], tc, 0.25), 0.4); ctx.lineWidth = u * 2.6; ctx.stroke();
    } else {
      ctx.strokeStyle = css(mix([255, 255, 255], tc, 0.2), rd.w > 1.5 ? 0.3 : rd.dash ? 0.18 : 0.13);
      ctx.lineWidth = u * (rd.w > 1.5 ? 1.7 : 0.8);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  // vignette so the map melts into the card
  const g = ctx.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.2, W / 2, H * 0.55, Math.max(W, H) * 0.65);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0,.45)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

// ---- the pin: our own balloon marker, always red --------------------------------
export const PIN_RED = "#f2301f", PIN_TOP = "#ff5a4c", PIN_BOTTOM = "#e3241a", PIN_RIM = "#a9160d";
export const PIN_TINT = "#ff8f86";   // the ground ripple
// viewBox 40 x 50: head circle r 19 at (20,20); the point at (20,49).
// Height / head width = 50 / 38 ~ 1.3; the white centre is 38 % of the head's width.
const PIN_BODY = "M20 49C17.6 44.6 9.4 38 5.64 32.44A19 19 0 1 1 34.36 32.44C30.6 38 22.4 44.6 20 49Z";
// Tiny glyphs in the white centre (about 9 units across, centred on 20,20), one per kind.
export const GLYPHS = {
  city: `<path d="M15.6 24.4V19.2h2.6v5.2M18.8 24.4V15.8h2.8v8.6M22.2 24.4V18h2.4v6.4" fill="${PIN_RED}"/>`,
  // suspension bridge: two towers, a deck and the cable sagging between them
  bridge: `<path d="M14.6 22H25.4M17.2 16.6V24.2M22.8 16.6V24.2M14.6 20.6 17.2 16.8Q20 21.4 22.8 16.8L25.4 20.6" fill="none" stroke="${PIN_RED}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  landmark: `<path d="M20 15.2l1.4 3 3.3.4-2.4 2.2.6 3.3-2.9-1.6-2.9 1.6.6-3.3-2.4-2.2 3.3-.4z" fill="${PIN_RED}"/>`,
  house: `<path d="M15.4 20.4 20 16.2l4.6 4.2V24.5h-3.3v-2.8h-2.6v2.8h-3.3z" fill="${PIN_RED}"/>`,
  flag: `<path d="M16.6 15.4V24.8" stroke="${PIN_RED}" stroke-width="1.5" stroke-linecap="round"/><path d="M17.2 15.8h7.2l-1.7 2.5 1.7 2.5h-7.2z" fill="${PIN_RED}"/>`,
  dot: `<circle cx="20" cy="20" r="3.1" fill="${PIN_RED}"/>`,
};
export function glyphFor(kind) {
  if (kind === "city") return "city";
  if (kind === "bridge") return "bridge";
  if (kind === "landmark" || kind === "arena") return "landmark";
  if (kind === "neighborhood" || kind === "street") return "house";
  if (kind === "country" || kind === "state" || kind === "region") return "flag";
  return "dot";
}
// The pin as SVG markup; uid keeps gradient ids unique in the page.
export function pinSvg(kind, uid) {
  const g = `pg${uid}`, h = `ph${uid}`;
  return `<svg viewBox="0 0 40 50" aria-hidden="true">
<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PIN_TOP}"/><stop offset="1" stop-color="${PIN_BOTTOM}"/></linearGradient>
<radialGradient id="${h}" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<path d="${PIN_BODY}" fill="url(#${g})" stroke="${PIN_RIM}" stroke-width="1"/>
<ellipse cx="12.6" cy="11.4" rx="7.4" ry="4.6" transform="rotate(-32 12.6 11.4)" fill="url(#${h})"/>
<circle cx="20" cy="20" r="7.2" fill="#fff"/>
${GLYPHS[glyphFor(kind)]}</svg>`;
}

// ---- timing and motion (pure functions of lyric time) ----------------------------
const norm = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// When the pin drops: the start of the first sung word that belongs to the matched place
// name; the middle of the line when it cannot be found.
export function pinDropMs(wt, matched, start, sungEnd) {
  const toks = String(matched || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (toks.length && wt.length) {
    const first = toks[0];
    for (let i = 0; i < wt.length; i++) {
      const w = norm(wt[i].text);
      if (!w) continue;
      // a word that is (or starts) the first token, or a syllable that starts it
      if (w === first || w.startsWith(first) || (first.startsWith(w) && w.length >= 2 && joinedFrom(wt, i).startsWith(first))) {
        return wt[i].start_ms;
      }
    }
  }
  return Math.round((start + sungEnd) / 2);
}
function joinedFrom(wt, i) {   // syllables glued together: "Lis" + "bon"
  let s = "";
  for (let k = i; k < wt.length && s.length < 40; k++) s += norm(wt[k].text);
  return s;
}

export const FALL_MS = 240, LAND_MS = 520, RIPPLE_MS = 700;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// The pin e ms after its drop time. y: height above its spot, as a fraction of the drop
// height (1 = at the top, 0 = landed); sx/sy: squash and stretch; op; shadow (0..1 how
// close/dark the ground shadow is); ripple: {k 0..1 progress, op}; name: label opacity.
export function pinAt(e, reduced = false) {
  if (reduced) {
    const o = clamp01(e / 120);
    return { y: 0, sx: 1, sy: 1, op: o, shadow: o, ripple: { k: 0, op: 0 }, name: o };
  }
  if (!(e >= 0)) return { y: 1, sx: 1, sy: 1, op: 0, shadow: 0, ripple: { k: 0, op: 0 }, name: 0 };
  if (e < FALL_MS) {   // falling: accelerating, slightly stretched
    const k = e / FALL_MS;
    return { y: 1 - k * k, sx: 0.92, sy: 1.1, op: clamp01(e / 70), shadow: 0.25 + 0.6 * k * k, ripple: { k: 0, op: 0 }, name: 0 };
  }
  const t = e - FALL_MS;
  // landed: one bounce (a small hop) and a squash that rings out
  const hop = 0.16 * Math.exp(-t / 140) * Math.abs(Math.sin((Math.PI * t) / 190));
  // squash from the point, kept small so the head stays round; the head overshoots a
  // little (uniform scale) on the bounce
  const sq = 0.15 * Math.exp(-t / 75) * Math.cos((2 * Math.PI * t) / 210);
  const over = 0.07 * Math.exp(-t / 160) * Math.sin((Math.PI * t) / 200);
  const rk = clamp01(t / RIPPLE_MS);
  return {
    y: t > LAND_MS ? 0 : hop,
    sx: (1 + 0.6 * sq) * (1 + over), sy: (1 - sq) * (1 + over),
    op: 1,
    shadow: 1 - hop * 2,
    ripple: { k: 1 - (1 - rk) ** 3, op: 0.75 * (1 - rk) ** 1.4 },
    name: clamp01((t + 60) / 240),
  };
}

// Map entrance with its card: fades in and settles from 1.08 to 1.
export function mapIn(e, reduced = false) {
  if (!(e >= 0)) return { op: 0, sc: 1.08 };
  if (reduced) return { op: clamp01(e / 120), sc: 1 };
  const k = clamp01(e / 420);
  const ease = 1 - (1 - k) ** 3;
  return { op: clamp01(e / 180), sc: 1.08 - 0.08 * ease };
}
