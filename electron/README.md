# Electron app

The desktop app. It starts the Python backend, opens one borderless full-screen window per monitor that should show Afterglow, and adds global hotkeys and a tray icon.

## Setup and run

Needs the Python environment at the repo root first (`.\run.ps1` once creates it) and Node 24.

```powershell
cd electron
npm install
npm start              # real backend (python -m afterglow), port from config.json (default 8765)
npm run mock           # mock feed (mock/feed.py) instead of the real backend
```

| Setting | Meaning |
|---|---|
| `AFTERGLOW_MOCK=1` or `--mock` | Start `mock/feed.py` instead of the backend. Hotkeys then change views in memory only; `config.json` is never touched. |
| `AFTERGLOW_PORT=N` or `--port N` | Port for the backend or mock. Default: `port` in `config.json` (real backend), else 8765. |
| `AFTERGLOW_QUIT_AFTER_MS=N` | Quit by itself after N ms (smoke tests). |

While developing, use the mock on a spare port so you don't clash with the real backend:

```powershell
$env:AFTERGLOW_MOCK = "1"; $env:AFTERGLOW_PORT = "8805"; npm start
```

If something already answers HTTP on the port when the app starts (for example the backend started by `run.ps1`), the app uses it instead of starting a second one, and leaves it running on quit.

## What it does

- **Backend.** Runs `.venv\Scripts\python electron\backend_guard.py backend|mock --port N` from the repo root and waits until `http://127.0.0.1:N/` answers (up to 30 s). `backend_guard.py` runs the backend in the same Python process and watches its stdin pipe (on Windows by polling it, never with a blocking read: a pending read makes loading the audio library hang): when the app quits, or crashes and Windows closes the pipe, the backend stops like Ctrl+C (forced after 3 s). So a crashed app never leaves the backend holding the port. If the backend itself stops while the app runs, it is restarted (up to 5 times in a row, then the app shows an error and quits).
- **Windows.** Follows the `monitors` message on `ws://127.0.0.1:N/ws`. Each monitor with `active: true` gets a borderless full-screen window loading `http://127.0.0.1:N/views/<folder>/` (`album_art` is in folder `album`, the others use their own name). Windows open without taking focus, cover the taskbar, and don't show in it. Alt+F4 doesn't close them; turn a screen off with the hotkeys or the tray. A page that fails to load (backend restarting) or crashes is retried every 2 s.
- **Matching monitors to displays.** The backend's positions and sizes are physical pixels; Electron's are DIPs. Each display is converted with `screen.dipToScreenRect` and matched by position and size (2 px tolerance); if the layout is momentarily out of step, by size and nearest position.
- **No `monitors` message.** If the feed is connected but sends no `monitors` message within 3 s, every display gets a default view: main = kinetic, portrait = bubbles, any other = album_art.
- **Changes without restart.** Displays plugged in or out, resolution or scale changes, and `config.json` edits (the backend re-sends `monitors` within a few seconds) open, move, reload or close windows as needed.

## Hotkeys and tray

| Key | Does |
|---|---|
| Ctrl+Alt+S | Open the settings window (or bring it to the front) |
| Ctrl+Alt+A | All monitors on/off (`all_monitors_enabled`) |
| Ctrl+Alt+1 / 2 / 3 | Next view on display 1 / 2 / 3: kinetic, bubbles, constellation, ribbon, neon, album_art, off, then around again (`monitors.<id>.view`) |
| Ctrl+Alt+Q | Quit (also stops the backend) |

Displays are numbered left to right (then top to bottom) by their desktop position. The tray menu shows the same numbers and offers the same actions; there you can also pick a view directly. Clicking the tray icon opens the menu.

