# Tasks: perf-views-a and perf-views-b

Two tasks with the same instructions and different folders:
- `perf-views-a` owns `web/views/kinetic/`, `web/views/ribbon/`, `web/views/constellation/`. Ports: 8915 (mock and visual tests).
- `perf-views-b` owns `web/views/bubbles/`, `web/views/cascade/`, `web/views/neon/`. Ports: 8916.
Branch: the task name. Nothing else is owned: not web/shared/, not tests/visual/ baselines, not tests/perf/.

Read first: docs/agents/overnight-common.md, docs/agents/overnight-orchestrator.md section 1, docs/agents/views-common.md, docs/agents/motion-common.md, `web/shared/framecap.js` (read its header), tests/perf/README.md, tests/visual/README.md, then your views' code.

Goal: each view uses as little processor and graphics as it can **without looking any different**. The kinetic view may be touched for performance only: its design and motion must not change at all.

## Measured on this PC before the work (headed Chromium at 2560x1440, mock playing track 1; % of one core)
| view | main thread busy | script | layouts/s | style recalcs/s | renderer | GPU process | total | painted frames/s | rAF/s |
|---|---|---|---|---|---|---|---|---|---|
| kinetic | 4.5 | 0.9 | 4 | 159 | 10.7 | 24.6 | 35.8 | 71 | 181 |
| ribbon | 13.0 | 8.3 | 14 | 154 | 21.2 | 20.5 | 42.1 | 363 | 182 |
| constellation | 10.8 | 4.1 | 0 | 0 | 14.9 | 16.4 | 31.7 | 363 | 182 |
| bubbles | 7.3 | 1.4 | 2 | 249 | 13.4 | 17.4 | 31.3 | 84 | 182 |
| cascade | 9.2 | 1.4 | 6 | 184 | 18.5 | 22.9 | 41.9 | 335 | 182 |
| neon | 1.9 | 0.5 | 1 | 113 | 5.5 | 7.9 | 13.9 | 48 | 182 |
(The screen refresh seen by requestAnimationFrame is about 181 Hz here; the owner's monitors are 240 Hz.)

## What to do, per view, one commit per view
1. Adopt the shared 60 fps cap from `web/shared/framecap.js` in the view's requestAnimationFrame loop (two or three lines). `?fps=0` must still turn it off.
2. Then measure (`cd tests/perf; npm install; npm run views -- --views <view>`; the tool uses ports 8900/8902; if another task is running it at the same moment, wait and retry: never run two copies at once) and fix what matters, for example:
   - work done every frame that only changes on a word, line, track or resize change: layout reads (getBoundingClientRect, offsetWidth, getComputedStyle), style writes that set the same value again, DOM queries, string building; cache them and recompute only on change;
   - canvas views drawing more than they need (painted frames well above rAF suggest several canvases or layers re-rastered each frame; redraw only what changed, avoid clearing and redrawing a static background every frame, use an offscreen canvas for static layers);
   - large blurs or shadows repainted every frame (never animate blur radius; a static blurred layer should not be re-rastered each frame: `will-change` / its own layer where it helps);
   - anything that grows over time (DOM nodes not removed, listeners, cached canvases).
   Do not change timing logic: words must still appear at exactly the same moments (a lyric-delay test in tests/latency checks this; run `cd tests/latency; npm install; npm test -- --views <your views>` after your changes and report its numbers; it uses port 8901: if another task is running it, wait).
3. Prove nothing looks different: run the visual suite for your views only against the committed baselines: `cd tests/visual; npm install; $env:AFTERGLOW_MOCK_PORT="<your port>"; npx playwright test --grep "<view>"` (one view at a time is fine). It must pass without updating baselines. Also watch each view playing in a headed browser at 2560x1440 and 1080x1920 for a while: motion must look the same as before (smooth, no stutter from the cap).
4. Report a before/after table per view from tests/perf (same columns as above) and the latency numbers.

All suites that your change can affect pass (`node --test tests/test_*.mjs`). No console errors.

## perf-views-a only: constellation lyric delay (separate commit)
The new lyric-delay test (tests/latency) fails for constellation: the current word's bold label only reaches half opacity about 240 ms after the word starts (median 240, p95 245; bar: median within ±50 ms, p95 under 120), because the label fades in after the line-drawing animation (`labelT`). Make the current word's label readable promptly (fully or mostly visible within about 40-60 ms of the word's start, matching the other views' small visual lead), keeping the star and line animation as they are and keeping the motion rules (a pure function of lyric position). This is the one intended visible change in these tasks: constellation's motion-frame baselines (`tests/visual/baselines/constellation-*-motion-*.png`) may then differ; you may regenerate those constellation motion baselines only (and you own exactly those files for this), after looking at the old and new frames yourself, and say so in the report. `cd tests/latency; npm test -- --views constellation` must pass.
