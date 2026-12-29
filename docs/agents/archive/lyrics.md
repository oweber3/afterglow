# Task: lyrics

Branch: `lyrics` (if your worktree's branch has another name, rename it first: `git branch -m lyrics`).

Owns: afterglow/lyrics.py, tests/test_lyrics.py. Nothing else.

Build a standalone module. Do not wire it into the server or engine; that happens later.

- `async fetch_lyrics(title, artist, album, duration_ms)` returns status `synced|plain|instrumental|not_found`, lines `[{start_ms, end_ms, text}]`, and the plain text. Shape the result so it maps directly onto the `lyrics` message in README.md "Message format v1" (status, lines, plain).
- LRCLIB: GET https://lrclib.net/api/get (track_name, artist_name, album_name, duration in seconds). On 404, fall back to /api/search and pick the best match: synced first, duration within ±3 s, then title/artist similarity. Set a User-Agent of "Afterglow". Use httpx (already in requirements.txt).
- Retry with a cleaned title (strip "(feat. …)", "- Remastered", "[Explicit]" and similar).
- LRC parser: `[mm:ss.xx]` and `[mm:ss.xxx]`, several timestamps on one line, metadata tags, and empty lines kept as gaps (text ""). end_ms = the next line's start, or the duration for the last line.
- JSON cache in %LOCALAPPDATA%\Afterglow\cache\lyrics\, keyed by normalized artist+title. not_found is cached for 24 h only. The cache directory must be overridable so tests never write to the real one.
- Network errors and timeouts must not raise out of fetch_lyrics; return not_found (and do not cache that).
- Tests use fake HTTP responses (e.g. httpx.MockTransport) with made-up lyrics, never the live network. Do not add test dependencies: requirements-dev.txt is not yours, so drive async code with `asyncio.run` inside plain pytest tests.

Run: `.venv\Scripts\python -m pytest` (the whole suite must pass, including the existing tests/test_core.py).
