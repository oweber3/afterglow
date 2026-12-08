// Ribbon's multiline spacing, with no DOM: a long line is set on consecutive S-curves, one row
// each. Those curves are one shape, one under the other, so the room between two rows is the same
// everywhere along them — and what a row takes is its type's ink plus the lift the word being sung
// takes off its curve. Spacing the rows by less than the two together let a word that was sung
// reach into the row above it.

// A lyric glyph's own height, in em: the ascent and the descent of the bundled fonts together.
export const ROW_INK = 1.4;
// The word being sung rises off its curve by this much, in em: ribbon.js's LIFT (0.17) times the
// 1.4 its spring may overshoot.
export const ROW_LIFT = 0.24;
// Rows sit this far apart, in em: a lifted row's ink, and clear air above it.
export const ROW_GAP = 1.75;
// The furthest apart portrait spreads the rows of one line, in em.
export const ROW_SPREAD_MAX = 3.2;

// The em of height a line of `n` rows takes, one under the other.
export function rowFit(n) {
  return (Math.max(1, n) - 1) * ROW_GAP + ROW_INK;
}

// Distance between the curves of two rows, in px. Portrait spreads the rows of a 2-row line out so
// it fills the middle of the height; a row never comes closer than ROW_GAP to the one above it.
export function rowGap(n, fs, { portrait, H, reserve, A }) {
  if (!(n >= 2)) return fs * ROW_GAP;
  if (!portrait) return fs * ROW_GAP;
  const target = Math.min(0.78, 0.2 + 0.13 * n) * (H - reserve);
  const gap = (target - 2 * A - ROW_INK * fs) / (n - 1);
  return Math.max(ROW_GAP * fs, Math.min(ROW_SPREAD_MAX * fs, gap));
}
