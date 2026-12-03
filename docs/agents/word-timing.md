# Task: word-timing

Branch: `word-timing` (rename your worktree's branch if needed: `git branch -m word-timing`).

Owns: web/shared/timing.js and tests/test_timing.mjs. Nothing else.

Problem reported on real songs: the words feel delayed against the singing. Lyrics come from LRCLIB with one timestamp per line; a line's end_ms is simply the next line's start. timing.js spreads a line's words across that whole span, weighted by word length. But a singer usually finishes the words well before the next line starts (breaths, held notes, instrumental fills), so stretching the words over the full span makes every word after the first progressively late, most of all on short lines followed by a long wait.

Fix: estimate how long the words are actually sung for, and spread the words over that instead.
- Sung duration estimate for a line = clamp(sum over words of (per-word base + per-letter time), minimum, the line's full span). Start from about 140 ms per word + 55 ms per letter (letters and digits only), and never more than the full span. If the full span is shorter than the estimate (fast sections), use the full span exactly as today, so fast lines are unchanged.
- Leave a little room for a held last word: the last word may run up to about 1.5x its share, but the line's sung part still ends by min(span, estimate * 1.15).
- After the sung part ends, the line stays on its last word with progress 1 until end_ms (currentWord already does this after a line ends; keep `currentLine` semantics and end_ms untouched: views rely on them for line changes and gaps).
- `wordTimings(line)` must return the new start/end per word (the visual tests and views use it), words still tile the sung part exactly, first word still starts at line.start_ms.
- Export the two constants so they can be tuned, and an optional second argument `wordTimings(line, { msPerWord, msPerLetter })`. Keep every existing export and return shape.
- Tests: a 4-word line with an 8 s span finishes its words in about 1.5-2 s, not 8 s; a fast line (span shorter than the estimate) is byte-for-byte the old behaviour; last word stays at progress 1 until end_ms; gap lines and before-first-line unchanged; monotonic: later words never start earlier than before... i.e. every word's start is <= its old start.

Run `node --test tests/test_*.mjs` (all must pass; if a mock/visual test elsewhere depends on old timings, list it under "Requested changes" rather than editing it). Then check by eye against the mock on port 8851 in the kinetic view (http://127.0.0.1:8851/views/kinetic/): on a slow line the words should now finish early and hold, not crawl. Stop the mock by its port only.
