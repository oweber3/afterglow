// The drifting background's pose clock. Its colour fields move a fraction of a percent of the
// screen per frame, so 30 poses a second look exactly like 60, and every frame not drawn is a
// full-screen composite the GPU does not pay for. The pose is taken inside the view's own frame
// loop (constellation.js, frame()) rather than from a loop of the background's own: two 30 Hz
// grids out of phase fill every frame of a 60 Hz screen, and the compositor then paints the
// screen twice as often for the same picture (see the Album view, shared/backdrop.js).
export const AMBIENT_STEP_MS = 1000 / 30;   // one pose every other frame at 60 Hz

// true when the fields should take their new pose at `now` (ms) after last doing so at `lastAt`.
// The 4 ms slack keeps a 60 Hz loop with a little jitter at exactly every other frame.
export function ambientDue(now, lastAt) {
  return now - lastAt >= AMBIENT_STEP_MS - 4;
}
