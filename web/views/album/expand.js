// Expanded cover: the open/close timeline as a pure function (no DOM, no time).
//
// One progress value p drives everything: 0 = the cover sits in its slot in the
// collapsed view, 1 = it has landed at its expanded place (Fit or Fill). album.js
// moves p with a spring (it may overshoot a little past 1 when opening) and
// reverses it from wherever it is when interrupted, so every output below is a
// continuous function of p and the frame never jumps.
//
// Stages (normal motion):
//   p 0 .. 0.6   the backdrop fades in over the collapsed view (opaque from 0.6 on)
//   p 0.6        the progress bar and controls move between the two views; at this
//                point the collapsed view is hidden and the overlay's text is
//                invisible, so the move cannot be seen
//   p 0.6 .. 1   title, artist, controls and the corner button fade in
//   p 0.4 .. 1   a playing motion video fades out on close (it only fades in after
//                the cover has landed, which album.js times)
// Reduced motion: nothing moves or scales; the expanded view fades in place.

export const BG_END = 0.6;       // backdrop fully opaque from here
export const INFO_START = 0.6;   // title, controls, corner button start fading in
export const SWAP = 0.6;         // controls live in the overlay at p >= SWAP
export const VIDEO_GONE = 0.4;   // a motion video is fully faded out below this
export const REDUCED_SWAP = 0.5;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * expandLook({ p, m, W, H, cover, still, vid, radius, dim, reduced })
 *   p        progress (may leave 0..1 slightly while a spring overshoots)
 *   m        Fit (0) .. Fill (1)
 *   W, H     window size
 *   cover    the collapsed cover: { x, y } centre and w (its width), px
 *   still    coverGeometry() of the still cover; vid: the same for the video (or null)
 *   radius   the collapsed cover's corner radius, px
 *   dim      the collapsed cover's opacity (dimmer while paused)
 * Returns, in the still layer's own units (it is laid out at its Fill size and
 * placed by translate (x, y from the window centre) + scale s):
 *   art: { x, y, s, r (corner radius before scaling), op }
 *   vid: { x, y, s } (the video layer moved with the cover as one piece) or null
 *   shadowSlot / shadowBig: opacity of the collapsed-style / expanded-style shadow
 *   bg, info, chrome: backdrop / title+controls / corner button opacity
 *   video: multiplier for a playing motion video's opacity
 *   controlsInside: whether the progress bar and controls belong in the overlay
 *   hideSlot: hide the collapsed cover (the moving one takes its place)
 */
export function expandLook(o) {
  const { p, m = 0, W, H, cover, still, vid = null, radius = 0, dim = 1, reduced = false } = o;
  const q = clamp01(p);
  const g = reduced ? 1 : p;  // geometry progress
  const sEnd = still.fitScale + (1 - still.fitScale) * m;
  const xEnd = still.offX * m, yEnd = still.offY * m;
  const s0 = cover.w / still.w;
  const s = s0 + (sEnd - s0) * g;
  const x = (cover.x - W / 2) * (1 - g) + xEnd * g;
  const y = (cover.y - H / 2) * (1 - g) + yEnd * g;
  const r = (radius * (1 - clamp01(g))) / s;

  let v = null;
  if (vid) {
    // the whole expanded picture shrinks towards the slot as one piece: the same
    // similarity transform that takes the landed still cover to (x, y, s)
    const k = s / sEnd;
    const vsEnd = vid.fitScale + (1 - vid.fitScale) * m;
    v = { x: x + k * (vid.offX * m - xEnd), y: y + k * (vid.offY * m - yEnd), s: vsEnd * k };
  }

  if (reduced) {
    return {
      art: { x, y, s, r, op: q }, vid: v, shadowSlot: 0, shadowBig: 1,
      bg: q, info: q, chrome: q, video: q, controlsInside: p >= REDUCED_SWAP, hideSlot: false,
    };
  }
  const info = clamp01((p - INFO_START) / (1 - INFO_START));
  return {
    art: { x, y, s, r, op: dim + (1 - dim) * q },
    vid: v,
    shadowSlot: 1 - q,
    shadowBig: q,
    bg: clamp01(p / BG_END),
    info,
    chrome: info,
    video: clamp01((p - VIDEO_GONE) / (1 - VIDEO_GONE)),
    controlsInside: p >= SWAP,
    hideSlot: true,
  };
}

// Spring for the open/close progress: stiffness 300, mass 1. Opening uses the
// view's usual damping 20 (a slight overshoot, then it settles); closing is
// critically damped so the cover lands in its slot without bouncing past it.
// Closing aims a hair past the slot (CLOSE_AIM) and stops the moment p reaches 0,
// so it lands in finite time at a gentle speed instead of creeping the last pixels.
// Integrated in small steps so a reversal keeps position and velocity.
export const OPEN_DAMPING = 20;
export const CLOSE_DAMPING = 2 * Math.sqrt(300);
export const CLOSE_AIM = -0.01;
export function stepSpring(p, v, target, dtMs, damping = OPEN_DAMPING) {
  let left = Math.min(Math.max(dtMs, 0), 64) / 1000;
  while (left > 0) {
    const h = Math.min(left, 0.004);
    v += (300 * (target - p) - damping * v) * h;
    p += v * h;
    left -= h;
  }
  return [p, v];
}

// ---- Fill mode: dragging the artwork to choose the crop ----
// The pan helpers are shared with the "cover" background of the other views: web/shared/pan.js.
export {
  PAN_MAX_ALBUMS, PAN_CLICK_PX, PAN_RESET_MS, normPan, dragPan, canPan, easePan, albumKey, readPans, rememberPan,
} from "../../shared/pan.js";
