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
  if (kind === "bridge") return "bridge";
  if (kind === "landmark" || kind === "arena") return "park";
  if (kind === "neighborhood" || kind === "street") return "dense";
  if (kind === "country" || kind === "state" || kind === "region") return "coast";
  return "city";   // city and anything else
}

// The card's text: the place's own name for the map label, and "Kind · Region" from the
// rest of `display` ("Lisbon, Portugal" -> "City · Portugal"); nothing invented.
export function labelsOf(place) {
  const display = String(place.display || place.name || "");
  const cut = display.indexOf(", ");
  const short = cut > 0 ? display.slice(0, cut) : display;
  const region = cut > 0 ? display.slice(cut + 2) : "";
  const kind = KIND_LABEL[place.kind] || "Place";
  return { short, sub: region ? `${kind} · ${region}` : kind };
}

// Dark-mode map palette (our own; no track tint).
export const MAP_COLORS = {
  land: "#202a35", block: "#2a3544", park: "#1f3b2c", plaza: "#2f3b4a",
  water: "#1b3d64", shore: "#2d5a8a", minor: "#3a4656", major: "#56647a",
  highway: "#8a6d3b", casing: "#3e3120", border: "#5b6778", label: "#c9d2dd", halo: "rgba(16,21,28,.92)",
};

