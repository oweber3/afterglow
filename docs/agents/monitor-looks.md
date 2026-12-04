# Task: monitor-looks

Branch: `feat/monitor-looks`. Port 8925.

Owns: afterglow/config.py, afterglow/protocol.py, tests/test_core.py, tests/test_engine.py, afterglow/server.py and afterglow/engine.py (only if the `monitors`/`settings` messages need it), mock/feed.py, README.md, tests/test_config.py, tests/test_server.py, tests/test_mock.py, web/shared/prefs.js, web/shared/client.js (additions only), tests/test_prefs.mjs, tests/test_client.mjs, every view's settings-reading code (only to read look settings through the new helper), electron/ (only what a view window needs to know its monitor ID, and the settings window), electron tests. Nothing else. (A new setting key also has to be added to `settings_msg` in afterglow/protocol.py, since the engine passes every config key to it, and to the pinned settings dicts in tests/test_core.py and tests/test_engine.py; those files are yours for that.)

Read first: docs/agents/custom-common.md, docs/agents/overnight-common.md, README.md (`monitors`, `settings`, `set_settings` with per-monitor `view`/`enabled`), afterglow/config.py, web/shared/prefs.js, electron/main.js and electron/settings/renderer/.

## What to build
Each screen can override the look settings (custom-common.md table: text scale, accent colour, lyric font, alignment, and the background of whatever view it shows) while everything else stays global.
1. Config: `monitors.<id>.look` is an object with any subset of the look keys; each value validated like its global key; bad values dropped. A `background` key inside `look` means "the background of the view this screen shows" (so it survives switching view). `set_settings` accepts `monitors: {<id>: {look: {...}}}`; a value of `null` for a key removes that override; `look: null` clears all. README documents it (additions only).
2. Views: each view learns its monitor ID (the desktop app already knows which window is which monitor: pass it in the URL as `?monitor=<id>` or through the preload; a browser tab without one uses the global values) and reads every look value through one helper `effectiveSettings(settings, monitors, monitorId, viewName)` in prefs.js. Views react live to `monitors` changes as well as `settings`.
3. Settings window: in each monitor's row/section, "Customize this screen" opens the look options for that screen, each showing "Same as all screens" until changed, with "Reset to all screens". The global options stay where they are, labelled as applying to all screens. Also tidy the Look page: the per-view "… background" rows (one per view, now eight) are a long stack of identical controls; fold them into one compact block (for example a small table: view name, then Black / Album art / Album colours), keeping every option.

## Checks
Mock on port 8925 with two monitors configured (the mock supports a monitor list; see mock/README.md). Two browser windows as two monitors with different overrides; change globals and overrides live and confirm each screen follows the right one. Electron settings window with Playwright. All suites pass; visual suite unchanged.

Commit: `feat: give each screen its own text size, colour, font and background`.
