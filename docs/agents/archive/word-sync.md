# Task: word-sync

Branch: `word-sync` (rename your worktree's branch if needed: `git branch -m word-sync`).

Owns: afterglow/lyrics.py, afterglow/protocol.py (the Lyrics/LyricLine types only), tests/test_lyrics.py, web/shared/timing.js, tests/test_timing.mjs, mock/feed.py (only to add word data to the mock tracks), mock/README.md, requirements.txt (append only), and README.md (the `lyrics` message section and the lyrics notes only). If afterglow/engine.py needs a change to pass the new data through, keep it to the lyrics path, do not touch the clock/playback code (another agent is reworking afterglow/clock.py), and describe the change in your report. Nothing else.

## What we found
LRCLIB results now carry real per-word timing for many songs. Each record from /api/get and /api/search has `hasWordSync` (bool) and `lyricsfile` (a YAML string). When hasWordSync is true the YAML looks like:
```
version: '1.0'
metadata: { title, artist, album, duration_ms, instrumental, language }
lines:
- text: Nobody pray for me
  start_ms: 1930
  end_ms: 2754
  words:
  - text: 'Nobody '
    start_ms: 1930
  - text: 'pray '
    start_ms: 2305
  ...
```
Word texts keep their trailing space; words have a start only (a word ends where the next starts; the last ends at the line's end_ms, which is when the line is actually finished being sung, not when the next line starts). In a sample of well-known songs, 9 to 16 of 20 search results had word sync. Look at a few live responses yourself before coding (User-Agent "Afterglow"), including a record without word sync, to see every shape `lyricsfile` takes; do not paste real lyrics into the repo, tests or your report.

Today the app only uses `syncedLyrics` (one timestamp per line) and estimates word times in web/shared/timing.js, which is why words drift against the singing.

## What to build
1. lyrics.py: prefer word-synced lyrics. Order of preference among candidates that match the track (same title/artist similarity rules and duration within ±3 s as today): word sync > line sync > plain. If /api/get returns a line-synced record, also look at /api/search for a matching word-synced one before settling. Parse `lyricsfile` safely (yaml.safe_load via PyYAML, added to requirements.txt; treat any parse problem or odd shape as "no word sync" and fall back to syncedLyrics; never raise). Validate: words ascending, inside the line, text joins to the line text; drop the word data for a line that fails rather than the whole song. The cache must not serve old line-only entries forever: version the cache entries and re-look-up entries written before this change once.
2. Message format (additive only): each entry in `lyrics.lines` may carry `"words": [{"text": "Nobody", "start_ms": 1930, "end_ms": 2305}, ...]` (text trimmed, end_ms filled in) and `"sung_end_ms"` (the line's real end from the file). `end_ms` keeps its current meaning (the next line's start) because views rely on it. Add `"word_sync": true|false` at the top of the `lyrics` message. Lines without word data simply have no `words` key. Gap lines unchanged. Document it in README.
3. timing.js: when a line has `words`, `wordTimings`, `currentWord` and `timingAt` use those exact times (no estimate, no lead shift except a small constant visual lead, export `REAL_WORD_LEAD_MS = 40`, applied to every word after the first, capped so words never overlap); after the last word's end the line holds on its last word at progress 1 until end_ms, as now. When a line has no `words`, keep today's estimate exactly, except that if `sung_end_ms` is present the estimate spreads the words over [start_ms, sung_end_ms] instead of guessing the sung duration. Return shapes unchanged. The words array from the server may tokenise differently from splitting the text on spaces (punctuation, hyphens): the views index words by position, so `wordTimings` must return one entry per server word when words are present, and `splitWords`/the `words` list returned alongside must agree with it.
4. Mock: give two of the three mock tracks word data (made-up lyrics as now; hand-written plausible word times, with the sung part ending well before the next line on slow lines) and leave one track line-only, so both paths are exercised; `/mock/state` or the docs should say which is which.
5. Tests: lyrics parsing from fake YAML (good, missing words, bad YAML, words out of order, tokens that differ from a space split), preference order with fake HTTP responses, cache versioning; timing.js with and without words; no network in tests; made-up lyrics only.

Run `.venv\Scripts\python -m pytest` and `node --test tests/test_*.mjs`; all must pass. Then a short live check: start the backend on port 8769 (`.venv\Scripts\python -m afterglow --port 8769`) while something plays in Apple Music (read only: do not control playback), connect a WebSocket, and report whether the current song came back with word_sync true and how many of its lines carry words (counts only, no lyric text). Stop the backend by its port.
