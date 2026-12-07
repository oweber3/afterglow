// The width cache Liquid measures words with, and its bound. Pure, no DOM.
//
// Stanza measures every word at 100 pt and scales the result to the size it needs; the measure is
// cached per font and per word because the layout asks for the same words on every frame. A view
// that stays open all day (a desktop lyric window does) meets every word of every song it plays, so
// the cache empties itself once it has grown past a few thousand words instead of growing without
// end. Emptied, it simply measures again: the widths are a pure function of the font and the text.

// Entries kept before the cache empties. Two thousand words is far more than one line or one song
// ever needs, so the clear is rare, and it costs a handful of measurements on the next frame.
export const WIDTH_CACHE_LIMIT = 2000;

// A Map of key -> width that empties once it passes `limit` entries.
export function createWidthCache(limit = WIDTH_CACHE_LIMIT) {
  const widths = new Map();
  return {
    get: (key) => widths.get(key),
    set(key, value) {
      if (widths.size >= limit) widths.clear();
      widths.set(key, value);
      return value;
    },
    clear: () => widths.clear(),
    get size() {
      return widths.size;
    },
  };
}
