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
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const cx = (minX + maxX) / 2;
    const ang = base + R(-0.3, 0.3);
    const s = dense ? R(0.05, 0.064) : R(0.085, 0.115);
    const s2 = s * (dense ? R(1, 1.3) : R(1, 1.6));
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const L = A + 1.5;
    const P = (u, v) => [cx + u * ca - v * sa, 0.5 + u * sa + v * ca];
    const streets = [];
    for (let u = -L; u <= L; u += s) streets.push([P(u, -L), P(u, L)]);
    for (let v = -L; v <= L; v += s2) streets.push([P(-L, v), P(L, v)]);
    // irregular blocks in the cells (only near the visible map). Tens of thousands of cells are
    // tested, so the test allocates nothing (same numbers as P); a stall when a card appeared.
    const blocks = [];
    for (let u = -L; u < L; u += s) {
      for (let v = -L; v < L; v += s2) {
        const cu = u + s / 2, cv = v + s2 / 2;
        const c0 = cx + cu * ca - cv * sa, c1 = 0.5 + cu * sa + cv * ca;
        if (c0 < minX - 0.1 || c0 > maxX + 0.1 || c1 < -0.1 || c1 > 1.1) continue;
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
    drawMoodUnder(ctx, spec, path, smooth);
    for (const rg of spec.regions) {   // blocks and fine streets, clipped to their neighbourhood
      ctx.save();
      if (rg.smooth) smooth(rg.poly); else path(rg.poly);
      ctx.clip();
      ctx.fillStyle = C.block;
      for (const b of rg.blocks) { path(b); ctx.fill(); }
      ctx.strokeStyle = C.minor; ctx.lineWidth = rg.dense ? 0.009 : 0.012;
      ctx.beginPath();
      for (const [a, b] of rg.streets) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      ctx.stroke();
      ctx.restore();
    }
    drawMoodOver(ctx, spec, path);
    for (const p of spec.parks) { smooth(p); ctx.fillStyle = C.park; ctx.fill(); }
    for (const p of spec.plazas) { smooth(p); ctx.fillStyle = C.plaza; ctx.fill(); }
    for (const w of spec.water) { path(w); ctx.fillStyle = C.water; ctx.fill(); ctx.strokeStyle = C.shore; ctx.lineWidth = 0.01; ctx.stroke(); }
    for (const sw of spec.swells || []) stroke(sw, "rgba(120,170,230,.3)", 0.008);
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
export function pinSvg(kind, uid, glyph = glyphFor(kind)) {
  const g = `pg${uid}`, h = `ph${uid}`;
  return `<svg viewBox="0 0 40 50" aria-hidden="true">
<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PIN_TOP}"/><stop offset="1" stop-color="${PIN_BOTTOM}"/></linearGradient>
<radialGradient id="${h}" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<path d="${PIN_BODY}" fill="url(#${g})" stroke="${PIN_RIM}" stroke-width="1"/>
<ellipse cx="12.6" cy="11.4" rx="7.4" ry="4.6" transform="rotate(-32 12.6 11.4)" fill="url(#${h})"/>
<circle cx="20" cy="20" r="7.2" fill="#fff"/>
${GLYPHS[glyph] || GLYPHS.dot}</svg>`;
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

// ---- map moments: journey and mood maps (lines that are about a kind of place) -------------
// Same visual language as the real map: same palette, streets, blocks, water and pin. Seeded
// by the line, so a line always gets the same map. A journey (and the road mood) also has a
// route: a dot travels along it while the line is sung.
Object.assign(MAP_COLORS, { field: "#212c30", field2: "#222d2d", field3: "#242c33", sand: "#3a3729", lot: "#323e4e" });
export const ROUTE_BLUE = "#0a84ff", ROUTE_DOTS = "#8fc6ff";
export const MOMENT_GLYPH = { journey: "flag", town: "town", city: "city", road: "road", ocean: "wave", home: "house" };
Object.assign(GLYPHS, {
  town: `<path d="M15.2 24.6v-4.8l2.6-2V24.6M17.8 24.6V17.2L20 14.6l2.2 2.6V24.6M22.2 24.6v-5.6h2.6v5.6" fill="${PIN_RED}"/>`,
  road: `<path d="M16.2 25 18.9 15M23.8 25 21.1 15" stroke="${PIN_RED}" stroke-width="1.5" stroke-linecap="round" fill="none"/><path d="M20 16.2v1.6M20 19.6v1.8M20 23.2v1.8" stroke="${PIN_RED}" stroke-width="1.1" stroke-linecap="round"/>`,
  wave: `<path d="M14.8 18.2q1.3-1.6 2.6 0t2.6 0 2.6 0 2.6 0M14.8 22.2q1.3-1.6 2.6 0t2.6 0 2.6 0 2.6 0" fill="none" stroke="${PIN_RED}" stroke-width="1.5" stroke-linecap="round"/>`,
});

// Catmull-Rom through the points, n samples per segment.
function spline(pts, n = 12) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3)));
    }
  }
  out.push(pts[pts.length - 1].slice());
  return out;
}