// The map as data, in units of the map's height: x 0..aspect, y 0..1 (shapes run past the
// edges). Seeded by the place name and kind, so the same place always gets the same map.
// {style, aspect, water: [poly], parks: [poly], plazas: [poly], blocks: [poly],
//  regions: [{poly, streets: [[a, b]]}], roads: [{pts, cls: major|highway|bridge}],
//  borders: [pts], channel: {cy, half} | null, pin: [fx, fy] (fractions of the map box), label}
export function mapSpec(name, kind, aspect = 2.8, label = "") {
  const r = rng(hashSeed(String(name).toLowerCase() + "|" + kind));
  const R = (a, b) => a + (b - a) * r();
  const style = styleOf(kind);
  const A = aspect;
  const out = { style, aspect: A, water: [], parks: [], plazas: [], blocks: [], regions: [], roads: [], borders: [],
    channel: null, pin: [R(0.44, 0.56), R(0.66, 0.72)], label };
  const px = () => out.pin[0] * A, py = () => out.pin[1];
  // a gently curved line across the map: y = f(x)
  const wave = (y0, amp, n = 16) => {
    const ph = R(0, 6.28), f = R(1.2, 2.2), ph2 = R(0, 6.28);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const x = -0.3 + ((A + 0.6) * i) / n;
      pts.push([x, y0 + amp * Math.sin(ph + x * f) + amp * 0.35 * Math.sin(ph2 + x * f * 2.7)]);
    }
    return pts;
  };
  const blob = (cx, cy, rad, n = 9) => {
    const pts = [];
    const ph = R(0, 6.28);
    for (let i = 0; i < n; i++) {
      const a = ph + (i / n) * Math.PI * 2;
      const k = rad * R(0.75, 1.15);
      pts.push([cx + Math.cos(a) * k * 1.25, cy + Math.sin(a) * k]);
    }
    return pts;
  };

  if (style === "coast") {
    // zoomed out: a ragged coastline, land and sea, a few dashed borders, no streets
    const y0 = R(0.22, 0.4);
    const edge = wave(y0, R(0.05, 0.09), 30).map(([x, y]) => [x, y + (r() - 0.5) * 0.06]);
    out.coast = [...edge, [A + 0.3, 1.3], [-0.3, 1.3]];   // land polygon
    out.water.push([[-0.3, -0.3], [A + 0.3, -0.3], [A + 0.3, 1.3], [-0.3, 1.3]]);
    for (let k = 0, n = Math.floor(R(1, 3)); k < n; k++) out.islands = [...(out.islands || []), blob(R(0.2, A - 0.2), R(0.05, y0 - 0.08), R(0.03, 0.06), 7)];
    for (let k = 0; k < 2; k++) {
      let x = R(0.15, 0.45) * A + k * 0.45 * A;
      const pts = [];
      for (let y = y0 + 0.04; y <= 1.25; y += 0.12) { pts.push([x, y]); x += R(-0.07, 0.07); }
      out.borders.push(pts);
    }
    out.pin = [R(0.44, 0.56), R(0.68, 0.76)];
    return out;
  }

  // ---- streets: arterials split the map into two or three neighbourhood grids ----
  const dense = style === "dense";
  const nArt = A > 2.2 ? 3 : 2;
  const arts = [];
  for (let j = 0; j < nArt; j++) {
    const x0 = ((j + 0.5) / nArt) * A + R(-0.12, 0.12) * A / nArt;
    const tilt = R(-0.35, 0.35), amp = R(0.02, 0.07), ph = R(0, 6.28);
    const pts = [];
    for (let i = 0; i <= 10; i++) { const y = -0.2 + (1.4 * i) / 10; pts.push([x0 + tilt * (y - 0.5) + amp * Math.sin(ph + y * 2.4), y]); }
    arts.push(pts);
  }
  const base = R(-0.4, 0.4);
  const bounds = [[[-0.5, -0.3], [-0.5, 1.3]], ...arts, [[A + 0.5, -0.3], [A + 0.5, 1.3]]];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const poly = [...bounds[i], ...[...bounds[i + 1]].reverse()];
    const xs = poly.map((p) => p[0]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const ang = base + R(-0.3, 0.3);
    const s = dense ? R(0.05, 0.064) : R(0.085, 0.115);
    const s2 = s * (dense ? R(1, 1.3) : R(1, 1.6));
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const L = A + 1.5;
    const P = (u, v) => [cx + u * ca - v * sa, 0.5 + u * sa + v * ca];
    const streets = [];
    for (let u = -L; u <= L; u += s) streets.push([P(u, -L), P(u, L)]);
    for (let v = -L; v <= L; v += s2) streets.push([P(-L, v), P(L, v)]);
    // irregular blocks in the cells (only near the visible map)
    const blocks = [];
    for (let u = -L; u < L; u += s) {
      for (let v = -L; v < L; v += s2) {
        const c = P(u + s / 2, v + s2 / 2);
        if (c[0] < Math.min(...xs) - 0.1 || c[0] > Math.max(...xs) + 0.1 || c[1] < -0.1 || c[1] > 1.1) continue;
        if (r() > (dense ? 0.85 : 0.62)) continue;
        const ins = 0.17;
        const j = () => R(-0.06, 0.06) * s;
        const quad = [[u + s * ins, v + s2 * ins], [u + s * (1 - ins), v + s2 * ins], [u + s * (1 - ins), v + s2 * (1 - ins)], [u + s * ins, v + s2 * (1 - ins)]]
          .map(([a, b]) => P(a + j(), b + j()));
        if (!dense && r() < 0.3) quad.splice(Math.floor(R(0, 4)), 1);   // a few odd (triangular) lots
        blocks.push(quad);
      }
    }
    out.regions.push({ poly, streets, blocks, dense });
  }
  for (const a of arts) out.roads.push({ pts: a, cls: "major" });
  out.roads.push({ pts: wave(R(0.3, 0.55), R(0.03, 0.08), 12), cls: "major" });
  // a highway (or two) sweeping across
  // (none on bridge maps: a highway along the channel would read as a road in the water)
  for (let k = 0, n = style === "bridge" ? 0 : dense ? 1 : Math.floor(R(1, 3)); k < n; k++) {
    const y0 = R(0.1, 0.9), y1 = R(0.1, 0.9);
    const pts = [];
    const bend = R(-0.15, 0.15);
    for (let i = 0; i <= 12; i++) { const t = i / 12; pts.push([-0.3 + (A + 0.6) * t, y0 + (y1 - y0) * t + bend * Math.sin(Math.PI * t)]); }
    out.roads.push({ pts, cls: "highway" });
  }

  // ---- water, parks and plazas by kind ----
  const river = (yc, half) => {
    const c = wave(yc, R(0.02, 0.06), 18);
    return [...c.map(([x, y]) => [x, y - half]), ...c.reverse().map(([x, y]) => [x, y + half])];
  };
  if (style === "bridge") {
    // a wide channel; the bridge crosses it and the pin sits on the bridge
    const cy = R(0.68, 0.72), half = R(0.16, 0.2);
    const ph = R(0, 6.28);
    const c = [];
    for (let i = 0; i <= 18; i++) { const x = -0.3 + ((A + 0.6) * i) / 18; c.push([x, cy + 0.02 * Math.sin(ph + x * 1.7)]); }
    out.water.push([...c.map(([x, y]) => [x, y - half]), ...[...c].reverse().map(([x, y]) => [x, y + half])]);
    out.channel = { cy, half, ph };
    const bx = R(0.42, 0.58) * A;
    const by = cy + 0.02 * Math.sin(ph + bx * 1.7);
    const th = R(-0.35, 0.35), vx = Math.sin(th), vy = Math.cos(th);
    const h = half / Math.cos(th) + 0.05;
    out.roads.push({ pts: [[bx - 1.4 * vx, by - 1.4 * vy], [bx + 1.4 * vx, by + 1.4 * vy]], cls: "major" });
    out.roads.push({ pts: [[bx - h * vx, by - h * vy], [bx + h * vx, by + h * vy]], cls: "bridge" });
    out.pin = [bx / A, by];
  } else if (style === "park") {
    // a park around the landmark with a plaza under the pin
    out.parks.push(blob(px(), py() - 0.08, R(0.32, 0.38), 10));
    out.plazas.push(blob(px(), py(), 0.075, 8));
    if (r() < 0.35) out.water.push(river(R(0.12, 0.22), R(0.05, 0.07)));
  } else {
    if (r() < (dense ? 0.3 : 0.55)) {
      if (r() < 0.5) out.water.push(river(R(0.14, 0.3), R(0.06, 0.09)));
      else { const e = wave(R(0.14, 0.28), R(0.04, 0.08), 18); out.water.push([...e, [A + 0.3, -0.3], [-0.3, -0.3]]); }
    }
    for (let k = 0, n = Math.floor(R(1, dense ? 2 : 3)); k < n; k++) {
      let cx = R(0.1, 0.9) * A, cy = R(0.15, 0.85);
      if (Math.abs(cx - px()) < 0.35 && Math.abs(cy - py()) < 0.25) cx = (cx + A / 2) % A;   // keep parks off the pin
      out.parks.push(blob(cx, cy, R(0.08, 0.14), 8));
    }
  }
  return out;
}

