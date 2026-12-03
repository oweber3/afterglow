# Task: electron

Branch: `electron` (rename your worktree's branch if needed: `git branch -m electron`).

Owns: electron/ except electron/overlay/. Nothing else. Put the "Electron app" documentation in electron/README.md (the root README.md is not yours; list any root README text you want under "Requested changes").

The Python backend already detects monitors and owns config.json (read README.md: "config.json" and the `monitors` message). Do NOT invent a second config file. The backend is the source of truth for which monitor shows which view.

- Start the Python backend (`.venv\Scripts\python -m afterglow` from the repo root), wait until it's ready (HTTP on 127.0.0.1:8765 answers), and stop it on quit, including on crash. An env var AFTERGLOW_MOCK=1 starts mock/feed.py instead.
- Connect to ws://127.0.0.1:8765/ws and follow the `monitors` message. One borderless, full-screen window per monitor with active = true, loading the view over HTTP from the backend if it serves /views/, otherwise from file web/views/<view>/index.html. View name `album_art` maps to folder `album`.
- Match a `monitors` entry to an Electron display by position and size (physical pixels vs. Electron's DIP bounds × scaleFactor). If the feed has no `monitors` message (the mock may not send one), fall back to defaults: primary = kinetic, portrait = bubbles, any other = album_art.
- Handle displays being added or removed and config.json changes without a restart (the backend re-sends `monitors`).
- Global hotkeys: Ctrl+Alt+A toggles all monitors, Ctrl+Alt+1..3 cycles the view on that display, Ctrl+Alt+Q quits. A tray menu with the same actions. These change config.json at the repo root (keys `all_monitors_enabled`, `monitors.<id>.view`); the backend picks changes up within a few seconds. Write it atomically and preserve unknown keys.
- Export getEnabledDisplays() (monitor id, Electron display, bounds, view) for the overlay, plus a way to subscribe to changes.
- Tests: unit tests (node --test, inside electron/) for the pure logic: monitor-to-display matching, view cycling, config editing. Then launch the app with AFTERGLOW_MOCK=1 and confirm windows open and close cleanly.
