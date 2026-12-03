# Task: hover-controls

Branch: `feat/hover-controls` (already created for you in the folder `afterglow-hover-controls` next to the main checkout; work only there).

Owns: a new `web/shared/controlbar.js`, a new `tests/test_controlbar.mjs`, and a few added lines (an import and one call) in each of `web/views/kinetic/kinetic.js`, `web/views/bubbles/bubbles.js`, `web/views/constellation/constellation.js`, `web/views/ribbon/ribbon.js`, `web/views/neon/neon.js`, `web/views/cascade/cascade.js`. Nothing else. Do not touch the Album view (it already has its own controls) or anything outside these files.

Read first: CLAUDE.md, docs/agents/custom-common.md, docs/agents/views-common.md, README.md section "Client → server" (the `control` message) and the `playback` message (`playback.controls` says which buttons the player allows), web/shared/client.js, web/shared/cursor.js, web/shared/prefs.js, and how the Album view does its controls (web/views/album/album.js, search for "player controls" and "afterglow:idle"; its button icons are SVG symbols in web/views/album/index.html).

## What to build
Every lyric view gets a small player bar that appears when the mouse moves and fades away when it stops, like the mouse cursor already does.

1. `web/shared/controlbar.js` exports `mountControlBar(ag, options)` where `ag` is the view's `AfterglowClient`. It creates its own DOM and injects its own CSS (the way cursor.js injects a style tag), so a view only needs one line: `mountControlBar(ag);`. It returns an object with `addButton({ id, label, icon, onClick })` (an extra round button at the right end of the bar; a later task adds a settings gear this way) and `destroy()`.
2. The bar: a rounded, dark, slightly translucent pill centred near the bottom of the screen (about 4% of the screen height from the bottom), sized with vmin/clamp so it looks right at 2560x1440 and 1080x1920. Contents left to right: previous, play/pause (a little larger), next; under or beside them a thin progress bar with the elapsed and total time (m:ss). The progress fill uses the view's accent colour (`accentFor(ag.track, ag.settings).color` from prefs.js).
3. Buttons follow `ag.playback.controls`: a button whose flag is not `true` is hidden. With no `controls` object, or no track, the whole bar never shows. Play/pause shows the right icon and label ("Play" / "Pause", as `title` and `aria-label`). Clicking sends `ag.control("previous" | "play_pause" | "next")`.
4. Seeking: only when `controls.seek === true` and the track has `duration_ms`. Click or drag on the progress bar sends `ag.control("seek", ms)` once on release (not on every move), and the bar shows the dragged position while dragging.
5. Show and hide: listen for the `afterglow:idle` event that cursor.js fires on `window` (`e.detail.idle` true = hide, false = show). Fade in and out with opacity over about 200 ms. Stay visible while the mouse is over the bar or a drag is in progress. When hidden it must not catch clicks (`pointer-events: none`). Respect reduced motion (`ag.settings.reduced_motion` or the `prefers-reduced-motion` media query): no movement, only the fade.
6. Keyboard: Space toggles play/pause when allowed (prevent the page from scrolling). Keep the views' existing `[` and `]` keys working.
7. Performance: no work every frame while the bar is hidden. While it is visible, update the progress at most once per animation frame using `ag.livePositionMs()`; stop that loop when hidden. Do not use a big or animated blur (a small static `backdrop-filter: blur(12px)` is fine).
8. Keep the code that can be tested without a browser in pure exported functions (for example `formatTime(ms)`, `visibleButtons(controls, hasTrack)`, `seekMsFromFraction(fraction, durationMs)`) and test them in `tests/test_controlbar.mjs` (`node --test`). Look at tests/test_cursor.mjs for the style.

## Check it
- Python setup in your folder: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`.
- Start the mock feed on port 8921 (never 8765): `.venv\Scripts\python mock\feed.py --port 8921`, then open `http://127.0.0.1:8921/views/kinetic/` (and each other view) in a browser. Move the mouse: the bar appears; stop: it fades out after about 2 seconds. Try play/pause, next, previous and seeking (the mock reacts). See mock/README.md for driving the mock.
- Take screenshots at 2560x1440 and 1080x1920 of each view with the bar showing, look at them, and fix anything that overlaps lyrics badly or looks off. Do not commit screenshots.
- No errors in the browser console.
- Run `node --test tests/` style: `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest`. All must pass.
- Stop the mock when done (find its process by port: `netstat -ano | findstr :8921`, then stop that PID only).

## Finish
Commit only the files you own, by explicit path, on `feat/hover-controls`, message: `feat: a player bar appears on every lyric screen when you move the mouse`. Do not push. Do not commit this brief's changes or anything else. Final message: what you built, what you checked, test counts, anything you are unsure of.
