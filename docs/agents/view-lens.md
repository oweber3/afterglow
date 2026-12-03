# Task: view-lens

Branch: `feat/view-lens`. Port 8924.

Owns: a new web/views/lens/ folder, a new tests/test_lens.mjs, and these small registrations: `VIEWS` in afterglow/protocol.py (insert `lens` after `cascade`), `lens_background` in afterglow/config.py, mock/feed.py, the view list in electron/settings/renderer/model.mjs (label "Lens") and anything else in electron/ that lists the views (search for `"cascade"`), README.md (view list, `lens_background`), and the tests those touch. Nothing else.

Read first: docs/agents/custom-common.md, docs/agents/overnight-common.md, docs/agents/views-common.md, the Kinetic view (web/views/kinetic/) for how a lyric view is built here, web/shared/backdrop.js, web/shared/controlbar.js and web/shared/prefs.js (use the shared background, player bar, text scale, accent, lyric font helpers like the other views do).

## The idea (from the owner)
A lyric style related to Kinetic but moving differently: as if the lyrics are seen through a fish-eye lens, the lines roll in. Build an original view on that idea:
- Lines sit on the surface of a large, slowly turning drum (a cylinder seen from the front, through a barrel/fish-eye distortion): the current line is big, sharp and flat at the centre; lines above and below curve away, shrink, compress vertically and fade as they roll over the top and bottom edges.
- When the line changes, the whole drum rolls smoothly (spring, slight overshoot allowed) so the next line rolls up into the centre; never a jump cut. Seeking or a track change rolls quickly or cross-fades, never snaps.
- Words of the current line light up with word timing when the lyrics have it (`wordTimings` in web/shared/timing.js), as in other views; a gentle pulse on the beat from `audio` if cheap.
- Distortion: done with per-line transforms (rotateX with perspective, scaleY and opacity by angle), not by distorting pixels; a subtle radial vignette strengthens the lens feel. Must hold 60 fps at 2560x1440 headed.
- Handles every lyrics status, plain (unsynced) lyrics (a slow roll), instrumental, nothing playing, both screen shapes, reduced motion (no roll: cross-fade between lines), `[` / `]` offset keys.

## Checks
Mock on port 8924. Screenshots at 2560x1440 and 1080x1920 through a line change (frames every 50 ms), synced, word-synced, plain, instrumental, nothing playing; look at every frame (smooth roll, nothing clipped, readable). fps headed for 10 s. Pure geometry (angle to y/scale/opacity) tested in tests/test_lens.mjs. Electron: the Lens view can be picked for a monitor in the settings window and the hotkey cycle includes it. All suites pass.

Commit: `feat: Lens, a new lyric view where lines roll in as if seen through a fish-eye lens`.
