# Task: custom-views

Branch: `custom-views`. Owns: `web/views/kinetic/`, `web/views/bubbles/`, `web/views/constellation/`, `web/views/ribbon/`, `web/views/neon/`, `web/views/cascade/`, a new `web/shared/prefs.js`, and a new `tests/test_prefs.mjs`. Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/views-common.md, README.md (the `settings` message: `lyrics_text_scale`, `accent_color`, `bubbles_place_card` were just added), web/shared/client.js, mock/README.md, then each view's code.

The backend now sends three customization settings. Make the views use them. With the defaults every view must look exactly as it does now (pixel-identical: the visual tests in tests/visual must still pass against their current baselines).

1. `lyrics_text_scale` (0.75..1.5, default 1): every lyric view (kinetic, bubbles, constellation, ribbon, neon, cascade) scales its lyric text by this factor. Scale the lyric text and whatever is laid out around it so nothing overlaps or runs off screen at 1.5 or looks lost at 0.75, at both 2560x1440 and 1080x1920. Titles, clocks and cards may stay as they are. The kinetic view's design must not change: only its lyric text size follows the factor. Changing the setting applies live, without a reload or a jump in the animation.
2. `accent_color` (`"album"` default, or `"#rrggbb"`): where a view today uses the track's `color` / `palette` as its accent, use the fixed colour instead when one is set; derive a 3-colour palette from it in one shared function in `web/shared/prefs.js` (for example the colour plus two hue-shifted companions, checked for contrast on black like the backend's palette). The glow overlay is being reworked by another task right now: do NOT touch electron/overlay/. Make the palette function in prefs.js pure and self-contained (no imports) so it can be copied into the overlay afterwards, and say so in your report. The album view is left alone (it shows the album).
3. `bubbles_place_card` (default true): when false, the Bubbles view never shows the place card.

`web/shared/prefs.js`: small pure helpers (`textScale(settings)`, `accentFor(track, settings)` returning `{color, palette}`, `placeCardOn(settings)`), each treating a missing or invalid field as the default, so an older backend still works. Tests in tests/test_prefs.mjs.

## Checks
Mock on port 8911 (`/mock/control` accepts the new keys; see mock/README.md). For each view, screenshots at 2560x1440 and 1080x1920 at scale 0.75, 1.0 and 1.5, and with a fixed accent colour; look at them. Then run the visual suite against the current baselines (`cd tests/visual; npm test`; it uses port 8806, never run two copies at once; if another run is in progress wait for it) and confirm the defaults are unchanged. `node --test tests/test_*.mjs` passes. No console errors. Report the screenshot folder.

The views were just optimized (each uses `web/shared/framecap.js`); keep the cap and do not add per-frame work: read the settings on change (the `settings` event), not every frame.
