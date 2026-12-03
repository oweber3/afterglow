# Task: frame-cap

Branch: `frame-cap`. Owns: `web/shared/framecap.js` (new) and `tests/test_framecap.mjs` (new). Nothing else (views adopt it in later tasks).

Read first: docs/agents/overnight-common.md, docs/agents/views-common.md, docs/agents/motion-common.md, the frame loops in web/views/*/ (search for `requestAnimationFrame`), and electron/overlay/renderer/overlay.mjs (the overlay already caps itself at 60; look at how).

The owner's monitors run at 240 Hz and every view's animation loop runs once per screen refresh: four times the work they need. Build one small shared helper that every view will use to render at most 60 times a second while staying smooth.

## Requirements
- Frame skipping by timestamp inside the requestAnimationFrame loop. No timers (no setTimeout/setInterval).
- Easy to drop into the existing loops, which look like `function frame() { requestAnimationFrame(frame); ...work... }`. For example `const gate = frameGate(); function frame(now) { requestAnimationFrame(frame); if (!gate(now)) return; ...work... }`, or a `startLoop(fn)` wrapper; choose what keeps each view's change to two or three lines, and document it at the top of the file.
- Smooth pacing: at 240 Hz render exactly every 4th refresh (even spacing, no 3-5-4 jitter); at 120 and 180 Hz every 2nd and 3rd; at 144 and 165 Hz as even as possible with the long-run average at or just under 60 and never above 60; at 60 Hz and below, every frame (a 60 Hz display with ±1-2 ms timestamp jitter, and headless Chromium's timer-driven 60 fps, must never drop to 30). Do not drift: keep the schedule on a fixed grid (advance the target by the interval) rather than "now + interval", and resynchronise after a long gap (page hidden, breakpoint, a slow frame) without a burst of catch-up frames.
- URL override for testing: `?fps=N` sets the cap (for example `?fps=30`, `?fps=120`), `?fps=0` or `?fps=max` turns the cap off. Default 60. Read once at load. Invalid values fall back to 60.
- Expose the effective cap (e.g. `frameCap()`), so tests and the measuring tools can read it.
- Pure logic separated from `requestAnimationFrame` and `location` so it can be tested in Node with fake timestamps.

## Tests (tests/test_framecap.mjs, node --test)
Simulated timestamp sequences: 240, 165, 144, 120, 60 Hz; 60 Hz with jitter; a 2 s gap; a single 100 ms slow frame; the URL override parsing (valid, 0, max, garbage). Assert rendered counts per second, maximum and minimum spacing between rendered frames, and no catch-up bursts.

## Checks
Write a tiny throwaway page (outside the repo) that uses the helper with a spinning square and run it HEADED on this PC: report measured rendered fps with the default and with `?fps=0` (should be about 60 and about 240). `node --test tests/test_*.mjs` passes. No port needed beyond a static file server on 8904 if you use one.
