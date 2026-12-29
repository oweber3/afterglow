# Task: saved-looks

Branch: `feat/saved-looks`. Port 8927.

Owns: afterglow/config.py, afterglow/protocol.py, tests/test_core.py, tests/test_engine.py, mock/feed.py, README.md, tests/test_config.py, tests/test_mock.py, electron/settings/renderer/ and its tests, web/shared/quickpanel.js (only to add a Looks row), and tests for those. Nothing else. (A new setting key also has to be added to `settings_msg` in afterglow/protocol.py, since the engine passes every config key to it, and to the pinned settings dicts in tests/test_core.py and tests/test_engine.py; those files are yours for that.)

Read first: docs/agents/custom-common.md, README.md (`settings`, `set_settings`, per-monitor `look`), afterglow/config.py, electron/settings/renderer/, web/shared/quickpanel.js.

## What to build
1. `saved_looks`: a list (at most 20) of `{ "name": "...", "look": { ...look keys... }, "glow": { glow_enabled, glow_style, glow_brightness, glow_beat_sensitivity, glow_border_px } }` (glow optional). Names 1–40 characters, unique (case-insensitive). Validated like the rest; bad entries dropped on load. `set_settings` replaces the whole list (`saved_looks: [...]`). README documents it.
2. Settings window, new "Looks" section: "Save current look…" (name it; saves the global look and glow), a list with Apply to all screens (sets the global values and clears per-screen overrides, after a confirm if any screen has overrides), Apply to one screen (sets that screen's `look`), Rename, Delete. Ship three built-in starting looks the owner can delete or change, written to config only when the list is empty on first run of this version: "Night" (dim colours background, calm glow), "Party" (album colours, lively glow, larger text), "Minimal" (black, glow off).
3. Quick panel: a "Look" dropdown at the top that applies a saved look to this screen.

## Checks
Mock on port 8927. Save, apply (all and one screen), rename, delete, restart (looks persist), bad hand-edited entries dropped. Settings window with Playwright. All suites pass.

Commit: `feat: save looks and switch between them in one click`.
