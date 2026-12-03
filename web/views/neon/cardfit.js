// Fitting the title card (pure, no DOM). Words never break inside on their
// own, so the widest word (measured at the CSS size, margins included) sets
// the limit: a title that already fits keeps the CSS size; a long title with
// no spaces (Chinese, Japanese, one very long word) is shrunk to fit, down to
// MIN_SCALE of the CSS size, and below that it is broken into pieces that wrap
// onto more rows instead of being cut off.
export const FIT_SAFETY = 0.98;
export const MIN_SCALE = 0.6;

export function cardFontSize(basePx, widestPx, boxW) {
  if (!(basePx > 0)) return 0;
  if (!(widestPx > 0) || !(boxW > 0) || widestPx <= boxW) return basePx;
  return basePx * (boxW / widestPx) * FIT_SAFETY;
}

// Characters of a word, keeping emoji and accents with their letter.
function graphemes(text) {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

// Split a word that is wordPx wide into pieces no wider than boxW (assuming
// evenly wide characters, with a little room to spare). A word that fits is
// returned whole.
export function splitLongWord(text, wordPx, boxW) {
  const g = graphemes(String(text || ""));
  if (!(wordPx > boxW) || !(boxW > 0) || g.length < 2) return [String(text || "")];
  const per = Math.max(1, Math.floor((g.length * boxW * 0.92) / wordPx));
  const out = [];
  for (let i = 0; i < g.length; i += per) out.push(g.slice(i, i + per).join(""));
  return out;
}
