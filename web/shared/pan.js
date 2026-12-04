// Dragging a cover-fitted picture to choose which part of it shows. Shared by the Album view's
// Fill mode (web/views/album) and the "cover" background behind every other view (backdrop.js).
//
// The crop is a position (x, y), fractions 0..1 as in CSS object-position: 0 shows the left /
// top edge of the picture, 1 the right / bottom edge. Clamping it to 0..1 is what keeps the
// picture from being dragged past its edges (no gaps). Pure, no DOM.

export const PAN_MAX_ALBUMS = 200;   // remembered crops per screen
export const PAN_CLICK_PX = 5;       // a press that moved further is a drag, not a click
export const PAN_RESET_MS = 260;     // double-click back to the default crop

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clampPos = (v) => (Number.isFinite(v) ? clamp01(v) : 0.5);

/** The default crop: a little above the middle on a landscape screen (faces, titles), else centred. */
export function cropPosition(width, height) {
  return width > height ? { x: 0.5, y: 0.4 } : { x: 0.5, y: 0.5 };
}

/** A stored or hand-made position -> { x, y } in 0..1, or null when unusable. */
export function normPan(v) {
  if (Array.isArray(v) && v.length === 2) v = { x: v[0], y: v[1] };
  if (!v || typeof v !== "object" || !Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
  return { x: clamp01(v.x), y: clamp01(v.y) };
}

/**
 * dragPan(start, dx, dy, g, W, H) -> { x, y }
 *   start   the position when the press began
 *   dx, dy  how far the pointer has moved since (px, on screen)
 *   g       { w, h }: the size the dragged layer is shown at (its cover-fit size)
 * The picture follows the pointer 1:1 (drag right = the picture moves right, so
 * more of its left side shows) and stops at its edges. An axis with nothing
 * cropped (the picture exactly as wide as the window) does not move.
 */
export function dragPan(start, dx, dy, g, W, H) {
  const rx = g.w - W, ry = g.h - H;
  return {
    x: rx > 0.5 ? clampPos(start.x - dx / rx) : clampPos(start.x),
    y: ry > 0.5 ? clampPos(start.y - dy / ry) : clampPos(start.y),
  };
}

/** Whether the picture can move at all (something is cropped). */
export const canPan = (g, W, H) => !!g && (g.w - W > 0.5 || g.h - H > 0.5);

/** Ease from one position to another, t 0..1 (ease-out cubic; t >= 1 lands exactly). */
export function easePan(from, to, t) {
  if (!(t < 1)) return { x: to.x, y: to.y };
  const k = t <= 0 ? 0 : 1 - Math.pow(1 - t, 3);
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
}

/**
 * coverRect(aspect, W, H, pos) -> { w, h, x, y }: a picture of width/height `aspect` scaled to
 * cover W x H, and where its top-left corner sits (px) so that `pos` is the part showing.
 */
export function coverRect(aspect, W, H, pos = cropPosition(W, H)) {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const w = Math.max(W, H * a), h = w / a;
  return { w, h, x: (W - w) * clampPos(pos.x), y: (H - h) * clampPos(pos.y) };
}

/** The album a crop belongs to: artist + album (case-insensitive), else the art; null = not remembered. */
export function albumKey(t) {
  if (!t || typeof t !== "object") return null;
  const s = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const album = s(t.album), artist = s(t.artist);
  if (album) return `a:${artist}␟${album}`;
  if (typeof t.art_url === "string" && t.art_url) return `u:${t.art_url}`;
  return null;
}

/** Parse the stored map (JSON text) -> a plain object of key -> [x, y]; bad input -> {}. */
export function readPans(text) {
  let o;
  try { o = JSON.parse(text || "{}"); } catch { return {}; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return {};
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    const p = normPan(v);
    if (p) out[k] = [p.x, p.y];
  }
  return out;
}

/**
 * rememberPan(map, key, pos, max) -> a new map with key last (most recent) and at
 * most max entries (the oldest go). pos null forgets the key. Rounded to 4 digits
 * (a tenth of a pixel on any screen) to keep the store small.
 */
export function rememberPan(map, key, pos, max = PAN_MAX_ALBUMS) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) if (k !== key) out[k] = v;
  if (key && pos) out[key] = [Math.round(clampPos(pos.x) * 1e4) / 1e4, Math.round(clampPos(pos.y) * 1e4) / 1e4];
  const keys = Object.keys(out);
  for (let i = 0; i < keys.length - max; i++) delete out[keys[i]];
  return out;
}

// What a press must not start a background drag on: anything the view or the shared chrome
// handles itself (controls, the control bar, the quick panel, links and form fields). A view can
// mark more with data-no-pan.
export const NO_PAN_SELECTOR = [
  "button", "a[href]", "input", "select", "textarea", "label", "summary", "[contenteditable]",
  "[role=button]", "[role=slider]", "[role=dialog]", "[data-no-pan]",
  ".ag-cb", ".ag-qp",
].join(",");
