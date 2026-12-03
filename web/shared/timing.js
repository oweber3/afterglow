// Current line / current word from a playback position.
// Word timing: a line's [start_ms, end_ms) is split across its words,
// weighted by word length (characters).

export function splitWords(text) {
  return text.split(/\s+/).filter(Boolean);
}

// [{text, start_ms, end_ms}, ...] for one line.
export function wordTimings(line) {
  const words = splitWords(line.text);
  const total = words.reduce((n, w) => n + w.length, 0);
  const span = Math.max(0, line.end_ms - line.start_ms);
  let acc = 0;
  return words.map((text) => {
    const start = line.start_ms + (span * acc) / total;
    acc += text.length;
    const end = line.start_ms + (span * acc) / total;
    return { text, start_ms: start, end_ms: end };
  });
}

// Index of the latest line that has started at posMs, or -1 before the first.
export function lineIndexAt(lines, posMs) {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms <= posMs) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

// Full timing snapshot.
//   lineIndex    latest started line (-1 before the first); stays on the last
//                started line after it ends, so a view can choose to fade it
//   inLine       true while posMs is inside that line's [start, end)
//   lineProgress 0..1 through the line (1 once ended)
//   words        [{text, start_ms, end_ms}] of that line
//   wordIndex    current word, -1 when not inside a line
//   wordProgress 0..1 through the current word
export function timingAt(lines, posMs) {
  const lineIndex = lineIndexAt(lines || [], posMs);
  if (lineIndex < 0) {
    return { lineIndex: -1, line: null, inLine: false, lineProgress: 0, words: [], wordIndex: -1, word: null, wordProgress: 0 };
  }
  const line = lines[lineIndex];
  const span = line.end_ms - line.start_ms;
  const inLine = posMs < line.end_ms;
  const lineProgress = span > 0 ? Math.min(1, Math.max(0, (posMs - line.start_ms) / span)) : 1;
  const words = wordTimings(line);
  let wordIndex = -1, wordProgress = 0;
  if (inLine && words.length) {
    wordIndex = words.findIndex((w) => posMs < w.end_ms);
    if (wordIndex < 0) wordIndex = words.length - 1;
    const w = words[wordIndex];
    const ws = w.end_ms - w.start_ms;
    wordProgress = ws > 0 ? Math.min(1, Math.max(0, (posMs - w.start_ms) / ws)) : 1;
  }
  return { lineIndex, line, inLine, lineProgress, words, wordIndex, word: words[wordIndex] || null, wordProgress };
}
