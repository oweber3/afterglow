// Lens: how each word on the wheel looks. Pure, no DOM (tests/test_lens.mjs).

// Keep the same word treatment on repeat, seek, and resize.
export function wordStyle(text, lineIndex, wordIndex) {
  let hash = (2166136261 ^ lineIndex) >>> 0;
  for (const character of `${text} ${wordIndex}`) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16777619) >>> 0;
  }

  return { size: 0.95 + 0.07 * (hash % 4) };
}

// A word's look:
//   "next"  still to come: dim, never highlighted (the words below the one being sung)
//   "now"   being sung: lit in the highlight colour
//   "sung"  already sung: keeps the lit colour as it rolls up and away
// index: the word; current: the word the line is on; started: whether `current` has begun
// (the line's first word waits unlit until it is sung); leaving: the line is rolling away, so
// its last word is sung too.
export function wordLook(index, current, started, leaving = false) {
  if (index < current) return "sung";
  if (index > current || !started) return "next";
  return leaving ? "sung" : "now";
}
