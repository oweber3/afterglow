// Ribbon's multiline spacing, with no DOM: a long line is set on consecutive S-curves, one row
// each. Those curves are one shape, one under the other, so the room between two rows is the same
// everywhere along them — and what a row takes is its type's ink plus the lift the word being sung
// takes off its curve.
//
// Ordinary lyrics are spaced and set exactly as they always were (1.5 em between rows, and the
// 1.5 em + 1.25 em a line is fitted to). Only the lift of the word being sung gives way: it never
// rises further than the air the spacing leaves over a row's ink, so a sung word cannot reach into
// the row above it.

// A lyric glyph's own height, in em: the ascent and the descent of the bundled fonts together.
export const ROW_INK = 1.4;
// The em one row is taken to need when the type is fitted to the height: the figure origin/develop
// fits a line of rows to (1.5 em between rows, 1.25 em for a row itself).
export const ROW_FIT_INK = 1.25;
// Rows sit this far apart, in em: the spacing ordinary lyrics have always had.
export const ROW_GAP = 1.5;
// The furthest a word may lift off its curve, in em: the air the spacing leaves over a row's ink, so
// a lifted word never reaches the row above it.
export const ROW_LIFT = Math.max(0, ROW_GAP - ROW_INK);
// The furthest apart portrait spreads the rows of one line, in em.
export const ROW_SPREAD_MAX = 3.2;

// The em of height a line of `n` rows takes, one under the other.
export function rowFit(n) {
  return (Math.max(1, n) - 1) * ROW_GAP + ROW_FIT_INK;
}

// Distance between the curves of two rows, in px. Portrait spreads the rows of a 2-row line out so
// it fills the middle of the height; a row never comes closer than ROW_GAP to the one above it.
export function rowGap(n, fs, { portrait, H, reserve, A }) {
  if (!(n >= 2)) return fs * ROW_GAP;
  if (!portrait) return fs * ROW_GAP;
  const target = Math.min(0.78, 0.2 + 0.13 * n) * (H - reserve);
  const gap = (target - 2 * A - ROW_FIT_INK * fs) / (n - 1);
  return Math.max(ROW_GAP * fs, Math.min(ROW_SPREAD_MAX * fs, gap));
}

// How far a word being sung rises off its curve, in px: the lift the view asks for, held to the air
// between two rows, so a word sung in one row cannot reach into the row above it.
export function rowLift(em, fs, row) {
  if (!(em > 0)) return 0;
  return (row === 0 ? em : Math.min(em, ROW_LIFT)) * fs;
}
