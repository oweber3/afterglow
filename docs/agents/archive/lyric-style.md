# Task: lyric-style

Branch: `feat/lyric-style`. Port 8923.

Owns: afterglow/config.py, afterglow/protocol.py, tests/test_core.py, tests/test_engine.py, mock/feed.py, README.md, tests/test_config.py, tests/test_mock.py, web/shared/prefs.js, web/shared/fonts.js, web/shared/fonts.css, tests/test_prefs.mjs, tests/test_fonts.mjs, the lyric views (web/views/kinetic, bubbles, constellation, ribbon, neon, cascade; only the lyric font and layout code), electron/settings/renderer/ and electron's settings tests. Nothing else. (A new setting key also has to be added to `settings_msg` in afterglow/protocol.py, since the engine passes every config key to it, and to the pinned settings dicts in tests/test_core.py and tests/test_engine.py; those files are yours for that.)

Read first: docs/agents/custom-common.md (your keys: `lyrics_font`, `lyrics_align`), docs/agents/overnight-common.md, docs/agents/views-common.md, web/shared/fonts.js and fonts.css (the bundled font styles Bubbles already offers for its clock and song header), README.md, each view's code.

## What to build
1. `lyrics_font`: `view` (default: each view keeps its own font) or one of the bundled `FONT_STYLES` (system, rounded, clean, thin, serif, condensed, heros). Every lyric view uses the chosen font for its lyric text. Text must still fit: views that measure text to lay it out (cascade, neon card fit, kinetic) must re-measure after the font loads and when it changes; no overflow at text scale 1.5 in either screen shape.
2. `lyrics_align`: `view` (default: today's layout), `left`, `center`. Apply it where the view has lines of text that can be aligned (bubbles, ribbon, cascade, neon at least). Where it cannot apply without changing the view's design (kinetic's motion, constellation's star layout), ignore it and say so in the report; the settings window must then hide or disable the alignment option for that view, with a short note.
3. Settings window: a "Lyrics" group with Font (with a preview of each style, as the Bubbles font pickers do) and Alignment. These are global (one value for all screens); a later task adds per-screen overrides, so read them through helpers in prefs.js (`lyricsFont(settings)`, `lyricsAlign(settings)`).
4. Defaults look exactly as today: the visual suite passes against its baselines without updating any.

## Checks
Mock on port 8923. Each lyric view with each font and each alignment, at 2560x1440 and 1080x1920, text scale 1.0 and 1.5; look at them (no clipping, no overlap). Changing font live re-lays out without a jump or a reload. Settings window checked with Playwright against the mock. All suites pass.

Commit: `feat: choose the lyric font and alignment for every view`.
