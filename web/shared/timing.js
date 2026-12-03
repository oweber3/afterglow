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

// Tunable estimate of how long a word is actually sung.
export const MS_PER_WORD = 105;
export const MS_PER_LETTER = 42;

// Visual lead: every word after the first starts this much earlier (at most
// 40% of the previous word's duration), since views animate a word in over
// 150-250 ms and an exactly-on-time start reads as late.
export const WORD_LEAD_MS = 70;

function letterCount(word) {
  return (word.match(LETTER) || []).length;
}

// [{text, start_ms, end_ms}] for one line. Empty for gap lines (text "").
// Timings are floats. The words are spread over the estimated sung duration
// (msPerWord + msPerLetter * letters per word), capped at the line's span; the
// last word may run to 1.5x its share, but the sung part ends by
// min(span, estimate * 1.15). If the span is shorter than the estimate the
// words fill the whole span (the old behaviour). After the sung part the
// last word's end_ms is the end of the words; the line itself still ends at
// line.end_ms.
export function wordTimings(line, opts) {
  if (!line) return [];
  const words = splitWords(line.text);
  if (!words.length) return [];
  const msPerWord = opts && Number.isFinite(opts.msPerWord) ? opts.msPerWord : MS_PER_WORD;
  const msPerLetter = opts && Number.isFinite(opts.msPerLetter) ? opts.msPerLetter : MS_PER_LETTER;
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, line.end_ms - line.start_ms);
  const estimate = words.reduce((a, w) => a + msPerWord + msPerLetter * letterCount(w), 0);
  const last = words.length - 1;
  let base = span;      // time the first n-1 words are spread over
  let sung = span;      // end of the last word
  if (span > estimate) {
    base = estimate;
    const lastShare = (estimate * weights[last]) / total;
    sung = Math.min(span, estimate + Math.min(0.5 * lastShare, 0.15 * estimate));
  }
  const lead = opts && Number.isFinite(opts.leadMs) ? Math.max(0, opts.leadMs) : WORD_LEAD_MS;
  // bounds[i] = unshifted start of word i; bounds[n] = end of the last word.
  const bounds = [];
  let acc = 0;
  for (let i = 0; i <= last; i++) {
    bounds.push(line.start_ms + (base * acc) / total);
    acc += weights[i];
  }
  bounds.push(line.start_ms + sung);
  const shifted = bounds.slice();
  for (let i = 1; i <= last; i++) {
    shifted[i] = bounds[i] - Math.min(lead, 0.4 * (bounds[i] - bounds[i - 1]));
  }
  return words.map((text, i) => ({ text, start_ms: shifted[i], end_ms: shifted[i + 1] }));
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
