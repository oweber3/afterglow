export function fitTextSize(preferredPx, viewportWidth, measuredWidth) {
  if (!(measuredWidth > 0)) return preferredPx;
  return preferredPx * Math.min(1, viewportWidth * 0.86 / measuredWidth);
}

export function nextLyric(lines, index) {
  for (let i = index + 1; i < lines.length; i++) {
    const text = lines[i].text?.trim();
    if (text) return text;
  }
  return "";
}

const NON_BLANK = /\S/;
export function hasText(line) {
  return NON_BLANK.test(line?.text || "");
}

// The pulse uses the song position, so the whole suite lights up together.
export function linePulse(line, positionMs) {
  const age = positionMs - line?.start_ms;
  if (!(age >= 0 && age < 800) || !hasText(line)) return 0;
  return (1 - age / 800) ** 3;
}
