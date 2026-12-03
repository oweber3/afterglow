# Task: view-lens

Branch: `feat/view-lens` (already created for you in the folder `afterglow-lens` next to the main checkout; work only there). Port 8924.

Python setup in that folder: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`. Mock: `.venv\Scripts\python mock\feed.py --port 8924`; stop it by its port when done.

Owns: a new web/views/lens/ folder and a new tests/test_lens.mjs. Nothing else, not even to register the view: other tasks are editing the backend, settings window and README at the same time. The lead adds `lens` to the view lists, its `lens_background` setting, and the shared background and player bar when merging. Write those under "Requested changes" in your final message.

Read first: CLAUDE.md, docs/agents/custom-common.md, docs/agents/overnight-common.md, docs/agents/views-common.md, the Kinetic view (web/views/kinetic/) for how a lyric view is built here, web/shared/client.js, web/shared/timing.js, web/shared/prefs.js (text scale and accent colour: use them like the other views do), web/shared/cursor.js and web/shared/framecap.js (use both, like the other views).

Open it in a browser at http://127.0.0.1:8924/views/lens/ (the mock serves every folder under web/views/). The view's background is plain black for now.

## The idea (from the owner)
A lyric style related to Kinetic but moving differently: as if the lyrics are seen through a fish-eye lens, the lines roll in. Build an original view on that idea:
- Lines sit on the surface of a large, slowly turning drum (a cylinder seen from the front, through a barrel/fish-eye distortion): the current line is big, sharp and flat at the centre; lines above and below curve away, shrink, compress vertically and fade as they roll over the top and bottom edges.
- When the line changes, the whole drum rolls smoothly (spring, slight overshoot allowed) so the next line rolls up into the centre; never a jump cut. Seeking or a track change rolls quickly or cross-fades, never snaps.
- Words of the current line light up with word timing when the lyrics have it (`wordTimings` in web/shared/timing.js), as in other views; a gentle pulse on the beat from `audio` if cheap.
- Distortion: done with per-line transforms (rotateX with perspective, scaleY and opacity by angle), not by distorting pixels; a subtle radial vignette strengthens the lens feel. Must hold 60 fps at 2560x1440 headed.
- Handles every lyrics status, plain (unsynced) lyrics (a slow roll), instrumental, nothing playing, both screen shapes, reduced motion (no roll: cross-fade between lines), `[` / `]` offset keys.

## Checks
Mock on port 8924. Screenshots at 2560x1440 and 1080x1920 through a line change (frames every 50 ms), synced, word-synced, plain, instrumental, nothing playing; look at every frame (smooth roll, nothing clipped, readable). fps headed for 10 s. Pure geometry (angle to y/scale/opacity) tested in tests/test_lens.mjs. `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest` pass.

Commit: `feat: Lens, a new lyric view where lines roll in as if seen through a fish-eye lens`.
