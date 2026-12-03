// Current line / current word from a playback position. Pure functions, no DOM.
//
// Word timing: a line's [start_ms, end_ms) is split across its words, each
// weighted by (letters + 2), so short words like "a" still get a beat.
// Pass positions that already include lyrics_offset_ms (client.livePositionMs()).
//
//   currentLine(lines, posMs) -> { index, line, progress, gap }
//   currentWord(line, posMs)  -> { index, word, progress, words }

const LETTER = /[\p{L}\p{N}]/gu;

export function splitWords(text) {
  return String(text || "").split(/\s+/).filter(Boolean);
}

export function wordWeight(word) {
  return (word.match(LETTER) || []).length + 2;
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function progressOf(start, end, pos) {
  const span = end - start;
  if (!(span > 0)) return pos >= end ? 1 : 0;
  return clamp01((pos - start) / span);
}

// [{text, start_ms, end_ms}] for one line. Empty for gap lines (text "").
// Timings are floats; the last word ends exactly at line.end_ms.
export function wordTimings(line) {
  if (!line) return [];
  const words = splitWords(line.text);
  if (!words.length) return [];
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, line.end_ms - line.start_ms);
  let acc = 0;
  return words.map((text, i) => {
    const start = line.start_ms + (span * acc) / total;
    acc += weights[i];
    const end = i === words.length - 1 ? line.start_ms + span : line.start_ms + (span * acc) / total;
    return { text, start_ms: start, end_ms: end };
  });
}

// Index of the latest line with start_ms <= posMs, or -1 before the first
// line (or for an empty/missing array). Lines must be sorted by start_ms.
export function lineIndexAt(lines, posMs) {
  if (!lines || !lines.length) return -1;
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms <= posMs) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

// The line active at posMs.
//   index     latest started line; -1 before the first line or when there are
//             no lines. After the last line ends it stays on the last line
//             (progress 1), so a view can decide to fade it.
//   line      that line object or null
//   progress  0..1 through the line (1 once it has ended; 0 when index is -1)
//   gap       true when the line is an instrumental gap (text "")
export function currentLine(lines, posMs) {
  const index = lineIndexAt(lines, posMs);
  if (index < 0) return { index: -1, line: null, progress: 0, gap: false };
  const line = lines[index];
  return {
    index,
    line,
    progress: progressOf(line.start_ms, line.end_ms, posMs),
    gap: splitWords(line.text).length === 0,
  };
}

// The word active at posMs within one line.
//   index     -1 before the line starts, for gap lines and for a null line;
//             after the line ends it stays on the last word (progress 1)
//   word      {text, start_ms, end_ms} or null
//   progress  0..1 through the word
//   words     all word timings for the line
export function currentWord(line, posMs) {
  const words = wordTimings(line);
  if (!words.length || posMs < line.start_ms) {
    return { index: -1, word: null, progress: 0, words };
  }
  let index = words.findIndex((w) => posMs < w.end_ms);
  if (index < 0) index = words.length - 1;
  const word = words[index];
  return { index, word, progress: progressOf(word.start_ms, word.end_ms, posMs), words };
}

// Convenience: both at once.
export function timingAt(lines, posMs) {
  const l = currentLine(lines, posMs);
  const w = currentWord(l.line, posMs);
  return {
    lineIndex: l.index,
    line: l.line,
    gap: l.gap,
    lineProgress: l.progress,
    inLine: !!l.line && posMs < l.line.end_ms,
    words: w.words,
    wordIndex: w.index,
    word: w.word,
    wordProgress: w.progress,
  };
}
