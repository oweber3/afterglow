# Task: album-pan

Branch: `feat/album-pan`. Port 8928.

Owns: web/views/album/expand.js, web/views/album/album.js and album.css (only the expanded-cover code), and a new tests/test_album_pan.mjs (or additions to tests/test_album_expand.mjs). Nothing else. Another task (view-backgrounds) is changing the Album view's normal, collapsed background at the same time: stay out of that code so the merge is easy.

Read first: CLAUDE.md, docs/agents/custom-common.md, docs/agents/overnight-common.md, docs/agents/album-fullscreen.md and docs/agents/album-motion.md (how the expanded cover, Fill/Fit and the open/close animation work), then web/views/album/.

## What to build (owner: "when you press it to make it big but then press the full screen button, you can pull it around with your mouse and place it wherever you want")
1. In the expanded cover's Fill mode (the artwork covers the whole screen and is cropped), drag with the mouse to move which part of the artwork is shown. The image follows the pointer 1:1 and cannot be dragged past its edges (no black gaps); on release it stays there. Works for still covers and motion artwork video alike.
2. A drag is not a click: clicking still collapses the cover, but a press that moved more than a few pixels does not. The cursor shows a grab/grabbing hand over the artwork in Fill mode.
3. Double-click resets to the default crop (with a short smooth move).
4. The chosen position is remembered per album and per screen (localStorage, the same way the Fill/Fit choice is kept), so the album comes back framed the same way. Keep the store small (the most recent 200 albums).
5. Fit mode, the collapsed view and the open/close animation are unchanged; switching Fill/Fit and opening/closing keep the chosen crop (the cover must animate into the chosen crop, no jump at the end). Reduced motion: no smooth moves, just place it.
6. Keep the crop math pure (pointer delta, image and screen sizes → clamped position) and test it.

## Checks
Mock on port 8928 (`--motion` for the test video). HEADED browser at 2560x1440 and 1080x1920: drag to every edge and corner (no gaps), click vs drag, double-click reset, reload (position kept), switch Fill/Fit, close and reopen (no jump; frames every 50 ms, look at them). All suites pass.

Commit: `feat: drag the full-screen album cover to frame it the way you like`.
