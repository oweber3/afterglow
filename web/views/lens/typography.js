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

// ---- random accent words -----------------------------------------------------------------------
// A few words sit in a solid colour box. Which ones is decided by a hash of the track, the line,
// the word and its text, so the same words light up on every replay, after a seek or a resize,
// and in every window: no state, no Math.random. About one word in five, never two in a row, and
// never a one-letter word or bare punctuation.

export const ACCENT_SHARE = 0.25; // chance a word is picked; dropping a pick next to another gives ~1 in 5

function hashOf(parts) {
  let hash = 2166136261;
  for (const character of parts.join("\u0001")) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16777619) >>> 0;
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 2246822519) >>> 0;
  hash ^= hash >>> 13;
  return hash >>> 0;
}

function pickable(text) {
  return Array.from(String(text).replace(/[^\p{L}\p{N}]/gu, "")).length >= 2;
}

// For each word of a line (texts: the words' text), whether it sits in the box.
export function accentWords(trackId, lineIndex, texts) {
  const picked = texts.map((text, index) => pickable(text)
    && hashOf([trackId ?? "", lineIndex, index, text]) / 4294967296 < ACCENT_SHARE);
  // In a run of picked neighbours the 1st, 3rd, ... are boxed: never two in a row.
  let run = 0;
  return picked.map((is) => {
    run = is ? run + 1 : 0;
    return is && run % 2 === 1;
  });
}