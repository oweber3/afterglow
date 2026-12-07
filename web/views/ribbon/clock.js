// One clock for Ribbon's slow background motion (pure functions, no DOM).
//
// The backdrop's colour fields used to drift on a requestAnimationFrame loop of their own, gated
// at 30 Hz. Two loops on two 30 Hz grids write on different frames of a 60 Hz screen, and the
// compositor then has something new on both, so it composites the screen twice as often as the
// cap says for the same picture (see web/shared/backdrop.js and the Album view, which had the
// same pair). The drift now takes its poses inside this view's own frame(), at 30 Hz: a frame the
// view draws anyway, never one it skips.

export const DRIFT_FPS = 30;
export const DRIFT_STEP_MS = 1000 / DRIFT_FPS;

// true when the drift should take its new pose at `now` (ms, a requestAnimationFrame timestamp)
// after last doing so at `lastAt`. The 4 ms slack keeps a 60 Hz loop with a little jitter at
// exactly every other frame (the same rule as album/motion.js glowDue, which this view cannot
// import: a view reads its own files and web/shared).
export function driftDue(now, lastAt) {
  return now - lastAt >= DRIFT_STEP_MS - 4;
}
