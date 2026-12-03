# Task: quick-settings

Branch: `feat/quick-settings`. Port 8926.

Owns: web/shared/controlbar.js, a new web/shared/quickpanel.js and tests/test_quickpanel.mjs, each view's JS (only to register its options with the panel), and nothing else unless your report asks for it.

Read first: docs/agents/custom-common.md, docs/agents/views-common.md, web/shared/controlbar.js (the hover player bar and its `addButton`), web/shared/prefs.js (`effectiveSettings` and the per-screen `look`), README.md `set_settings`, and the settings window (electron/settings/renderer/) to reuse its labels.

## What to build (owner: "specifically for whatever view you're on, and maybe the glow too, but not a bunch of different things because we already have the full settings")
1. A gear button on the hover player bar (`addButton`) and a right-click anywhere on the view open a small panel above the bar. It closes on Esc, clicking outside, or when the mouse goes idle with the pointer outside it.
2. Contents: only this view's look options (background, text size, accent colour, lyric font, alignment where it applies, plus the view's own options such as Bubbles' header and place card), then a Glow row (on/off and the Calm / Normal / Lively presets, same numbers as the settings window). Nothing else; a small "All settings…" link at the bottom only if the desktop app exposes a way to open the settings window from a view (check electron/viewpreload.js; if not, list it under Requested changes instead of adding it).
3. Changes apply live and are saved to this screen's `monitors.<id>.look` overrides (glow and view-specific Bubbles options stay global, as they are today). When the view has no monitor ID (a browser tab), they change the global values.
4. Each view describes its options in a small exported list (key, label, kind, values) so the panel is built from data, not per-view HTML. The panel is keyboard-usable and has labels for screen readers.

## Checks
Mock on port 8926. Open the panel in every view at both screen shapes, change each option, confirm the screen updates and the value is saved (it comes back in `monitors`/`settings`). Desktop app check with Playwright that right-click opens the panel and not a browser menu. All suites pass.

Commit: `feat: quick settings for the screen you're looking at, from the player bar or a right-click`.
