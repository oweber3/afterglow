// Expanded cover: which source to show for this window and how to place it.
// Pure, no DOM. Motion artwork is the backend's optional, unofficial feature.

const URL_OK = /^\/motion\/[\w.-]+\.mp4$/;

// Nominal width/height of each source. "wide" is optional and not seen in
// practice yet; the real aspect from the video's metadata wins once known.
export const ASPECT = { still: 1, square: 1, tall: 3 / 4, wide: 16 / 9 };

// Expanded cover modes. "fit" (the default) is the whole cover at the largest
// size that fits; "fill" covers the screen edge to edge, cropping.
export const MODES = ["fit", "fill"];
export const DEFAULT_MODE = "fit";
export const normMode = (v) => (v === "fill" ? "fill" : DEFAULT_MODE);

const cleanUrl = (u) => (typeof u === "string" && URL_OK.test(u) ? u : null);

/**
 * Crop position for Fill: centred, biased a little upward on a landscape
 * window (cover subjects tend to sit above centre). Fractions 0..1, as in
 * CSS object-position.
 */
export function cropPosition(width, height) {
  return width > height ? { x: 0.5, y: 0.4 } : { x: 0.5, y: 0.5 };
}

/**
 * coverGeometry(aspect, W, H, pos?)
 *   Fill: the source scaled to cover W x H -> { w, h } (px, >= the window).
 *   fitScale: the factor (<= 1) that turns that into the largest size that
 *   fits (Fit). crop: the share of the source's width/height cut off in Fill.
 *   offX/offY: the shift (px, at Fill size) that puts pos at the crop.
 */
export function coverGeometry(aspect, W, H, pos = cropPosition(W, H)) {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const w = Math.max(W, H * a);
  const h = w / a;
  const fitScale = Math.min(W / w, H / h);
  return {
    w, h, fitScale,
    crop: { x: 1 - W / w, y: 1 - H / h },
    offX: (0.5 - pos.x) * (w - W),
    offY: (0.5 - pos.y) * (h - H),
  };
}

/**
 * chooseArt(track.motion, innerWidth, innerHeight)
 *   -> { url, variant, aspect, position, crop }
 * The motion video whose shape is closest to the window's (least cropping in
 * Fill, least empty space in Fit): tall (3:4) on a portrait window, square
 * (or wide, if a "wide" key ever appears) on a landscape one. With no usable
 * video: { url: null, variant: "still", aspect: 1, ... } (the still cover).
 * Only plain /motion/<file>.mp4 paths are used. crop is Fill's crop.
 */
export function chooseArt(motion, width, height) {
  const winA = width > 0 && height > 0 ? width / height : 1;
  let best = null, bestD = Infinity;
  if (motion && typeof motion === "object") {
    for (const variant of ["square", "tall", "wide"]) {
      const url = cleanUrl(motion[variant]);
      if (!url) continue;
      const d = Math.abs(Math.log(ASPECT[variant] / winA));
      if (d < bestD - 1e-9) { best = { url, variant }; bestD = d; }
    }
  }
  const variant = best ? best.variant : "still";
  const aspect = ASPECT[variant];
  const position = cropPosition(width, height);
  const { crop } = coverGeometry(aspect, width, height, position);
  return { url: best ? best.url : null, variant, aspect, position, crop };
}

// Backwards-compatible: just the video, or null.
export function pickMotion(motion, width, height) {
  const c = chooseArt(motion, width, height);
  return c.url ? { url: c.url, variant: c.variant } : null;
}
