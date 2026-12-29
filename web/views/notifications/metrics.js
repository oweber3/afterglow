// Text for the Notifications view: one font family (the app's system stack, as the source uses
// the system font) and a canvas measurement context, so the plan's wraps and the drawn words use
// exactly the same widths.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b; the full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.

const FALLBACK_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

// How many measured words are kept: a song is a few hundred, so this holds the last several songs
// and never grows with the session.
const WIDTHS_KEPT = 4096;

// The system font stack from the shared tokens (web/shared/tokens.css), read once: canvas fonts
// take a plain family list, not a CSS variable.
export function systemFamily(root = document.documentElement) {
  let family = "";
  try {
    family = getComputedStyle(root).getPropertyValue("--ag-font-system").trim();
  } catch { /* no computed style (tests) */ }
  return family || FALLBACK_FAMILY;
}

// measure(text, type) -> advance width in design units; fontFor(type) -> a canvas font string.
export function createTextMetrics({ root = document.documentElement, family = systemFamily(root) } = {}) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const widths = new Map();
  const font = (size, weight) => `${weight} ${size}px ${family}`;
  const fontFor = (type) => font(type.size, type.weight);
  const measure = (text, type) => {
    const key = type.key + "\u0000" + text;
    let width = widths.get(key);
    if (width === undefined) {
      context.font = fontFor(type);
      width = context.measureText(text).width;
      // Every word of every song measured once, and nothing ever asked for most of them again: the
      // map grew with the session. It keeps the words of the last song or two and measures the
      // rest again, which costs one measureText per word.
      if (widths.size >= WIDTHS_KEPT) widths.delete(widths.keys().next().value);
      widths.set(key, width);
    }
    return width;
  };
  return {
    family,
    font,
    fontFor,
    measure,
    clear: () => widths.clear(),
  };
}