With the real backend, these write `config.json` at the repo root: re-read, change only those keys, keep everything else (including keys we don't know), and replace the file atomically. The change shows at once; the backend's next `monitors` message (within about 3 s) confirms it. If `config.json` is not valid JSON it is left alone and the change is not saved.

If another app already uses one of these key combinations, it's skipped (logged) and the tray still works. On keyboard layouts where AltGr is used for typing, Ctrl+Alt combinations can clash with characters (for example Ctrl+Alt+Q is `@` on a German layout).

## Settings window

Opens from the tray ("Settings…"), Ctrl+Alt+S, or a view page calling `window.afterglow.openSettings()`. There is only one; asking again brings it to the front. It opens centred on the screen it was asked from (the view's screen, or the one under the mouse pointer), is a normal window, and closes with Esc.

Every control applies at once through `set_settings` (no Save button). "Saving…" turns into "✓ Saved" when the backend's next `settings` / `monitors` message shows the new value, or "Not saved" after 3 s if it doesn't (rejected value, or backend not connected; the control then shows the backend's value again). Contents: the monitor layout to scale (click a monitor, then switch it on/off or pick its view; picking a view also turns the monitor on), all monitors on/off, lyrics offset (−2000…+2000 ms in 50 ms steps, Reset), glow on/off, style, thickness, brightness and beat sensitivity, reduced motion, launch at Windows startup, and a status line (backend connection, player, track, lyrics status). The accent colour follows the current track.

- **How it talks to the backend.** The page is a local file and the backend only accepts WebSocket connections from local http pages, so the main process relays: it forwards the feed's `settings`, `monitors`, `status` and `track` messages to the page over IPC, and sends the page's changes as `set_settings` on its own feed connection (after checking them again). The monitors the page shows include the app's own pending changes, so a hotkey change in mock mode (kept in memory) shows there too; a change made in the settings window replaces an earlier hotkey change for the same monitor.
- **Mock mode.** Changes go to the mock over `set_settings` (it keeps them in memory). The hotkeys still change views in memory only.
- **Launch at Windows startup** uses Electron's `app.setLoginItemSettings` (stored by Windows, not `config.json`). A packaged build registers its own exe. A development copy registers `electron.exe` plus this folder (what `npm start` runs), so it starts the real backend from this checkout; the window says so. Not available with the mock feed (shown disabled), so a test run never changes your startup apps.

### For view pages

View windows get a preload script that exposes only this (context isolation on, sandboxed):

```js
window.afterglow.isDesktopApp   // true (undefined in a normal browser)
window.afterglow.openSettings() // open or focus the settings window
window.afterglow.cycleView()    // next view on this page's own monitor (like Ctrl+Alt+<n>)
```

The main process accepts these only from its own view windows showing a page from the backend's origin.

## For other main-process modules (the glow overlay)

```js
const displays = require('../displays');          // from electron/overlay/

displays.getEnabledDisplays();
// [{ monitorId, number, name, display, bounds, view }]
//   monitorId  backend monitor id ("display-<electron id>" when using defaults)
//   display    the Electron Display object
//   bounds     DIP rect, ready for new BrowserWindow({ ...bounds })
//   view       backend view name ("kinetic", "album_art", ...)

const off = displays.onEnabledDisplaysChanged((list) => { /* same shape */ });
off();                                             // stop listening

displays.getBackendInfo();
// { port, httpUrl: "http://127.0.0.1:8805", wsUrl: "ws://127.0.0.1:8805/ws", mock }
```

The list only includes screens that are showing a view and are matched to a connected display. Listeners are called after the app has updated its own windows, only when the list actually changed.

## Files

```
main.js               app entry: backend, feed, windows, hotkeys, tray, quit
displays.js           getEnabledDisplays() / onEnabledDisplaysChanged() for other modules
viewpreload.js        window.afterglow for view pages (openSettings, cycleView, isDesktopApp)
settings/index.js     the settings window: feed relay, IPC, startup setting
settings/preload.js   bridge for the settings page
settings/renderer/    the settings page (index.html, settings.css, settings.mjs, model.mjs = pure logic)
lib/settingsbridge.js IPC channels and message shapes, window placement, startup command line
backend_guard.py      runs the backend or mock; exits when the app goes away
lib/backend.js        start, wait until ready, stop
lib/feed.js           WebSocket client with reconnect (main process)
lib/controller.js     state + hotkey actions (config.json or in memory)
lib/layout.js         monitors message + displays + local changes -> screens to show
lib/match.js          physical-pixel monitor <-> Electron display matching
lib/config.js         config.json edits (atomic, keeps unknown keys), port choice
lib/views.js          view names, folders, URLs, cycle order, defaults
lib/windows.js        the BrowserWindows
lib/trayicon.js       tray icon drawn in code
test/                 unit tests (node --test)
```

## Tests

```powershell
cd electron
npm test
```

Covers monitor-to-display matching, view cycling, the layout rules, `config.json` editing, the in-memory (mock) mode, backend start/stop, the feed client, and the settings window's pure parts (setting validation, pending/saved logic, monitor diagram maths, labels, IPC message shapes, window placement, the startup command line). Manual check: run with the mock on port 8805, confirm one window per screen at exactly the screen's size, try each hotkey, then quit (and once, end the Electron process in Task Manager): in both cases no `python.exe` running `backend_guard.py` should be left and port 8805 should be free.

The glow border around each screen is documented in [overlay/README.md](overlay/README.md).
