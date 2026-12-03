# Task: settings-tidy

Branch: `settings-tidy`. Owns: `electron/settings/` (all files) and the settings tests `electron/test/settings.test.js` and `electron/test/settings-model.test.mjs`. Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/settings-window.md (the original spec), electron/README.md (Settings window section), and all of electron/settings/.

The settings window grew one section at a time (Screens, Lyrics, Glow, Bubbles, General). Tidy it up so it reads logically:
- Regroup the sections in an order a newcomer would expect (for example: Screens; Lyrics; Look (bubbles options and anything about appearance); Glow; General; then the status line), with consistent spacing, consistent label and help-text style (short, plain, sentence case, one line of help where a setting is not obvious), aligned controls, and a sensible keyboard tab order with visible focus.
- Nothing cut off or overlapping at its default size, and it stays usable when the window is resized smaller (down to about 640x520: the content scrolls rather than clips; the monitor diagram scales).
- No setting may be removed or renamed, and every control must keep working exactly as now (same `set_settings` keys and values, same saved/not-saved feedback, the startup switch's behaviour). The accent colour still follows the track.
- Leave room for more settings: tomorrow's tasks will add a few options (lyric text size, accent colour, glow presets, a bubbles place-card switch, a "start in full screen" switch), so make adding a row to a section a one-line pattern, and describe that pattern in a comment at the top of the page file.

## Checks
- Screenshot the window before your change and after, at its default size and at 640x520, with the mock feed connected (Electron in mock mode on port 8905, see the Electron rules in overnight-common.md; Playwright `_electron.launch` can screenshot the settings window, or `webContents.capturePage`). Look at them. Put the paths of the after screenshots (in a temp folder outside the repo) in your report so the orchestrator can look too.
- Change each control once in the running window and confirm the mock's state (`GET http://127.0.0.1:8905/mock/state`) follows.
- `cd electron; npm test` passes (update the settings tests only where the layout change requires it; never delete a test of behaviour).