// The point a fraction k (0..1) of the way along a polyline, by length.
export function pointAlong(pts, k) {
  if (!pts.length) return [0, 0];
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(l); total += l; }
  let d = clamp01(k) * total;
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) {
      const f = seg[i] ? Math.min(1, d / seg[i]) : 0;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f];
    }
    d -= seg[i];
  }
  return pts[pts.length - 1].slice();
}

// kind: journey | town | city | road | ocean | home; seedText: the lyric line.
export function moodSpec(kind, seedText, aspect = 2.8) {
  if (kind === "city") {   // a dense downtown: the real map's tightest grid
    const s = mapSpec("mood|" + seedText, "neighborhood", aspect, "");
    return { ...s, mood: "city", glyph: MOMENT_GLYPH.city };
  }
  const r = rng(hashSeed(kind + "|" + String(seedText).toLowerCase()));
  const R = (a, b) => a + (b - a) * r();
  const A = aspect;
  const out = { style: kind, mood: kind, aspect: A, water: [], parks: [], plazas: [], blocks: [], regions: [], roads: [], borders: [],
    channel: null, fields: [], sand: [], lots: [], minor: [], route: null, start: null, label: "", glyph: MOMENT_GLYPH[kind] || "dot",
    pin: [R(0.44, 0.56), R(0.64, 0.7)] };
  const blob = (cx, cy, rx, ry, n = 10) => {
    const ph = R(0, 6.28), pts = [];
    for (let i = 0; i < n; i++) { const a = ph + (i / n) * Math.PI * 2, k = R(0.8, 1.12); pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]); }
    return pts;
  };
  const wave = (y0, amp, n = 18, x0 = -0.3, x1 = A + 0.3) => {
    const ph = R(0, 6.28), f = R(1.3, 2.2), ph2 = R(0, 6.28), pts = [];
    for (let i = 0; i <= n; i++) { const x = x0 + ((x1 - x0) * i) / n; pts.push([x, y0 + amp * Math.sin(ph + x * f) + amp * 0.3 * Math.sin(ph2 + x * f * 2.6)]); }
    return pts;
  };
  // a patchwork of fields over the whole map (the countryside around)
  const fields = (keep = 0.7) => {
    const ang = R(-0.5, 0.5), ca = Math.cos(ang), sa = Math.sin(ang), s = R(0.2, 0.28), s2 = s * R(0.7, 1.1);
    const L = A + 1;
    for (let u = -L; u < L; u += s) for (let v = -L; v < L; v += s2) {
      const P = (a, b) => [A / 2 + a * ca - b * sa, 0.5 + a * sa + b * ca];
      const c = P(u + s / 2, v + s2 / 2);
      if (c[0] < -0.3 || c[0] > A + 0.3 || c[1] < -0.3 || c[1] > 1.3 || r() > keep) continue;
      const ins = 0.06;
      const shade = ["field", "field2", "field3"][Math.floor(R(0, 3))];
      out.fields.push({ shade, poly: [[u + s * ins, v + s2 * ins], [u + s * (1 - ins), v + s2 * ins], [u + s * (1 - ins), v + s2 * (1 - ins)], [u + s * ins, v + s2 * (1 - ins)]].map(([a, b]) => P(a, b)) });
    }
  };
  // a small grid of streets and blocks inside a blob (a town centre)
  const cluster = (cx, cy, rx, ry, s, keep) => {
    const poly = blob(cx, cy, rx, ry, 11);
    const ang = R(-0.6, 0.6), ca = Math.cos(ang), sa = Math.sin(ang), s2 = s * R(1, 1.35);
    const P = (u, v) => [cx + u * ca - v * sa, cy + u * sa + v * ca];
    const L = Math.max(rx, ry) * 1.6;
    const streets = [], blocks = [];
    for (let u = -L; u <= L; u += s) streets.push([P(u, -L), P(u, L)]);
    for (let v = -L; v <= L; v += s2) streets.push([P(-L, v), P(L, v)]);
    for (let u = -L; u < L; u += s) for (let v = -L; v < L; v += s2) {
      if (r() > keep) continue;
      const ins = 0.18, j = () => R(-0.05, 0.05) * s;
      blocks.push([[u + s * ins, v + s2 * ins], [u + s * (1 - ins), v + s2 * ins], [u + s * (1 - ins), v + s2 * (1 - ins)], [u + s * ins, v + s2 * (1 - ins)]].map(([a, b]) => P(a + j(), b + j())));
    }
    out.regions.push({ poly, streets, blocks, dense: false, smooth: true });
  };

  if (kind === "town") {
    fields(0.75);
    const cx = A * R(0.44, 0.56), cy = R(0.52, 0.6);
    cluster(cx, cy, R(0.62, 0.78), R(0.42, 0.5), R(0.085, 0.1), 0.82);
    out.roads.push({ pts: wave(cy + R(-0.06, 0.06), R(0.03, 0.06), 14), cls: "major" });
    const tilt = R(-0.3, 0.3);
    out.roads.push({ pts: [[cx - 0.8 * tilt, -0.3], [cx, cy], [cx + 0.8 * tilt, 1.3]], cls: "major" });
    if (r() < 0.6) { const c = wave(R(0.12, 0.2), R(0.02, 0.04), 18); out.water.push([...c.map(([x, y]) => [x, y - 0.04]), ...c.reverse().map(([x, y]) => [x, y + 0.04])]); }
    out.parks.push(blob(cx + R(-0.5, 0.5), cy - R(0.15, 0.25), R(0.08, 0.12), R(0.06, 0.09), 8));
    out.pin = [cx / A + R(-0.04, 0.04), R(0.64, 0.7)];
    out.minor.push(wave(R(0.85, 0.95), 0.03, 12));
  } else if (kind === "home") {
    // a quiet suburb: curving streets with house lots along them, trees, the pin on one house
    const ys = [R(0.1, 0.18), R(0.42, 0.48), R(0.78, 0.84)];
    const streets = ys.map((y) => wave(y, R(0.02, 0.05), 20));
    for (const st of streets) out.minor.push(st);
    for (let k = 0, n = 3; k < n; k++) {   // a few cross streets
      const x = ((k + 0.5) / n) * A + R(-0.2, 0.2);
      out.minor.push([[x + R(-0.1, 0.1), -0.3], [x + R(-0.06, 0.06), 0.5], [x + R(-0.1, 0.1), 1.3]]);
    }
    const yAt = (st, x) => { for (let i = 1; i < st.length; i++) if (st[i][0] >= x) { const a = st[i - 1], b = st[i], f = (x - a[0]) / (b[0] - a[0]); return a[1] + (b[1] - a[1]) * f; } return st[st.length - 1][1]; };
    const lw = 0.075, lh = 0.06;
    for (const st of streets) for (const side of [-1, 1]) for (let x = -0.1; x < A + 0.1; x += 0.12) {
      if (r() < 0.18) continue;
      const y = yAt(st, x) + side * 0.075;
      const w = lw * R(0.85, 1.1), h = lh * R(0.85, 1.1);
      out.lots.push([[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]);
    }
    for (let k = 0; k < 7; k++) out.parks.push(blob(R(0, A), R(0.05, 0.95), R(0.025, 0.045), R(0.02, 0.035), 7));
    out.parks.push(blob(A * R(0.15, 0.3), R(0.55, 0.7), R(0.12, 0.16), R(0.07, 0.09), 9));
    const px = A * R(0.46, 0.56);
    out.pin = [px / A, yAt(streets[1], px) + 0.075 + 0.14];   // a house on the near side of the middle street
    out.pin[1] = Math.min(0.76, Math.max(0.64, out.pin[1]));
    // the home lot itself, a little larger and clear of the street
    const hy = out.pin[1] - 0.01;
    out.plazas.push([[px - 0.05, hy - 0.04], [px + 0.05, hy - 0.04], [px + 0.05, hy + 0.035], [px - 0.05, hy + 0.035]]);
  } else if (kind === "ocean") {
    // the sea on top, a strip of beach, a coast road and a few streets behind it; the pin on the sand
    const shore = wave(R(0.5, 0.56), R(0.025, 0.05), 24);
    const sandEnd = shore.map(([x, y]) => [x, y + R(0.075, 0.09)]);
    out.water.push([...shore, [A + 0.3, -0.3], [-0.3, -0.3]]);
    out.sand.push([...shore, ...[...sandEnd].reverse()]);
    const road = sandEnd.map(([x, y]) => [x, y + 0.05]);
    out.roads.push({ pts: road, cls: "major" });
    const behind = [...road.map(([x, y]) => [x, y + 0.04]), [A + 0.5, 1.4], [-0.5, 1.4]];
    const ang = R(-0.3, 0.3), ca = Math.cos(ang), sa = Math.sin(ang), s = R(0.09, 0.11), s2 = s * R(1, 1.3);
    const P = (u, v) => [A / 2 + u * ca - v * sa, 0.8 + u * sa + v * ca];
    const streets = [], blocks = [];
    for (let u = -A; u <= A; u += s) streets.push([P(u, -1), P(u, 1)]);
    for (let v = -1; v <= 1; v += s2) streets.push([P(-A, v), P(A, v)]);
    for (let u = -A; u < A; u += s) for (let v = -1; v < 1; v += s2) {
      if (r() > 0.7) continue;
      blocks.push([[u + s * 0.18, v + s2 * 0.18], [u + s * 0.82, v + s2 * 0.18], [u + s * 0.82, v + s2 * 0.82], [u + s * 0.18, v + s2 * 0.82]].map(([a, b]) => P(a, b)));
    }
    out.regions.push({ poly: behind, streets, blocks, dense: false });
    const px = A * R(0.42, 0.58);
    const i = shore.findIndex(([x]) => x >= px);
    const sy = shore[Math.max(0, i)][1], ey = sandEnd[Math.max(0, i)][1];
    out.pin = [px / A, Math.max(0.62, (sy + ey) / 2 + 0.01)];
    // a few soft swells on the water, short and parallel to the shore
    out.swells = [];
    for (let k = 0; k < 7; k++) {
      const x0 = R(-0.1, A - 0.3), len = R(0.25, 0.5), y = R(0.08, 0.42);
      if (y > out.pin[1] - 0.25 && Math.abs(x0 + len / 2 - px) < 0.4) continue;
      const pts = [];
      for (let i = 0; i <= 6; i++) { const x = x0 + (len * i) / 6; pts.push([x, y + 0.012 * Math.sin(i * 1.4)]); }
      out.swells.push(pts);
    }
    for (let k = 0; k < 3; k++) out.parks.push(blob(R(0.1, A - 0.1), R(0.82, 1), R(0.05, 0.09), R(0.04, 0.06), 8));
  } else if (kind === "road") {
    // open country: fields, a river, a highway sweeping across; the dot drives along it to the pin
    fields(0.8);
    if (r() < 0.7) { const c = wave(R(0.12, 0.22), R(0.03, 0.06), 18); out.water.push([...c.map(([x, y]) => [x, y - 0.035]), ...c.reverse().map(([x, y]) => [x, y + 0.035])]); }
    for (let k = 0; k < 3; k++) {
      const x = A * R(0.1, 0.9);
      out.minor.push([[x + R(-0.2, 0.2), -0.3], [x + R(-0.1, 0.1), 0.5], [x + R(-0.2, 0.2), 1.3]]);
    }
    out.minor.push(wave(R(0.84, 0.94), 0.03, 12));
    const y0 = R(0.22, 0.36), y1 = R(0.64, 0.7), bend = (r() < 0.5 ? -1 : 1) * R(0.12, 0.2), END = 0.82;
    const hy = (t) => y0 + (y1 - y0) * (t / END) + bend * Math.sin((Math.PI * t) / END);
    const hw = [];
    for (let i = 0; i <= 40; i++) { const t = -0.12 + (1.24 * i) / 40; hw.push([t * A, hy(t)]); }
    out.roads.push({ pts: hw, cls: "highway" });
    const route = [];
    for (let i = 0; i <= 40; i++) { const t = 0.04 + ((END - 0.04) * i) / 40; route.push([t * A, hy(t)]); }
    out.route = { pts: route, dotted: false };
    out.pin = [END, y1];
    cluster(END * A + R(-0.04, 0.08), y1 - R(0.02, 0.08), R(0.2, 0.26), R(0.16, 0.2), 0.08, 0.8);   // where the road arrives
  } else {
    // journey: from one little town to another, a dotted route between them along the roads
    fields(0.65);
    const sx = A * R(0.1, 0.16), sy = R(0.32, 0.52);
    const ex = A * R(0.82, 0.88), ey = R(0.64, 0.7);
    cluster(sx, sy, R(0.26, 0.32), R(0.2, 0.24), 0.085, 0.85);
    cluster(ex, ey - 0.04, R(0.26, 0.32), R(0.2, 0.24), 0.085, 0.85);
    if (r() < 0.75) {   // a river the route crosses
      const x0 = A * R(0.42, 0.58);
      const c = [];
      for (let i = 0; i <= 14; i++) { const y = -0.3 + (1.6 * i) / 14; c.push([x0 + 0.08 * Math.sin(y * 3 + R(0, 0.3)), y]); }
      out.water.push([...c.map(([x, y]) => [x - 0.035, y]), ...[...c].reverse().map(([x, y]) => [x + 0.035, y])]);
    }
    const ctrl = [[sx, sy], [A * R(0.32, 0.4), R(0.2, 0.8)], [A * R(0.6, 0.68), R(0.25, 0.8)], [ex, ey]];
    const pts = spline(ctrl, 14);
    out.roads.push({ pts: [[sx - 0.4, sy + R(-0.1, 0.1)], ...pts, [ex + 0.4, ey + R(-0.1, 0.1)]], cls: "major" });
    for (let k = 0; k < 3; k++) out.minor.push(wave(R(0.1, 0.95), R(0.03, 0.07), 12));
    out.route = { pts, dotted: true };
    out.start = [sx / A, sy];
    out.pin = [ex / A, ey];
  }
  return out;
}

