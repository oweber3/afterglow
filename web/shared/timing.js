// Current line / current word from a playback position. Pure functions, no DOM.
//
// Word timing: when a line carries real per-word timing from the server
// (`line.words`, word-synced lyrics), those exact times are used. Otherwise a
// line's time is split across its words, each weighted by (letters + 2), so
// short words like "a" still get a beat.
// Pass positions that already include lyrics_offset_ms (client.livePositionMs()).
//
//   currentLine(lines, posMs) -> { index, line, progress, gap }
//   currentWord(line, posMs)  -> { index, word, progress, words }

const LETTER = /[\p{L}\p{N}]/gu;

// The server's words for a line, or null when it has none usable (then the
// estimate is used). Needs texts and non-decreasing finite start times.
function realWords(line) {
  const ws = line && line.words;
  if (!Array.isArray(ws) || !ws.length) return null;
  let prev = -Infinity;
  for (const w of ws) {
    if (!w || typeof w.text !== "string" || !w.text.trim()) return null;
    if (!Number.isFinite(w.start_ms) || w.start_ms < prev) return null;
    prev = w.start_ms;
  }
  return ws;
}

// All look indexes (including the following line, gaps and karaoke) use the
// same display sequence. Keep the v1 source lines intact for other clients.
// Reuse the array between frames. A replacement lyrics message gets a new one.
const sequences = new WeakMap();
export function displayLines(lines) {
  if (!lines || lines.length < 2) return lines;
  if (sequences.has(lines)) return sequences.get(lines);
  let result = null;
  for (let i = 0; i < lines.length;) {
    const start = lines[i].start_ms;
    let j = i + 1;
    if (Number.isFinite(start)) while (j < lines.length && lines[j].start_ms === start) j++;
    if (j === i + 1) result?.push(lines[i]);
    else {
      result ??= lines.slice(0, i);
      result.push(joinVoices(lines.slice(i, j)));
    }
    i = j;
  }
  sequences.set(lines, result || lines);
  return result || lines;
}

function joinVoices(group) {
  const voices = group.filter(line => line.text?.trim());
  const start_ms = Math.min(...group.map(line => line.start_ms));
  const end_ms = Math.max(...group.map(line => line.end_ms));
  if (!voices.length) return { start_ms, end_ms, text: "" };
  if (voices.length === 1) return { ...voices[0], end_ms };
  const line = { start_ms, end_ms, text: voices.map(v => v.text.trim()).join(" "), simultaneous: true };
  if (voices.every(v => Number.isFinite(v.sung_end_ms))) {
    line.sung_end_ms = Math.max(...voices.map(v => v.sung_end_ms));
  }
  if (voices.some(v => v.singer != null)) {
    line.singer = voices.every(v => v.singer === voices[0].singer) ? voices[0].singer : 0;
  }
  // Keep real timings in reading order when possible. Interleaving two
  // overlapping singers by word would scramble their phrases. In that case
  // use the usual line-level timing estimate for the combined phrase.
  if (voices.every(realWords)) {
    const words = voices.flatMap(v => v.words);
    if (realWords({ words })) line.words = words;
  }
  const backing = voices.map(v => v.bg).filter(bg => bg?.text?.trim());
  if (backing.length === 1) line.bg = backing[0];
  if (backing.length > 1) {
    line.bg = joinVoices(backing);
    line.bg.words ??= wordTimings(line.bg, { leadMs: 0 });
  }
  return line;
}

// A line's words, in the order the views index them. Pass a line object to
// get the server's words when it has them (they may be tokenised differently
// from a space split, e.g. punctuation or hyphens); pass a string to split it
// on whitespace. Always agrees with wordTimings(line).map((w) => w.text).
export function splitWords(textOrLine) {
  if (textOrLine && typeof textOrLine === "object") {
    const ws = realWords(textOrLine);
    if (ws) return ws.map((w) => w.text.trim());
    textOrLine = textOrLine.text;
  }
  return String(textOrLine || "").split(/\s+/).filter(Boolean);
}

export function wordWeight(word) {
  return (word.match(LETTER) || []).length + 2;
}

