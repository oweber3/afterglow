# Task: album-motion

Branch: `album-motion`. Owns: `web/views/album/` (all files) and `tests/test_album_motion.mjs` (plus a new `tests/test_album_expand.mjs` if you want one). Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/views-common.md, docs/agents/motion-common.md, docs/agents/album-fullscreen.md and docs/agents/album-player.md (what the expanded cover does today), web/shared/framecap.js, then all of web/views/album/.

Two parts, committed separately.

## Part 1: performance (no visible change)
- Adopt the shared 60 fps cap: `web/shared/framecap.js` (read its header). The view's single requestAnimationFrame loop renders at most 60 times a second; `?fps=0` turns the cap off.
- Then look for, measure and fix where it matters: work done every frame that only changes when the track, line or state changes (layout reads such as getBoundingClientRect, style writes that do not change, DOM queries); large blurs (never animate blur radius; a big static blur is fine if it is not repainted every frame); anything that grows over time (listeners, DOM nodes, object URLs, video elements). The orchestrator's measurements for this view: headed Chromium at 2560x1440, collapsed cover, mock playing: main thread 4.9% busy, script 0.5%, 1 layout/s, 179 style recalcs/s, renderer 7.8%, GPU process 11.2%, total 19.4% of one core, 180 painted frames/s at 181 rAF/s (it repaints every frame even though little moves); in the desktop app 219 painted frames/s.
- Measure before and after with `tests/perf` (`npm run views -- --views album`; see tests/perf/README.md; the mock it starts uses its own port, run it while nothing else of yours is running) and put both tables in your report.
- Nothing may look different: compare screenshots before and after (collapsed and expanded, both screen sizes).

## Part 2: clean open and close of the expanded cover
The owner: "clicking the album cover and exiting it is kind of messy, so that can be cleaned up." Make expanding and collapsing the cover one clean, continuous motion:
- The cover grows from exactly where it sits to its expanded place (Fit or Fill, whichever is chosen) and goes back along the same path. The backdrop, title, controls and any motion video fade in step with it. No jump, flash, double image (two covers visible at once at different places), or layout shift at either end.
- Interrupting it midway (click or Esc while it is moving) reverses smoothly from where it is, without a jump.
- Esc and click behave the same. The motion video must not pop: it fades in only once it can play and the cover has landed (as today), and on close it fades out together with the cover shrinking.
- Keep everything else from album-fullscreen and album-player working (Fit/Fill switch and F key, hover controls, progress bar and seek, video pause with the song and when hidden, `?still=1`, reduced motion = short fades only, track change while expanded).
- Leave `Escape` handling as a single function (`setExpanded(false)` or equivalent) that reports whether it collapsed something, and keep the existing `keydown` listener structure, so a later task can make "Esc on a lyric window exits full screen" coexist with "Esc first collapses the expanded cover".
- If the timeline of the animation is a pure function (progress → rects, opacities), put it in a small module and test it in tests/test_album_expand.mjs (start and end rects match exactly; reversal from any point is continuous).

## Checks
Mock on port 8909 (`.venv\Scripts\python mock\feed.py --port 8909`, and again with `--motion` for the test video). HEADED Chromium at exactly 2560x1440 and at 1080x1920. Capture paused-frame screenshots through the open and the close (for example every 50 ms, by slowing the animation with a test-only URL parameter such as `?slowmo=10` if you add one, or by sampling with requestAnimationFrame timestamps), with a still cover and with the test video, in Fill and in Fit; also an interruption midway. Look at every frame in order and confirm: no jump, flash, double image or layout shift. Measure fps headed during the open/close. No console errors. `node --test tests/test_*.mjs` passes. Put the folder of the frame screenshots (temp folder outside the repo) in your report.

## Also (from the launch task, now merged)
The desktop app now treats Esc on a lyric window as "exit full screen" unless the page handled it: electron/viewpreload.js checks whether the album's expanded overlay is open (`aria-hidden="false"`) or whether the page called `preventDefault()`. Make the album's Esc branch robust on its own: when Esc collapses the expanded cover, call `e.preventDefault()` (for example `else if (e.key === "Escape") { if (<expanded or expanding>) e.preventDefault(); setExpanded(false); }`), and keep the `aria-hidden` marker accurate through the whole open/close animation (it must read "false" from the moment opening starts until closing has finished, so a second Esc during the close animation reverses rather than exits, or exits only after the cover is collapsed: choose and document).
