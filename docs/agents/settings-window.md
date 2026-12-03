# Task: settings-window

Branch: `settings-window` (rename your worktree's branch if needed: `git branch -m settings-window`).

Owns: electron/ except electron/overlay/. Nothing else. Read electron/README.md, electron/main.js, electron/lib/*, README.md (message format: `settings`, `monitors`, `status`, `set_settings`, `set_offset`) and web/test/index.html (for the visual style and its monitor diagram) first.

Build a settings window for the desktop app.
- Opens from the tray menu ("Settings…"), the global hotkey Ctrl+Alt+S, and when any view page asks for it. For the last one: expose `window.afterglow.openSettings()` to view pages through a small preload script (contextIsolation on, nothing else exposed except `cycleView()` for "cycle this monitor's view" and `isDesktopApp: true`), wired over IPC. Only one settings window; a second request focuses it. A normal framed, resizable window (about 920x680), centred on the display it was opened from, not always-on-top, closes with Esc.
- The page lives in electron/settings/ and talks to the backend over the same WebSocket feed as everything else. Because the backend only accepts WebSocket connections from local http pages, load the settings page in a way that works (e.g. keep the socket in the main process and bridge over IPC, as the overlay does); never loosen the backend's origin rule.
- Contents, all applied live through `set_settings` (no restart, no Save button; show a small "saved" tick):
  - Monitor layout drawn to scale like the test page's monitor diagram (each monitor a rounded rectangle with its name and current view; click to select). For the selected monitor: on/off switch and a view picker (Kinetic, Bubbles, Constellation, Album, Ribbon, Neon).
  - All-monitors on/off switch.
  - Lyrics offset slider, −2000…+2000 ms in 50 ms steps, with the value shown and a Reset button.
  - Glow: on/off, style (Orbit / Pulse), thickness (4–8 px), brightness, beat sensitivity.
  - Reduced motion switch.
  - Launch at Windows startup switch (Electron `app.setLoginItemSettings`; this one is stored by Windows, not config.json; in development it must register the right executable and arguments or be shown disabled with a note).
  - Status line at the bottom: source app, current track, lyrics status, backend connected / reconnecting.
- Same dark style as the test page: dark background, rounded panels, soft accent in the current track colour, small labels. Keyboard accessible (tab order, visible focus, labels on controls).
- In mock mode the app keeps view changes in memory today; keep that working (settings go to the mock over `set_settings`).
- Tests: node --test unit tests for the pure parts (settings model/validation, layout maths for the monitor diagram, IPC message shapes). Then run the app against the mock (AFTERGLOW_MOCK=1, AFTERGLOW_PORT=8809), open the settings window, screenshot it (webContents.capturePage to a temp file outside the repo), look at it, and change each control once, confirming the mock's state follows. Keep live runs short; stop by port only; leave nothing running. `npm test` must pass.