// Background vocals and ad-libs: the words inside parentheses, e.g. the
// "(yeah, yeah)" at the end of a rap line, or a whole "(Ooh, ooh)" line. One
// flag per word of `words` (strings). Only a "(" starting a word and a ")"
// ending one count, so "girl(s)" is a main word. An opening "(" never closed
// in the line marks nothing, so a stray bracket can't swallow the rest of the line.
const OPENS = /^[^\p{L}\p{N}]*\(/u;
const CLOSES = /\)[^\p{L}\p{N}]*$/u;
export function adlibFlags(words) {
  const flags = [];
  let depth = 0;
  let openedAt = -1;
  words.forEach((w, i) => {
    const opens = OPENS.test(w) ? 1 : 0;
    const closes = CLOSES.test(w) ? 1 : 0;
    if (depth === 0 && opens > 0) openedAt = i;
    flags.push(depth > 0 || opens > 0);
    depth = Math.max(0, depth + opens - closes);
  });
  if (depth > 0) for (let i = openedAt; i < flags.length; i++) flags[i] = false;
  return flags;
}

// Estimated weight of a word for spreading a line's time: an ad-lib gets a
// short beat (often sung over the main line), any other word wordWeight().
function spreadWeight(word, adlib) {
  return adlib ? ADLIB_WEIGHT : wordWeight(word);
}
export const ADLIB_WEIGHT = 1;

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

// Lines without word timing (and without sung_end_ms) are rarely sung at
// speaking pace: a slow line would light up all its words in its first
// second, then sit. So the words are spread over at least SPREAD_FRACTION of
// the line's span, but never more than MAX_SPREAD_FACTOR times the estimate
// (a line with no gap line before a long instrumental would crawl).
export const SPREAD_FRACTION = 0.7;
export const MAX_SPREAD_FACTOR = 3;

// Visual lead: every word after the first starts this much earlier (at most
// 40% of the previous word's duration), since views animate a word in over
// 150-250 ms and an exactly-on-time start reads as late.
export const WORD_LEAD_MS = 70;

// The same visual lead for real (server) word times, which are exact, so a
// smaller lead is enough. Capped like WORD_LEAD_MS, so words never overlap.
export const REAL_WORD_LEAD_MS = 40;

function letterCount(word) {
  return (word.match(LETTER) || []).length;
}

// Server word times with the visual lead. Each word ends where the next one
// (shifted) starts, or at its own end_ms if that is earlier; the last word
// ends at its end_ms (the line's sung end), else sung_end_ms, else end_ms.
function realTimings(line, ws, opts) {
  const lead = opts && Number.isFinite(opts.leadMs) ? Math.max(0, opts.leadMs) : REAL_WORD_LEAD_MS;
  const lineEnd = Number.isFinite(line.sung_end_ms) ? line.sung_end_ms : line.end_ms;
  const adlib = adlibFlags(ws.map((w) => w.text));
  const out = ws.map((w, i) => {
    const next = i + 1 < ws.length ? ws[i + 1].start_ms : lineEnd;
    const end = Number.isFinite(w.end_ms) ? Math.min(w.end_ms, next) : next;
    return withAdlib({ text: w.text.trim(), start_ms: w.start_ms, end_ms: Math.max(w.start_ms, end) }, adlib[i]);
  });
  for (let i = 1; i < out.length; i++) {
    const shift = Math.min(lead, 0.4 * (ws[i].start_ms - ws[i - 1].start_ms));
    out[i].start_ms = ws[i].start_ms - shift;
    out[i - 1].end_ms = Math.min(out[i - 1].end_ms, out[i].start_ms);
  }
  return out;
}

