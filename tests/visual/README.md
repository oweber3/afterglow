# Visual tests

Playwright screenshots of every view in `web/views/*/` (discovered automatically; a view folder without `index.html` is skipped), against baselines in `baselines/` (mock data only).

Setup once: `py -3.12 -m venv .venv`, `.venv\Scripts\python -m pip install -r requirements-dev.txt` (repo root), then in `tests/visual`: `npm install` and `npm run setup` (downloads Chromium).

| Command (in tests/visual) | Does |
|---|---|
| `npm test` | everything: screenshots, status checks, reconnect, console errors, frame rate |
| `npm run fps` | only the frame-rate check |
| `npm run update` | **regenerate all baselines** (then review `git status`, commit) |

The test starts its own mock on port 8806 (`AFTERGLOW_MOCK_PORT` to change; `AFTERGLOW_PYTHON` for another interpreter). Never uses 8765.

## What is checked
- Each view at 2560x1440 and 1080x1920, mock paused (`playing:false`) at fixed positions: instrumental intro, mid-line, gap, place line (Lisbon), track change (shown on track 0, switched to track 1 while open), lyrics status loading / plain / instrumental / not_found, nothing playing.
- Motion frames (`motion-word-60`, `motion-word-150`, `motion-line-80`): paused 60 and 150 ms after the start of word 3 of line 2, and 80 ms after that line's start. Timings are computed with `web/shared/timing.js` `wordTimings` from the mock's `lyrics` message, so they follow the lyrics automatically. Pages load with `?still=1` (idle effects frozen).
- Every test fails on console errors or uncaught page errors (refused connections are tolerated only in the reconnect test) and on `undefined`/`NaN`/`null`/`[object` in visible text.
- Reconnect: the mock is killed and restarted while a view is open; the page must open a new socket and receive messages.
- Frame rate: 10 s of requestAnimationFrame at 2560x1440 with the mock playing in the lyric section; fails if avg < 55 fps or > 1% of frames > 33 ms. Prints both per view.

## Tolerance
Animation is disabled in screenshots and `?still=1` removes wall-clock effects. Remaining noise (blur, glow) is covered by `threshold 0.2` per pixel and `maxDiffPixelRatio 0.015` (playwright.config.mjs).

## Frame-rate caveat
Chromium is launched with `--headless=new --enable-gpu-rasterization --ignore-gpu-blocklist`. Headless rAF may be driven by a software timer rather than a real display vsync, so numbers reflect this machine's CPU/GPU work, not a monitor's refresh; treat a pass as "no stalls", not as proof of 60 Hz on the real desk.