// ---- drawing (canvas; done once per card) ---------------------------------------
// box: {w, h} of the map in CSS px; k: device pixel scale; margin: extra canvas around the
// box (for the drift), as a fraction. The spec's unit (the map height) becomes h*k px.
export function drawMap(canvas, spec, box, k = 1, margin = 0.04) {
  const ctx = canvas.getContext("2d");
  const C = MAP_COLORS;
  const U = box.h * k;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = spec.style === "coast" ? C.water : C.land;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(U, 0, 0, U, box.w * k * margin, box.h * k * margin);
  const path = (pts, close = true) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (close) ctx.closePath();
  };
  const smooth = (pts) => {   // rounded polygon through midpoints
    ctx.beginPath();
    const n = pts.length;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let m = mid(pts[n - 1], pts[0]);
    ctx.moveTo(m[0], m[1]);
    for (let i = 0; i < n; i++) { const q = mid(pts[i], pts[(i + 1) % n]); ctx.quadraticCurveTo(pts[i][0], pts[i][1], q[0], q[1]); }
    ctx.closePath();
  };
  const stroke = (pts, color, w) => { path(pts, false); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); };
  ctx.lineCap = "round"; ctx.lineJoin = "round";

  if (spec.style === "coast") {
    smooth(spec.coast); ctx.fillStyle = C.land; ctx.fill();
    ctx.strokeStyle = C.shore; ctx.lineWidth = 0.012; ctx.stroke();
    for (const isl of spec.islands || []) { smooth(isl); ctx.fillStyle = C.land; ctx.fill(); ctx.stroke(); }
    ctx.setLineDash([0.025, 0.02]);
    for (const b of spec.borders) stroke(b, C.border, 0.008);
    ctx.setLineDash([]);
  } else {
    for (const rg of spec.regions) {   // blocks and fine streets, clipped to their neighbourhood
      ctx.save();
      path(rg.poly); ctx.clip();
      ctx.fillStyle = C.block;
      for (const b of rg.blocks) { path(b); ctx.fill(); }
      ctx.strokeStyle = C.minor; ctx.lineWidth = rg.dense ? 0.009 : 0.012;
      ctx.beginPath();
      for (const [a, b] of rg.streets) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      ctx.stroke();
      ctx.restore();
    }
    for (const p of spec.parks) { smooth(p); ctx.fillStyle = C.park; ctx.fill(); }
    for (const p of spec.plazas) { smooth(p); ctx.fillStyle = C.plaza; ctx.fill(); }
    for (const w of spec.water) { path(w); ctx.fillStyle = C.water; ctx.fill(); ctx.strokeStyle = C.shore; ctx.lineWidth = 0.01; ctx.stroke(); }
    for (const rd of spec.roads) {
      if (rd.cls === "major") stroke(rd.pts, C.major, 0.026);
    }
    for (const rd of spec.roads) {
      if (rd.cls === "highway") { stroke(rd.pts, C.casing, 0.046); stroke(rd.pts, C.highway, 0.03); }
      if (rd.cls === "bridge") { stroke(rd.pts, "#11161d", 0.05); stroke(rd.pts, "#6f7d92", 0.032); }
    }
  }

  // one small place label beside the pin's head, with a dark halo; skipped if it won't fit
  if (spec.label) {
    const fs = 0.085;
    ctx.font = `600 ${fs}px "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`;
    const tw = ctx.measureText(spec.label).width;
    const x = spec.pin[0] * spec.aspect, y = spec.pin[1] - 0.29;
    let lx = x + 0.23, align = "left";
    if (lx + tw > spec.aspect - 0.04) { lx = x - 0.23; align = "right"; }
    if (align === "left" || lx - tw > 0.04) {
      ctx.textAlign = align; ctx.textBaseline = "middle";
      ctx.lineWidth = 0.028; ctx.strokeStyle = C.halo; ctx.strokeText(spec.label, lx, y);
      ctx.fillStyle = C.label; ctx.fillText(spec.label, lx, y);
    }
  }

  // soft vignette so the map melts into the card
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const W = canvas.width, H = canvas.height;
  const g = ctx.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.35, W / 2, H * 0.55, Math.max(W, H) * 0.7);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0,.3)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

// ---- the pin: our own balloon marker, always red --------------------------------
export const PIN_RED = "#f2301f", PIN_TOP = "#ff5a4c", PIN_BOTTOM = "#e3241a", PIN_RIM = "#a9160d";
export const PIN_TINT = "#e6edf5";   // the ground ripple: a light ring on the map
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
