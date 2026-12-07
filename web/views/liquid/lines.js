// Liquid's lyric timeline: which line is on screen and when, for the two kinds of lyrics the feed
// sends. Pure, no DOM.
//
// Synced lines carry their own timing (shared/timing.js wordTimings), and liquid.js shows them word
// by word. Lyrics without timing are not the same thing: nothing is known about when each word is
// sung, so a plain line is shown whole, for an even share of the song, and never word by word (the
// same rule as the Glass view, whose plain lines have no words either).

import { lineIndexAt, plainTimeline } from "../../shared/timing.js";

// The longest one plain line is shown for: shared/timing.js plainTimeline's own cap, which the Lens
// view uses too (PLAIN_LINE_MS there).
export const PLAIN_LINE_MS = 6000;

// Plain lyrics as a timeline: an even share of the track per line, never longer than PLAIN_LINE_MS,
// and the last line held to the end of the track. A 3:30 song of short lines hits the cap (28 lines
// x 6 s = 168 s), so without the hold the screen would go blank a good while before the song ends;
// holding it is what Lens's END_HOLD_MS does for its last line, at a song's scale.
export function plainLines(texts, durationMs) {
  const { lines } = plainTimeline(texts, durationMs, PLAIN_LINE_MS);
  if (!lines.length) return lines;
  const last = lines[lines.length - 1];
  const trackEnd = Number(durationMs) > 0 ? durationMs : last.end_ms;
  return [...lines.slice(0, -1), { ...last, end_ms: Math.max(last.end_ms, trackEnd) }];
}

// The plain line to show at positionMs: the latest line to have started. A plain line ends exactly
// where the next one begins, and the last one is held to the end of the track, so there is no gap
// to hide in and no line ever goes blank early. null only before the first line.
export function plainLineAt(lines, positionMs) {
  if (!lines || !lines.length) return null;
  const index = lineIndexAt(lines, positionMs);
  return index < 0 ? null : { index, line: lines[index] };
}

// The words a plain line is laid out in: all of them timed to the line itself, so the whole line
// arrives at once and none of them flows in on its own.
export function plainLineWords(line) {
  const start = line.start_ms / 1000;
  const end = line.end_ms / 1000;
  return String(line.text || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((text) => ({ text, start, end }));
}