// Extra layers of mood maps; drawMap calls it before the roads (lots, fields, sand, minor roads).
export function drawMoodUnder(ctx, spec, path, smooth) {
  const C = MAP_COLORS;
  for (const f of spec.fields || []) { path(f.poly); ctx.fillStyle = C[f.shade]; ctx.fill(); }
  for (const s of spec.sand || []) { smooth(s); ctx.fillStyle = C.sand; ctx.fill(); }
}
export function drawMoodOver(ctx, spec, path) {
  const C = MAP_COLORS;
  for (const l of spec.lots || []) { path(l); ctx.fillStyle = C.lot; ctx.fill(); }
  ctx.strokeStyle = C.minor; ctx.lineWidth = 0.014;
  for (const m of spec.minor || []) { path(m, false); ctx.stroke(); }
}

// The route as SVG path data in spec units.
export function routeD(pts) {
  return pts.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(4) + " " + y.toFixed(4)).join("");
}

// The travelling dot, a pure function of lyric time: k 0..1 along the route (eased), dot
// opacity (it fades in with the card and melts into the pin on arrival). Reduced motion: no
// travel, the route is shown static.
export function travelAt(pos, t0, t1, reduced = false) {
  if (reduced) return { k: 1, dot: 0 };
  const k = t1 > t0 ? clamp01((pos - t0) / (t1 - t0)) : pos >= t1 ? 1 : 0;
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * k);
  const dot = clamp01((pos - t0 + 250) / 200) * (1 - clamp01((pos - t1 - 120) / 260));
  return { k: ease, dot };
}

// When a moment card's dot leaves and arrives: from the line's first sung word to just before
// its last word ends (at least 0.7 s of travel).
export function travelWindow(wt, start, sungEnd) {
  const t0 = wt.length ? wt[0].start_ms : start;
  return { t0, t1: Math.max(t0 + 700, sungEnd - 120) };
}
