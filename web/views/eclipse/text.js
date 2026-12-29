export function fitTextSize(preferredPx, viewportWidth, measuredWidth) {
  if (!(measuredWidth > 0)) return preferredPx;
  return preferredPx * Math.min(1, viewportWidth * 0.86 / measuredWidth);
}

// The smallest type a lyric line is set in: a share of the viewport's height (the lines scale with
// it), kept between the app's two ends so a tiny window stays legible and a huge one does not set
// a long line in giant type. Past it a long line wraps onto more rows instead of shrinking further:
// fitting one row alone takes a four-hundred-letter line down to a few pixels.
export const LYRIC_MIN = Object.freeze({ ofHeight: 0.032, smallest: 16, largest: 40 });
export const LYRIC_LINE_HEIGHT = 1.15;   // the view's line-height (eclipse.css)

export function minLyricSize(viewportHeight) {
  return Math.min(LYRIC_MIN.largest, Math.max(LYRIC_MIN.smallest, viewportHeight * LYRIC_MIN.ofHeight));
}

// The line's type size: `fitTextSize` for a line that fits one row, but never under the readable
// minimum. A line still too wide at the minimum keeps that size and wraps.
export function fitLyric(preferredPx, viewportWidth, viewportHeight, measuredWidth) {
  const minimum = Math.min(preferredPx, minLyricSize(viewportHeight));
  return Math.max(minimum, fitTextSize(preferredPx, viewportWidth, measuredWidth));
}

// How far below the current line the next one sits, in px, from the rows each of them wrapped into:
// both blocks are centred on their own line, so the next one steps down by half of both blocks. A
// one-row pair lands within 3% of the 1.12 em pitch the view has always used; every row a long line
// adds pushes the next line clear of it.
export function lyricPitch(size, rows, nextSize, nextRows = 1) {
  const block = (count, px) => Math.max(1, count) * px * LYRIC_LINE_HEIGHT;
  return (block(rows, size) + block(nextRows, nextSize)) / 2 + size * 0.3;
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