// [{text, start_ms, end_ms, adlib?}] for one line. Empty for gap lines (text "").
// `adlib: true` marks a word inside parentheses (background vocal, see
// adlibFlags), so a view can show it smaller or dimmer; the key is absent otherwise.
// With server words (line.words): one entry per server word, at its exact
// time, every word after the first REAL_WORD_LEAD_MS earlier (at most 40% of
// the previous word's duration).
// Otherwise estimated (timings are floats): the words are spread over the
// sung duration: the estimate (msPerWord + msPerLetter * letters per word)
// stretched to SPREAD_FRACTION of the span, at most MAX_SPREAD_FACTOR times
// the estimate, and capped at the line's span; the last word may run to 1.5x
// its share, but the sung part ends by min(span, sung duration * 1.15). If the span is shorter
// than the estimate the words fill the whole span (the old behaviour). If the
// line has sung_end_ms (its real end, without word data) the words fill
// [start_ms, sung_end_ms] instead of guessing. WORD_LEAD_MS lead.
// After the sung part the last word's end_ms is the end of the words; the
// line itself still ends at line.end_ms.
export function wordTimings(line, opts) {
  if (!line) return [];
  const ws = realWords(line);
  if (ws) return realTimings(line, ws, opts);
  const words = splitWords(line.text);
  if (!words.length) return [];
  const msPerWord = opts && Number.isFinite(opts.msPerWord) ? opts.msPerWord : MS_PER_WORD;
  const msPerLetter = opts && Number.isFinite(opts.msPerLetter) ? opts.msPerLetter : MS_PER_LETTER;
  // A line that is all background vocal ("(Ooh, ooh)") has no main words to
  // make room for: its words keep their normal weight.
  const flagged = adlibFlags(words);
  const shortBeat = flagged.every(Boolean) ? flagged.map(() => false) : flagged;
  const weights = words.map((w, i) => spreadWeight(w, shortBeat[i]));
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, line.end_ms - line.start_ms);
  const estimate = words.reduce((a, w, i) => a + msPerWord + (shortBeat[i] ? 0 : msPerLetter * letterCount(w)), 0);
  const last = words.length - 1;
  let base = span;      // time the first n-1 words are spread over
  let sung = span;      // end of the last word
  if (Number.isFinite(line.sung_end_ms)) {
    base = sung = Math.min(span, Math.max(0, line.sung_end_ms - line.start_ms));
  } else if (span > estimate) {
    base = Math.max(estimate, Math.min(SPREAD_FRACTION * span, MAX_SPREAD_FACTOR * estimate));
    const lastShare = (base * weights[last]) / total;
    sung = Math.min(span, base + Math.min(0.5 * lastShare, 0.15 * base));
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
  return words.map((text, i) => withAdlib({ text, start_ms: shifted[i], end_ms: shifted[i + 1] }, flagged[i]));
}

function withAdlib(timing, adlib) {
  if (adlib) timing.adlib = true;
  return timing;
}

// A line with something sung in it: some letter or digit, and not only a
// bracketed stage direction such as "(Instrumental)", "[Chorus]" or
// "[Guitar solo]". Placeholder text ("♪", "...", a zero-width space pasted from
// a lyrics site) has none, so it is not lyrics either. A bracketed *sung*
// interjection ("(Oh!)", "(yeah!)") is. The same rule as afterglow/lyrics.py's
// _is_sung_text, so both ends agree on what "has lyrics" means.
const SUNG = /[\p{L}\p{N}]/u;
const BRACKET_TAG = /^\s*[([]([^)\]]*)[)\]]\s*$/;
const STAGE_WORDS = new Set([
  "intro", "outro", "chorus", "verse", "bridge", "hook", "refrain", "interlude",
  "instrumental", "solo", "riff", "fill", "breakdown", "sample", "skit", "spoken",
  "silence", "music", "noise",
]);

function hasSungText(text) {
  if (typeof text !== "string" || !SUNG.test(text)) return false;
  const tag = BRACKET_TAG.exec(text);
  if (!tag) return true;
  const words = tag[1].toLowerCase().match(/\p{L}+/gu) || [];
  return !words.some((word) => STAGE_WORDS.has(word));
}

// True when at least one line has words to show. "synced" lyrics whose lines
// are all blank (or no lines at all) have nothing to draw: views treat them
// like lyrics without timing and show the song's title instead of a blank screen.
export function hasLyricText(lines) {
  return Array.isArray(lines) && lines.some((l) => !!l && hasSungText(l.text));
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

// The shortest time one line of untimed (plain) lyrics is on screen when it still fits in the
// song. When a dense lyric cannot fit 2.5 s per line within `durationMs`, lines are spread evenly
// over the duration instead so later lines stay reachable and nothing is scheduled past track end.
export const MIN_PLAIN_LINE_MS = 2500;

// Plain (unsynced) lyrics: each line gets an even share of the song, at most `maxMs`, and at least
// MIN_PLAIN_LINE_MS only while `texts.length * MIN_PLAIN_LINE_MS <= durationMs`.
export function plainTimeline(texts, durationMs, maxMs = 6000) {
  const count = texts.length;
  if (!count) return { interval: maxMs, lines: [] };
  const hasDuration = Number(durationMs) > 0;
  const share = (hasDuration ? durationMs : Infinity) / count;
  const fitsMin = !hasDuration || count * MIN_PLAIN_LINE_MS <= durationMs;
  const interval = fitsMin
    ? Math.max(MIN_PLAIN_LINE_MS, Math.min(maxMs, share))
    : Math.min(maxMs, share);
  return {
    interval,
    lines: texts.map((text, index) => ({
      text,
      start_ms: hasDuration ? Math.min(index * interval, durationMs) : index * interval,
      end_ms: hasDuration ? Math.min((index + 1) * interval, durationMs) : (index + 1) * interval,
    })),
  };
}
