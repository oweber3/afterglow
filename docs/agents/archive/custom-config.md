# Task: custom-config

Branch: `custom-config`. Owns: `afterglow/config.py`, `afterglow/protocol.py`, `afterglow/engine.py` (only its settings handling: `_settings_msg`, `SETTINGS_EXTRA_KEYS` and the `set_settings` path), `mock/feed.py`, `mock/README.md`, `tests/test_config.py`, `tests/test_engine.py`, `tests/test_mock.py`, `tests/test_server.py`, `electron/settings/` (all), `electron/lib/settingsbridge.js`, `electron/test/settings.test.js`, `electron/test/settings-model.test.mjs`, and in README.md the `config.json` section, the `settings` message section and the `set_settings` paragraph. Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/overnight-orchestrator.md section 4, README.md (config.json, `settings`, `set_settings`), afterglow/config.py, afterglow/protocol.py, afterglow/engine.py, mock/feed.py, all of electron/settings/ (it was just tidied: follow the row pattern described at the top of its page file), electron/README.md.

The owner asked for customization options. Build these, each neutral by default so the app looks exactly as it does now until someone changes them. This task does the backend, config, mock and settings window; the views pick the values up in a separate task.

1. **Lyric text size**: `lyrics_text_scale`, a number 0.75 to 1.5, default 1.0 (settings window: a slider in 0.05 steps showing a percentage, 75% to 150%, with Reset).
2. **Accent colour**: `accent_color`: `"album"` (default: follow the album, today's behaviour) or a colour `"#rrggbb"` (lower case, validated). Settings window: "Follow the album" / "Fixed colour" choice plus a colour picker (`<input type=color>`) and a few preset swatches.
3. **Bubbles place card**: `bubbles_place_card`, `true` (default, today's behaviour) or `false`, in the Bubbles/appearance section ("Show the place card when a lyric names a place").
4. **Glow presets**: no new config key. In the Glow section, three buttons Calm / Normal / Lively that set the existing glow numbers together in one `set_settings` (Normal = today's defaults: brightness 1.0, beat sensitivity 0.7, border 6; choose Calm and Lively values that stay inside the existing ranges, for example Calm 0.6 / 0.3 / 5 and Lively 1.0 / 1.0 / 8, and write them down in README). The current preset is highlighted when the numbers match one, otherwise "Custom". Style (orbit / pulse) is left as it is.

For keys 1-3:
- Stored in config.json with validation like the existing keys (out of range is clamped for the scale; a wrong type or a bad colour falls back to the default; unknown keys kept), sent in the `settings` message (added fields; never rename or remove existing ones), accepted by `set_settings` with the same per-key checks, and handled by the mock (`/mock/control` and `set_settings`, shown in `GET /mock/state`).
- Also move the three fields that `engine._settings_msg` adds by hand (`motion_artwork`, `bubbles_header`, `bubbles_background`) into `protocol.settings_msg` as proper keyword arguments, so `SETTINGS_EXTRA_KEYS` is no longer needed. The JSON on the wire must stay identical for the existing fields (same keys, same values); add a test that pins the full `settings` message.
- The settings window's main-process check of outgoing settings (electron/lib/settingsbridge.js or wherever the second check lives) accepts the new keys with the same rules.
- README.md: document each new key in the config.json table and the `settings` / `set_settings` sections, saying what it does and its default. The views do not use them yet; say "used by the lyric views" for 1 and 2 and "used by the Bubbles view" for 3 (the next task makes that true).

## Checks
All three suites pass (`.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs`, `cd electron; npm test`), with new tests for each key (config load/validation/clamp, settings message, set_settings accept/reject, mock). Run the app in mock mode on port 8910 (Electron rules in overnight-common.md), open the settings window, screenshot it at its default size and at 640x520, look at it, change each new control and confirm `GET http://127.0.0.1:8910/mock/state` follows. Put the screenshot paths in your report.
