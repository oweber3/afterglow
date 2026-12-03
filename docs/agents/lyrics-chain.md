# Task: lyrics-chain

Branch: `lyrics-chain` (rename your worktree's branch if needed: `git branch -m lyrics-chain`).

Owns: afterglow/lyrics.py, afterglow/lyrics_amll.py (new, if you prefer a separate module), tests/test_lyrics.py, tests/test_lyrics_amll.py (new), tools/lyrics_coverage.py (new), tests/test_lyrics_coverage.py (new), requirements.txt (append only), README.md (lyrics notes only). Nothing else: not engine.py, clock.py, protocol.py or anything under web/ or electron/.

Read afterglow/lyrics.py first: it already has the provider chain (`LyricsProvider` protocol with `name` and `async fetch(query, client) -> LyricsResult | None`, `TrackQuery`, `LyricsResult`, `score_candidate`, `MATCH_THRESHOLD`, `DURATION_TOLERANCE_MS`, `result_rank`, `LookupFailed`, `DEFAULT_PROVIDERS = (LrclibProvider(),)`, `fetch_lyrics(..., providers=None)`), and README's `lyrics` message section (`source`, `word_synced`, per-line `words` and `sung_end_ms`).

## 1. AMLL TTML DB provider (source name "amll")
The AMLL TTML database is an open, community lyrics database of TTML files with per-word (and per-syllable) timing: https://github.com/Steve-xmh/amll-ttml-db . Research how it is organised before coding (repository layout, the index/metadata files, how tracks are keyed: platform ids such as NetEase, QQ, Spotify and Apple Music ids, plus title/artist metadata inside each TTML; raw file URLs and any mirror; licence; size of any index you would need to download). Windows only tells us title, artist, album and duration, not a platform id, so work out the cheapest reliable lookup: for example download and cache its metadata index once (refreshing at most weekly, stored under the Afterglow cache directory, never in the repo) and match by title/artist with `score_candidate`, then fetch only the chosen TTML. If the only practical route needs an Apple Music id, say so plainly and implement whatever open lookup is possible without private tokens; do not use any unofficial or token-based API of Apple, Musixmatch, NetEase, QQ or Spotify.
- Parse TTML to the common line/word shape: lines with start_ms, real end as `sung_end_ms`, words with start/end; syllables inside one word (no space between spans) are merged into a word with the first syllable's start and the last one's end; background/duet/translation/romanisation layers are ignored (main vocal text only); keep `end_ms` semantics as the chain expects (next line's start), and insert gap lines the same way the LRCLIB word path does (reuse its helper).
- Every candidate is scored with `score_candidate` (duration within ±2 s when known) before use. Network or parse trouble raises `LookupFailed` or returns None; never crashes the chain.
- Chain order: AMLL before LRCLIB (`DEFAULT_PROVIDERS = (AmllProvider(), LrclibProvider())`), with the existing rule that a word-synced result wins and the chain stops at the first word-synced one. Make each lookup time-bounded (a slow AMLL index download must not delay lyrics: on a cold cache, start the download in the background, skip AMLL for that song, use it from the next).
- A config-free on/off: `fetch_lyrics(..., providers=...)` already allows it; also honour an env var AFTERGLOW_LYRICS_SOURCES (comma list, e.g. "lrclib") for the coverage tool and debugging.
- Tests with fake HTTP and made-up TTML only.

## 2. Coverage tool: tools/lyrics_coverage.py
Purpose: measure how often the chain gives word-level timing on the owner's real listening, by genre, with rap as its own line.
- Track list sources, combinable: `--from-cache` reads every track the app has looked up so far from the lyrics cache directory (%LOCALAPPDATA%\Afterglow\cache\lyrics; about 28 entries exist from tonight); `--listen MINUTES` watches Windows media sessions (read only, via afterglow.smtc; never controls playback) and records each distinct track that plays for at least 20 s; `--tracks FILE` reads "artist - title" lines. Tracks are de-duplicated. The collected list is saved as JSON under the Afterglow cache directory (not the repo) so a run can be resumed and re-reported.
- For each track run the chain with each provider alone and with the full chain (bypassing the lyric cache for the measurement, but polite: at most 2 requests per second per host, User-Agent "Afterglow"), and record: status, word_synced, source, match score.
- Genre: look each track up once with the public iTunes Search API (https://itunes.apple.com/search, no key) and take primaryGenreName; map "Hip-Hop/Rap", "Rap", "Hip-Hop" to the Rap line; unknown stays "Unknown". This sends title and artist to Apple; say so in the tool's help text.
- Report (stdout and a markdown file under the cache directory): overall and per genre (Rap first), counts and percentages for word-synced, line-only, plain/instrumental, not found; which source supplied each track in the full chain; and how many tracks each provider alone could word-sync. List the not-found and line-only tracks at the end so gaps can be inspected. No lyric text anywhere in the output.
- Tests for the tallying/report logic with fake results.

## 3. Run it
After your tests pass, run `--from-cache` once and include that report in your final message (track titles are fine; no lyric text). The owner will later play a rap-heavy playlist for an hour: document the exact command for that (`--listen 60 --from-cache`) in README and your report.

Run `.venv\Scripts\python -m pytest`; everything must pass. Commit. Report: what you learned about AMLL's coverage and lookup limits, the chain behaviour, and the first coverage numbers.
