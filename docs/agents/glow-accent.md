# Task: glow-accent

Branch: `glow-accent`. Owns: `electron/overlay/` (all files). Nothing else.

Read first: docs/agents/overnight-common.md, electron/overlay/README.md and electron/overlay/renderer/ (just reworked: OKLab palette ring, pulse layers), web/shared/prefs.js (`accentFor`, `paletteFromAccent`, `fixedAccent`: pure, no imports), README.md (`accent_color` in the `settings` message).

The settings window now has an accent colour: `accent_color` is `"album"` (default: follow the album, today's behaviour) or a fixed `"#rrggbb"`. The lyric views already follow it through web/shared/prefs.js. Make the glow overlay follow it too:
- Copy the small pure functions from web/shared/prefs.js into the overlay renderer (it cannot import web/shared over http), with a comment naming the source file and saying they must be kept in step. Add a test in electron/overlay/test/ that the copy gives the same results as web/shared/prefs.js for a few inputs (the test may import both files).
- When `accent_color` is a fixed colour, the glow uses `paletteFromAccent(color)` instead of `track.palette`, cross-fading like a track change; switching back to "album" cross-fades back. With the default the glow must look exactly as now.
- Update the overlay README's Settings table.

Checks: `cd electron; npm test` passes. Run the app against the mock on port 8918 (Electron rules in overnight-common.md; `$env:AFTERGLOW_START="fullscreen"`; the overlay launcher's `AFTERGLOW_GLOW_SET` / capture options are described in its README) and screenshot a corner with "album" and with a fixed colour (e.g. `#ff5a36`); look at them; report the paths.
