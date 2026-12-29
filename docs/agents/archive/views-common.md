# Requirements for every view

Each view is a folder web/views/<name>/ with an index.html (plus its own JS/CSS in that folder). No build step, no npm dependencies: plain ES modules.

- Import the shared modules by relative path: ../../shared/client.js (`new AfterglowClient()`: state `track`, `playback`, `lyrics`, `settings`, `syncedLines`; events `onTrack`/`onLyrics`/`onPlayback`/`onSettings`/`onAudio` or `on(event, fn)`; `livePositionMs()` already includes the lyrics offset; `setOffset(ms)`; `lyricsOffsetMs`) and ../../shared/timing.js (`currentLine`, `currentWord`, `timingAt`). Read both files before you start. Do not edit them. Do NOT use web/shared/afterglow-client.js (an older client that will be deleted).
- If you use ../../shared/places.js (`await ready` before `findPlace`) or ../../shared/icons.js (`await loadIconData()` before `iconFor`; it returns a path relative to web/shared/), read those files too. They are merged; no stub needed.
- Views are served over HTTP by both the real backend and the mock, at http://127.0.0.1:<port>/views/<name>/. The client picks the WebSocket address from the page's host, so no configuration is needed. The page must also work when the feed is down at load (it reconnects).
- Several agents work at the same time and the real backend may be using port 8765, so start the mock on the port named in your task: `.venv\Scripts\python mock\feed.py --port <port>`. Drive it with `POST /mock/control` (track, position_ms, playing, lyrics_status; see mock/README.md) to reach each state. Stop your mock when you finish.
- Must look right at 2560x1440 landscape AND 1080x1920 portrait: size to fit the viewport (vmin/vw/vh/clamp), no fixed pixel sizes.
- 60 fps. Animate only transform and opacity where possible. Drive timing from requestAnimationFrame + livePositionMs(), never from setInterval.
- `[` and `]` call setOffset(current ∓/± 50 ms).
- Handle every lyrics status (loading, synced, plain, instrumental, not_found), track = null (nothing playing), and a track change mid-line.
- Develop against the mock: `python mock/feed.py` (see mock/README.md). No console errors.
- Tests: a tests/ file is not required for a view; instead, before committing, run the view against the mock in a real browser (Playwright via `npx playwright` in a temp directory outside the repo is fine) at 2560x1440 and 1080x1920, look at the screenshots yourself, and fix what's wrong. Do not commit screenshots.
- Never use real song lyrics, Apple logos or trademarks.
