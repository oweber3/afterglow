# Requirements for every view

Each view is a folder web/views/<name>/ with an index.html (plus its own JS/CSS in that folder). No build step, no npm dependencies: plain ES modules.

- Import the shared modules by relative path: ../../shared/client.js (WebSocket client, livePositionMs, setOffset, events) and ../../shared/timing.js (currentLine, currentWord). Read both files before you start. Do not edit them.
- Must look right at 2560x1440 landscape AND 1080x1920 portrait: size to fit the viewport (vmin/vw/vh/clamp), no fixed pixel sizes.
- 60 fps. Animate only transform and opacity where possible. Drive timing from requestAnimationFrame + livePositionMs(), never from setInterval.
- `[` and `]` call setOffset(current ∓/± 50 ms).
- Handle every lyrics status (loading, synced, plain, instrumental, not_found), track = null (nothing playing), and a track change mid-line.
- Develop against the mock: `python mock/feed.py` (see mock/README.md). No console errors.
- Tests: a tests/ file is not required for a view; instead, before committing, run the view against the mock in a real browser (Playwright via `npx playwright` in a temp directory outside the repo is fine) at 2560x1440 and 1080x1920, look at the screenshots yourself, and fix what's wrong. Do not commit screenshots.
- Never use real song lyrics, Apple logos or trademarks.
