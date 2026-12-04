// Keep the same word treatment on repeat, seek, and resize.
export function wordStyle(text, lineIndex, wordIndex) {
  let hash = (2166136261 ^ lineIndex) >>> 0;
  for (const character of `${text} ${wordIndex}`) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16777619) >>> 0;
  }

  return { size: 0.95 + 0.07 * (hash % 4) };
}

function contrastOnBlack(hex) {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red, green, blue] = channels;
  return 1 + 20 * (0.2126 * red + 0.7152 * green + 0.0722 * blue);
}

export function highlightColor(accent, palette) {
  const colors = [accent, ...(Array.isArray(palette) ? palette : [])]
    .filter((value) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value));
  const themeColor = colors.find((value) => contrastOnBlack(value) >= 4.5);
  return themeColor ?? (colors.length ? `color-mix(in srgb, ${colors[0]} 50%, white)` : "#fff");
}
