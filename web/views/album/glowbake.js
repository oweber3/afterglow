// The breathing glow behind the cover, pre-blurred once per palette and size.
//
// It used to be a circle of three radial gradients with `filter: blur(9vmin)`
// inside #glows, which album.js scales every frame with the music. A CSS blur
// on a moving layer is recomputed by the GPU on every frame, at full screen
// resolution (about a quarter of the view's GPU time, measured with
// tests/perf `multi`). The same picture is now drawn into a small canvas and
// blurred there once; the compositor only scales the finished bitmap. A blur
// this wide has no fine detail, so the upscaled bitmap looks the same
// (compared pixel by pixel against the CSS version).
//
//   const bake = glowBaker(el);   // el: a .glow element (the box of the unblurred circle)
//   bake.paint(palette);          // ["#rrggbb" x3], on a palette change
//   bake.resize();                // after the layout changed (a ResizeObserver does this)

import { effectPixels } from "../../shared/quality.js";

export const BLUR_VMIN = 9;     // the CSS blur radius (standard deviation), as before
export const MARGIN_SIGMAS = 3; // the blur reaches this far beyond the circle (3 sigma: < 0.5 %)
export const BITMAP_PX = 256;   // bitmap size for the whole (circle + margin) square

// The three gradients, in CSS order (the first one is on top): centre (fractions
// of the box) and where the colour has faded to nothing (fraction of the
// distance to the farthest corner, CSS's default `circle` size).
export const GRADIENTS = [
  { x: 0.35, y: 0.35, stop: 0.62 },
  { x: 0.70, y: 0.65, stop: 0.62 },
  { x: 0.60, y: 0.20, stop: 0.55 },
];

// Pure geometry. d: the circle's diameter in CSS px; vmin: 1vmin in CSS px.
// Returns the bitmap square (side `size`), the circle inside it, the blur
// radius in bitmap px, and how far (CSS px) the canvas reaches out of the box.
export function bakeGeometry(d, vmin, size = BITMAP_PX) {
  const sigma = BLUR_VMIN * vmin;
  const margin = MARGIN_SIGMAS * sigma;
  const total = d + 2 * margin;
  const k = total > 0 ? size / total : 0;
  return { size, k, margin, inset: margin * k, diameter: d * k, blur: sigma * k };
}

// Farthest-corner distance from (x, y) in a w x h box: CSS's size for `circle`.
export function farthestCorner(x, y, w, h) {
  return Math.max(Math.hypot(x, y), Math.hypot(w - x, y), Math.hypot(x, h - y), Math.hypot(w - x, h - y));
}

// "#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" as rgba() with its alpha times `a`.
export function rgba(hex, a) {
  let h = String(hex).replace(/^#/, "");
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  const al = h.length === 8 ? n(6) / 255 : 1;
  return `rgba(${n(0)},${n(2)},${n(4)},${+(al * a).toFixed(4)})`;
}

// Can this browser blur on a 2D canvas? (Chromium/Electron can; else keep the CSS blur.)
export function canvasBlurWorks(doc = globalThis.document) {
  try {
    const c = doc.createElement("canvas").getContext("2d");
    if (!c || !("filter" in c)) return false;
    c.filter = "blur(2px)";
    return c.filter === "blur(2px)";
  } catch { return false; }
}

export function glowBaker(el, doc = globalThis.document, win = globalThis) {
  const canvas = doc.createElement("canvas");
  canvas.className = "glowBake";
  canvas.width = canvas.height = BITMAP_PX;
  canvas.setAttribute("aria-hidden", "true");
  el.appendChild(canvas);
  el.classList.add("baked");
  const src = doc.createElement("canvas");  // the sharp circle, before the blur
  src.width = src.height = BITMAP_PX;
  let size = BITMAP_PX;
  let palette = null, lastKey = "";

  function draw() {
    if (!palette) return;
    const d = el.offsetWidth;
    const vmin = Math.min(win.innerWidth, win.innerHeight) / 100;
    const key = `${palette.join()}|${d}|${vmin}|${size}`;
    if (key === lastKey || !(d > 0)) return;
    lastKey = key;
    const g = bakeGeometry(d, vmin, size);
    // the canvas covers the box plus the blur's reach on every side
    const m = `${(-g.margin).toFixed(2)}px`, side = `${(d + 2 * g.margin).toFixed(2)}px`;
    Object.assign(canvas.style, { left: m, top: m, width: side, height: side });
    const s = src.getContext("2d");
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.clearRect(0, 0, size, size);
    s.save();
    s.translate(g.inset, g.inset);
    s.beginPath();
    s.arc(g.diameter / 2, g.diameter / 2, g.diameter / 2, 0, Math.PI * 2);
    s.clip();
    // CSS paints the last background first
    for (let i = GRADIENTS.length - 1; i >= 0; i--) {
      const { x, y, stop } = GRADIENTS[i];
      const cx = x * g.diameter, cy = y * g.diameter;
      const r = farthestCorner(cx, cy, g.diameter, g.diameter);
      const grad = s.createRadialGradient(cx, cy, 0, cx, cy, r);
      // fade to the same colour at alpha 0 (what CSS's premultiplied "transparent" does)
      grad.addColorStop(0, rgba(palette[i], 1));
      grad.addColorStop(stop, rgba(palette[i], 0));
      grad.addColorStop(1, rgba(palette[i], 0));
      s.fillStyle = grad;
      s.fillRect(0, 0, g.diameter, g.diameter);
    }
    s.restore();
    const c = canvas.getContext("2d");
    c.clearRect(0, 0, size, size);
    c.filter = `blur(${g.blur.toFixed(2)}px)`;
    c.drawImage(src, 0, 0);
    c.filter = "none";
  }

  let ro = null;
  if (typeof win.ResizeObserver === "function") {
    ro = new win.ResizeObserver(() => draw());
    ro.observe(el);
  }
  win.addEventListener?.("resize", () => draw());

  return {
    paint(p) { palette = p.slice(0, 3); draw(); },
    setScale(scale) {
      const next = effectPixels(BITMAP_PX, scale);
      if (next === size) return;
      size = next;
      src.width = src.height = canvas.width = canvas.height = size;
      draw();
    },
    resize: draw,
    canvas,
  };
}
