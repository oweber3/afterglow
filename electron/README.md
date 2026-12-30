# Electron app

The desktop app. It opens the Afterglow (home) window, starts the Python backend, and on **Show lyrics** opens a borderless full-screen window on each active screen, along with the glow. It keeps running in the tray, with global hotkeys.

## Setup and run

Needs the Python environment at the repo root first (`.\run.ps1` once creates it) and Node 24. This is the development setup; the installed app (see [packaging/README.md](../packaging/README.md)) needs neither.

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
| `AFTERGLOW_START=home` or `fullscreen` | Ignore the "Start in full screen" setting for this run (tests, screenshots). |
| `AFTERGLOW_APP_STATE=path` | Mock only: the file for the app's own preferences (default `%TEMP%\afterglow-mock-app-state.json`). Delete it to see the first run again. |

**Development default:** a development copy started with `npm start` against the real backend starts **in full screen** (as before) until "Start in full screen when Afterglow opens" is changed once in Settings; then the saved choice wins. A packaged install and the mock start with the home window (the setting is off by default).

While developing, use the mock on a spare port so you don't clash with the real backend:

```powershell
$env:AFTERGLOW_MOCK = "1"; $env:AFTERGLOW_PORT = "8805"; npm start
```

If a compatible Afterglow backend (or, with `AFTERGLOW_MOCK=1`, the mock feed) already answers on the port when the app starts (for example the backend started by `run.ps1`; it is recognized by `GET /health`), the app uses it instead of starting a second one, and leaves it running on quit. A backend says which build it is: for a development copy, the folder, the version and the newest `.py` file under `afterglow/`, so one the app left running from an older copy of the tree is refused rather than serving old code. A backend started by hand records the same stamp at startup. If another program answers there, the app says "Port N is in use by another program" and quits instead of waiting.

## What it does

- **Home window** (`home/`). What opens when the app starts. It draws its own title bar (the system's window buttons stay on top of it) and takes its accent from the album: the song's color (`track.color`, made readable on the dark window) tints the glow behind the cover, the progress bar and the main button; with no song it is Afterglow's amber. Top: the cover, big, with the song, artist and album and the live position (from `playback`). Under the position: previous, play/pause and next, each shown only when `playback.controls` allows it, sent to the backend as `control` messages; with `controls.seek` the bar can be clicked or dragged to seek (arrow keys move 5 s). With no song the same place says plainly what the app sees (another player being followed instead and its name, nothing playing, Apple Music open with nothing loaded, Apple Music not installed, the backend starting, reconnecting or restarting; from the `status` message's `playing`, `apple_music_open`, `apple_music_installed` and `source_app`, and the app's own backend state). Below: each screen as a small drawing of its look, in the monitor's shape (`home/renderer/previews.mjs`: drawn shapes, not screenshots), with a button that opens a picker of every look; then the **Show lyrics** toggle. Its label names the target screens, and a live indicator and pressed state show when lyrics are on. The (?) button opens "How it works" (the hotkeys, "Run the first-time setup again", **Quit Afterglow**); the sliders button opens Settings. On a fresh install the window first shows **first-time setup**. It checks Apple Music, applies a starting look to all screens, offers preferences when available and shows the controls. Choose **Skip setup** or finish to return home. Until it's done the app never starts straight into full screen, except when launched at sign-in, which stays quiet in the tray. Closing the window leaves Afterglow in the tray or menu bar by default. Turn off **Keep running when I close the window** in Settings to quit on close. Showing the lyrics hides the window, unless "Keep the Afterglow window open with the lyrics" is on in Settings. Starting the app again while it runs (Start menu, shortcut) shows the window. The settings window keeps its own, plainer style.
- **Tray flyout** (`flyout/`, Windows). A left click on the tray icon opens a small panel above it, in the home window's style: the song, a **Show lyrics** / **Stop lyrics** button, each screen with its look (click one to pick another), and Open Afterglow, Settings and Quit. It hides when it loses the focus or on Esc, and fits its height to its content. Right-click still opens the full tray menu. On a Mac the menu bar icon keeps opening the menu.
- **Full screen.** Use **Show lyrics**, Ctrl+Alt+F or the tray menu to toggle the lyric windows and the glow together. Stopping returns to the home window. The window on the primary display takes focus, so Esc works at once. If every screen is off, the button stays on the home window and says so. Ways back: **Esc** on any lyric window; the **"Exit full screen"** button (with a **Settings** button beside it) that fades in at the top left when the mouse moves and hides again with the page's cursor idle timer (or after 3 s); Alt+F4 on a lyric window; Stop full screen in the tray. The album view keeps its own Esc: with the cover expanded, the first Esc collapses it and the next one exits (see "For view pages" below for how).
- **Floating lyrics** (`floating/`, rules in `lib/floating.js`, page `web/views/floating/`). A small see-through window, always on top, showing the current line (word by word in the album's accent color) and the next line on a soft backing. Open or close it with **Ctrl+Alt+L**, the tray menu's **Floating lyrics** submenu, the home window's **Floating lyrics** button or the flyout's lyrics icon. It works on its own or next to full screen (for example full screen on two monitors and the floating window on the third), opens without taking the focus, and doesn't show in the taskbar. Move the mouse over it for A−/A+ (text size), click-through and close buttons, drag it anywhere to move it and the bottom-right corner to resize it (the app follows the cursor while the button is held: a transparent window can't use the system's resize edges reliably). **Click-through** (Ctrl+Alt+T, the tray, or its button) lets clicks go to the window underneath; it can then only be turned off with Ctrl+Alt+T or the tray, which the window says when it turns on. Its place and size are remembered per monitor (keyed by the monitor's place and size), as are click-through, text size (tray: Small to Extra large), backing (tray: None to Strong) and "Open when Afterglow starts" (not during the first-time setup), in `config.json` under `desktop_app.floating_lyrics`. Low cost: the page renders at most 60 times a second only while a song plays and the window is visible, and closing the window ends its page.
- **Desktop lyrics** (Windows; `lib/desktop.js`, the Windows calls in `lib/desktop-native.js`). The looks drawn on the desktop itself: behind the desktop icons and every window, like a live wallpaper, on each screen that has a look (the same screens and looks as full screen). Turn it on or off with the home window's **Desktop lyrics** button or the tray menu's **Lyrics on the desktop**; it is remembered (`desktop_app.desktop_lyrics`) and comes back when Afterglow starts, including at sign-in. How: each screen gets a frameless window (no resize frame, never focused, no taskbar button, a session of its own) that becomes a child of the shell window the wallpaper lives in, before it is ever shown. On Windows 11 24H2 and later that is Progman, which holds the icons (`SHELLDLL_DefView`) above the wallpaper (a `WorkerW`): ours goes between them, layered and see-through to the mouse, so clicks on the desktop still reach the desktop. On earlier builds it goes inside the separate `WorkerW` behind the icons. Both are found after sending Progman the message every live-wallpaper app sends (0x052C) to split the wallpaper off. The pages load with `?wallpaper=1` (no player bar; the look draws the glow itself). Electron shows and hides these windows (so Chromium knows when to draw), but never moves them: once a window is a child, its position is in its parent's pixels, set through `SetWindowPos`. Once a second it checks that the shell window is still there (an Explorer restart takes it, and our windows with it: they open again under the new one, and the home window explains the wait), that each window is still under the icons, and which screens are covered: a screen fully covered by other windows (one maximized window, or several side by side; click-through and layered windows don't count) hides its window, so the page stops drawing until the desktop shows again; a locked or sleeping computer hides them all. Chromium takes a child window's scale from the shell window, which spans every screen, so a page that comes out at the wrong scale (screens at different scales) is zoomed to its screen's. The calls go through [koffi](https://koffi.dev/) (a C FFI with prebuilt binaries: nothing is compiled at install; its `.node` file is unpacked from the app archive); without it the button simply doesn't show.
- **Startup.** Starts with the home window, or straight in full screen if "Start in full screen when Afterglow opens" is on. Started by "Launch at Windows startup" (the registered command line has `--launched-at-login`): quietly in the tray, no home window, and in full screen only if that setting is on.
- **Where `config.json` is.** Development: the repo root. Installed app: `%APPDATA%\Afterglow\config.json`, never a file in the install folder (`lib/config.js`; the folder is created on first run). `AFTERGLOW_CONFIG` names another file for either. The backend gets the same path, so the app and the backend edit one file. Caches stay in `%LOCALAPPDATA%\Afterglow`.
- **App preferences** (`lib/appprefs.js`). "Start in full screen", "Keep running when I close the window" (the inverse of `close_quits`), "Keep the Afterglow window open with the lyrics" (`keep_home_open`), and three flags (the intro was shown, the tray notice was shown, the first-time setup was done: `setup_done`; an install that had already seen the intro counts as set up) are stored in `config.json` under `"desktop_app"`, edited only by the app (atomically, keeping every other key; the backend keeps keys it doesn't know). They are not in the backend's `settings` message: the settings window gets them from the main process. With the mock they go to a temp file instead (see `AFTERGLOW_APP_STATE`).
- **What's new** (`lib/whatsnew.js`, page `home/renderer/whatsnew.mjs`). The build writes `whatsnew.json` next to `main.js` from the release's commit messages (`packaging/whatsnew.mjs`, run by build.ps1 / build.sh; git-ignored, so a development copy usually has none and shows "no notes"). On startup, if this version is newer than `last_seen_version` (in "App preferences"), the home window opens a What's new dialog with every version in between, newest first and older ones folded; closing it saves the version. A fresh install (setup not done) only records its version; a downgrade records the lower one; development copies and Afterglow Dev never show it by themselves (`AFTERGLOW_WHATS_NEW=1` forces it, with every version). It never opens during the setup or over "How it works", and only in the home window, never over full screen or the floating lyrics. The whole history is always under (?) → **What's new** (with the version), in the tray menu and in the Mac app menu. Each version is a short list (`packaging/highlights.json`, or its first features), "and N more fixes and improvements", and **See everything that changed**: the page sends `openRelease` ({version}) and the main process opens `https://github.com/oweber3/afterglow/releases/tag/v<version>` with `shell.openExternal`, building the URL only from a checked X.Y.Z (`releaseUrl`); a dev build's X.Y.Z-dev.N gets no link. The notes are drawn with `textContent` only.
- **Backend.** In development, runs `.venv\Scripts\python electron\backend_guard.py backend|mock --port N` from the repo root and waits until `http://127.0.0.1:N/` answers (up to 30 s). `backend_guard.py` runs the backend in the same Python process and watches its stdin pipe (on Windows by polling it, never with a blocking read: a pending read makes loading the audio library hang): when the app quits, or crashes and Windows closes the pipe, the backend stops like Ctrl+C (forced after 3 s). So a crashed app never leaves the backend holding the port. **Installed app:** the same program is bundled as `resources\backend\afterglow-backend.exe backend --port N --config <file>` (no Python needed), started hidden, with the per-user config file below; it has no mock mode. If the backend itself stops while the app runs, it is restarted (up to 5 times in a row, then the app shows an error and quits).
- **Windows.** Follows the `monitors` message on `ws://127.0.0.1:N/ws`. Each monitor with `active: true` gets a borderless full-screen window loading `http://127.0.0.1:N/views/<folder>/?monitor=<monitor id>` (`album_art` is in folder `album`, the others use their own name). Eclipse windows also get `&suite=<encoded JSON>`: every screen showing Eclipse, this one included, with its desktop bounds and its role (lyrics, cover or space), from `lib/suite.js` and docs/agents/eclipse-contract.md; the URL only changes when that data does, so an Eclipse window reloads only when its suite changes. The `monitor` parameter is how the page knows which monitor it is on: the player bar's view switcher (`web/shared/controlbar.js`) changes `monitors.<id>.view` of that monitor only through `set_settings`, and is hidden in a page that has no `monitor` parameter (a plain browser tab) or whose id is not in the `monitors` message. Only while full screen is on. Windows open without taking focus (except the one focused when you start full screen yourself), cover the taskbar, and don't show in it. Alt+F4 leaves full screen; turn a single screen off with the hotkeys or the tray. A page that fails to load (backend restarting) or crashes is retried every 2 s.
- **Matching monitors to displays.** The backend's positions and sizes are physical pixels; Electron's are DIPs. Each display is converted with `screen.dipToScreenRect` and matched by position and size (2 px tolerance); if the layout is momentarily out of step, by size and nearest position.
- **No `monitors` message.** If the feed is connected but sends no `monitors` message within 3 s, every display gets a default view: main = kinetic, portrait = bubbles, any other = album_art.
- **Changes without restart.** Displays plugged in or out, resolution or scale changes, and `config.json` edits (the backend re-sends `monitors` within a few seconds) open, move, reload or close windows as needed.

## Hotkeys and tray

| Key | Does |
|---|---|
| Ctrl+Alt+F | Start or stop full screen |
| Esc (on a lyric window) | Leave full screen, back to the home window |
| Ctrl+Alt+S | Open the settings window (or bring it to the front) |
| Ctrl+Alt+A | All monitors on/off (`all_monitors_enabled`) |
| Ctrl+Alt+1 / 2 / 3 | Next look on screen 1 / 2 / 3: kinetic, bubbles, constellation, ribbon, neon, cascade, lens, aura, glass, notifications, liquid, map, eclipse, album_art, off, then around again (`monitors.<id>.view`) |
| Ctrl+Alt+L | Open or close the floating lyrics window |
| Ctrl+Alt+T | Floating lyrics: click-through on or off (the way out when the window can't be clicked) |
| Ctrl+Alt+Q | Quit (also stops the backend) |

Displays are numbered left to right (then top to bottom) by their desktop position. The tray menu shows the same numbers and offers the same actions; there you can also pick a view directly, open the home window ("Open Afterglow") and start or stop full screen. Clicking the tray icon opens the tray flyout (with Open Afterglow); right-clicking it opens the menu. The home window's "How it works" panel lists the hotkeys and marks any that another app has taken.

With the real backend, these write `config.json` at the repo root: re-read, change only those keys, keep everything else (including keys we don't know), and replace the file atomically. The change shows at once; the backend's next `monitors` message (within about 3 s) confirms it. If `config.json` is not valid JSON it is left alone and the change is not saved.

If another app already uses one of these key combinations, it's skipped (logged) and the tray still works. On keyboard layouts where AltGr is used for typing, Ctrl+Alt combinations can clash with characters (for example Ctrl+Alt+Q is `@` on a German layout).

## Settings window

Opens from the tray ("Settings…"), Ctrl+Alt+S, or a view page calling `window.afterglow.openSettings()`. There is only one; asking again brings it to the front. It opens centered on the screen it was asked from (the view's screen, or the one under the mouse pointer), is a normal window, and closes with Esc.

Every control applies at once through `set_settings` (no Save button). "Saving…" turns into "✓ Saved" when the backend's next `settings` / `monitors` message shows the new value, or "Not saved" after 3 s if it doesn't (rejected value, or backend not connected; the control then shows the backend's value again). A side menu (Looks, Appearance, Glow, Lights, General) shows one page at a time and remembers the last one. (Appearance also holds the hover player bar's options, "Player bar - all screens": hide after Fast / Normal / Slow / Never, position Bottom / Top, size Normal / Compact; each view's quick panel has the same three under "Player bar".) The pages:

- **Looks:** a carousel of every look the app ships, Notifications included, with the one picked playing live, a note saying which screens show it, and a rail of looks under it. Below the rail, that look's own options: every key of its `viewoptions.json` list, the Bubbles header, background, place card and fonts, the lyric font, alignment and accent color as that look uses them, its lyric text size (`lyrics_text_scale_views`), and for Album the motion artwork switches. A screen's look is chosen on the home window, not here. An option the look never uses is shown grayed out, with the reason.
- **Appearance:** the lyric options for every screen: **font** (`lyrics_font`), **alignment** (`lyrics_align`; grayed out with a note when every screen shows a look that keeps its own layout), **accent color** ("Follow the album", or a fixed color from a picker or preset swatches; `accent_color`), the hover player bar's options, Lyrics timing (−2 to +2 seconds in 0.05 second steps), and switches for KPoe and NetEase.
- **Glow:** on/off, style (orbit, pulse, drift or ambient), **presets** Calm / Normal / Lively (one `set_settings` message with the three numbers below; the note under it says "Custom" when the numbers match none), and thickness, brightness and beat sensitivity.
- **Lights:** Philips Hue lights that follow the music (`settings/renderer/lightspage.mjs`, pure logic in `lights.mjs`). While this page is open the main process subscribes the feed to the `lights` topic (`settings/lights.js`: the subscribe message and the checked `lights_action` messages; it subscribes again after a reconnect and unsubscribes when the page, the window or the app closes). The page then follows the backend's `lights` message. No bridge paired: **Search for Hue Bridge**, the bridges found with **Pair**, and **Enter the bridge's address** (home network addresses only, checked on the page as well as in the main process). `press_button`: "Press the round button on top of your Hue Bridge" with a 30 s countdown and **Cancel** (sends `cancel`, which stops the wait and keeps any existing pairing; the page returns to its start screen at once). Paired: the bridge name and status with **Forget**, the rooms, zones and lights to use (tick boxes in `lights_targets`, each with **Identify**, which blinks it once), then Sync lights, Colors from (Album, Accent, Fixed with a picker), Brightness (10% to 100%), Fade speed and Dim when paused. Each error code has a plain sentence. If the backend never sends `lights` (an older one), the page says "Not available". Everything else goes through `set_settings` like the other pages; the pairing key never reaches the page.
- **General:** reduced motion, **quality** (`render_quality`), launch at Windows startup, **start in full screen when Afterglow opens** and **Keep running when I close the window** (these two are the app's own, saved by the main process: see "App preferences"), then the version with **Check for updates** and **Install updates automatically** (see "Updates").
- A status line at the bottom: backend connection, player, track, lyrics status.

Home and Settings use the shared room colors and controls described in [the design guide](../docs/design.md).

- **How it talks to the backend.** The page is a local file and the backend only accepts WebSocket connections from local http pages, so the main process relays: it forwards the feed's `settings`, `monitors`, `status` and `track` messages to the page over IPC, and sends the page's changes as `set_settings` on its own feed connection (after checking them again). The monitors the page shows include the app's own pending changes, so a hotkey change in mock mode (kept in memory) shows there too; a change made in the settings window replaces an earlier hotkey change for the same monitor.
- **Mock mode.** Changes go to the mock over `set_settings` (it keeps them in memory). The hotkeys still change views in memory only.
- **Launch at Windows startup** uses Electron's `app.setLoginItemSettings` (stored by Windows, not `config.json`). A packaged build registers its own exe. A development copy registers `electron.exe` plus this folder (what `npm start` runs), so it starts the real backend from this checkout; the window says so. Both add `--launched-at-login`, so a sign-in start stays in the tray; an entry registered by an earlier version (without the flag) is recognized and switched over the next time the settings window opens. Not available with the mock feed (shown disabled), so a test run never changes your startup apps.

### For view pages

View windows get a preload script that exposes only this (context isolation on, sandboxed):

```js
window.afterglow.isDesktopApp   // true (undefined in a normal browser)
window.afterglow.openSettings() // open or focus the settings window
window.afterglow.cycleView()    // next view on this page's own monitor (like Ctrl+Alt+<n>)
window.afterglow.exitFullScreen() // leave full screen, back to the home window
```

The main process accepts these only from its own view windows showing a page from the backend's origin.

The same preload adds Esc and the "Exit full screen" and "Settings" corner buttons to every view, so no view has to do anything. **A view that uses Esc for itself** keeps it if, when Esc goes down, it has an element with `aria-hidden="false"` or `data-afterglow-esc="open"` (what the album view's expanded cover has), or if it calls `preventDefault()` on that Esc keydown; then that press is the view's and the next one leaves full screen. The buttons sit in a closed shadow-DOM element `#afterglow-exit-host` at the top left; it hides when the page's `<html>` gets the `cursor-idle` class (`web/shared/cursor.js`).

## Updates

The installed app updates itself from this repo's GitHub releases (`lib/updates.js`; main.js wires it to the tray, the home window and Settings > General).

- **When:** 30 seconds after start, then every 4 hours, quietly. **Check for updates** (Settings > General, and "Check for updates…" in the tray menu, "Check for Updates…" in the Mac app menu) checks at once; from the tray a notification gives the answer.
- **Windows:** [electron-updater](https://www.electron.build/auto-update) reads `latest.yml` from the latest release (where to look comes from `resources\app-update.yml`, written by electron-builder from `build.win.publish` in package.json). With **Install updates automatically** on (the default, `auto_update` in "App preferences") a new version downloads in the background (the hash in `latest.yml` is checked), then the home window says "Afterglow x.y.z is ready to install" with **Restart now**, the tray menu gets "Restart to update to x.y.z", and Settings says it installs the next time Afterglow starts. That start runs the installer silently, before the backend (the installer stops the running copy), and only once the file's SHA-512 matches what the release publishes at that moment: a cache that was tampered with is not run, an offline start leaves the update for the next one, and a version whose install failed once is offered with **Restart now** instead of being tried on every launch. Restart now installs silently and starts Afterglow again. With the setting off it only says a version is available, with **Download update**.
- **Mac:** macOS's own updater (Squirrel.Mac) needs a paid Developer ID, so `lib/updates.js` installs updates itself (`macUpdateEngine`), with the same checks, setting, wording and **Restart now** as Windows. It reads `latest-mac.json` from the latest release, downloads `Afterglow-Mac.zip` (Apple Silicon) or `Afterglow-Mac-Intel.zip` to `~/Library/Caches/com.afterglow.desktop.update/`, refuses it unless its size and SHA-512 match, then unpacks it (`ditto`) and checks the bundle id, the version and the signature: when this copy is signed with the Afterglow certificate (release.yml, packaging/README.md "Mac signing certificate"), the update must be signed with the same one (`codesign -R` with this copy's designated requirement). On the next launch (after checking the saved zip against the release again), or on **Restart now**, a small shell script it writes there (`install.sh`, run detached) waits for Afterglow to exit, checks the signature again, moves the new copy next to the old one, swaps the two with renames, clears the quarantine flag, opens the new copy and removes the old one; if a step fails the old copy is put back and the failure is written to `failed` (that version then gets **Open download page**). Its log is `update.log` in the same folder. Because every release is signed with the same certificate, macOS keeps Afterglow's permissions (Automation for Music, audio capture) across updates.
- **Mac, download page only:** when the copy can't replace itself: run from the disk image, from App Translocation (opened from Downloads without moving it), or from a folder it can't write to (a standard user and an admin-owned Applications folder); and for a release without the Mac files, one signed differently, or (on an Intel Mac) one whose Intel build is still missing three hours after it was published (it is added after publishing; until then the Intel Mac just checks again later). It then offers **Open download page** and says why in Settings > General.
- **Afterglow Dev** (versions `X.Y.Z-dev.N`, from `develop`; packaging/README.md "Afterglow Dev") updates only from the `dev-build` prerelease, never from releases: on Windows electron-updater reads its `dev.yml`; on the Mac the same engine reads `dev-mac.json` and downloads `Afterglow-Dev-Mac.zip` (Apple Silicon) into `~/Library/Caches/com.afterglow.desktop.update-dev/`, and **Open download page** opens the `dev-build` page. The engine tells the two apart by the version. A Dev build whose files are being replaced by the next one, or that has no Mac files, is just checked again later.
- **Never:** in a development copy (`npm start`, `app.isPackaged` false; Settings shows the controls grayed out with "Updates are off in a development copy"), with the mock feed, or on Linux.
- **Errors** (offline, GitHub rate limits, a release without `latest.yml` yet) are logged (`updates:` / `updater:` lines) and never shown, except after **Check for updates**: "Couldn't check for updates". A failed background download is retried at the next check.
- Downloads go to `%LOCALAPPDATA%\afterglow-electron-updater\pending`, with `pending-install.json` one folder up saying to run it at the next start (`afterglow-dev-updater` for Afterglow Dev); uninstalling Afterglow on Windows removes that folder (`build/installer.nsh`), and the settings, caches and logs are left alone. On the Mac they go to `~/Library/Caches/com.afterglow.desktop.update` (`-dev` for Afterglow Dev), and there is no uninstaller: dragging Afterglow.app to the Bin leaves that folder behind, so delete it yourself if you want the downloads gone. The release side (`latest.yml`, the `.blockmap`, `latest-mac.json`, the zips, the fixed file names, the signing certificate) is in [../packaging/README.md](../packaging/README.md).

## Mac

Runs on a Mac from this folder (`npm install`, then `npm start`; the Python environment comes from `../run.sh`). What differs from Windows:

- **Full screen** is macOS "simple" full screen (`setSimpleFullScreen`): each lyric window covers its display, and the menu bar and Dock hide while Afterglow is in front. Native full screen is off for these windows, so nothing slides into a Space of its own.
- **The glow** windows get `enableLargerThanScreen`, otherwise macOS moves them below the menu bar (measured: 38 pt down, hanging off the bottom edge).
- **Menu bar icon** instead of the tray: a black ring drawn as a template image (macOS colors it for light and dark menu bars). A click opens the menu, as menu bar icons do.
- **App menu:** Afterglow (About, Settings… ⌘,, Hide, Quit ⌘Q), Edit, View (Open Afterglow, Start or Stop Full Screen), Window. A development copy's menu is titled "Electron".
- **Dock:** clicking the Dock icon opens the home window (unless full screen is on). The one-time "still running" notice is a macOS notification instead of a tray balloon.
- **Hotkeys** are the same keys, Control+Option (⌃⌥F, ⌃⌥S, ...), and the home window shows them with those symbols. Global shortcuts need no permission.
- **Open at login** (the settings window's name for it) only works for a packaged app: macOS login items take no arguments, so a development copy would start bare Electron, and the switch is shown disabled. A packaged app knows it was opened at login from `app.getLoginItemSettings().wasOpenedAtLogin`.
- **Apple Music permission:** the backend controls Music through AppleScript, so the first time macOS asks whether the app may control Music. macOS asks on behalf of the *responsible* app, the one the process belongs to: the packaged Afterglow, or for `npm start` the terminal you started it from (Terminal, iTerm, VS Code...). The development Electron.app itself can't be allowed: its Info.plist has no `NSAppleEventsUsageDescription`, so macOS refuses its Apple events without asking (error -1743, the backend logs "doesn't allow Afterglow to control Music"). So don't start a development copy with `open` / from Finder if you want Music read.
- **System audio** (the beat for the glow): the backend can't capture it on a Mac, so the app does and sends the samples to the backend's `/audio-in` WebSocket (README "Audio from the desktop app"). `audio/` is a hidden window that calls `getDisplayMedia`, answered with Electron's `audio: 'loopback'` (on macOS 14.2+ a Core Audio tap of everything the Mac plays; the music keeps playing normally; the window's own blank frame is the required video, so no Screen Recording permission). It exists only while the backend asks for audio (a song loaded and a view connected), and macOS shows its recording indicator only then. `lib/audiofeed.js` connects it to the backend.
  - **Permission:** "System Audio Recording", asked once per responsible app, which needs `NSAudioCaptureUsageDescription` in its Info.plist. Without the permission macOS doesn't fail the request: the audio track arrives already ended, the app reports `denied`, the backend's `status.audio` is `unavailable`, and the log says where to allow it (System Settings > Privacy & Security > Screen & System Audio Recording, "System Audio Recording Only").
  - **Packaged app:** captures in-process; Afterglow.app's Info.plist needs both `NSAudioCaptureUsageDescription` and `NSAppleEventsUsageDescription`.
  - **Development copy started from a terminal** (`npm start`): the terminal is responsible, and Terminal has no `NSAudioCaptureUsageDescription`, so macOS can't ask and gives no audio. So the app starts the capture alone as a second, windowless Electron app through Launch Services (`open -n -g -a Electron.app --args audio/helper.js ...`, `lib/audiohelper.js`), which is responsible for itself; the development Electron.app has the audio key, and macOS asks once whether "Electron" may record this computer's audio. The helper's log lines appear in this terminal prefixed `[audio helper]`; it quits within a second of the app. A development copy started by `open` or Finder captures in-process instead (but can't control Music, see above). `AFTERGLOW_AUDIO_CAPTURE=in-process|helper|off` overrides the choice.
  - **Measured** (MacBook, macOS 27.2, Electron 45.6, a streamed Apple Music song): 30 `audio` messages a second, level following the song between about 0.5 and 1.0, about 2 beats a second on hip-hop; the Pulse glow's brightness swinging 0.53 to 1.00 with 46 beat flares in 22 s. The loopback track is 48 kHz stereo (mixed to mono); the audio context's base latency is 5 ms, blocks are 512 samples (11 ms), and samples wait 16 ms on average (33 ms at most) for the backend's next 30 Hz analysis tick: about 25 ms from the speaker to the analysis on average. None of 734 ticks found no new samples.
- **Karaoke** in each look's gear panel controls one shared, session-only Apple Music switch on macOS 14.2 and later. The backend launches **Afterglow Karaoke.app** through Launch Services when requested, so the helper has its own System Audio Recording permission. If prompted, allow that helper. After a denial, open System Settings → Privacy & Security → Screen & System Audio Recording, allow **Afterglow Karaoke**, and toggle Karaoke again. The helper requires a local stereo route and a 44.1 or 48 kHz tap. Pausing releases the tap and leaves Karaoke waiting for playback.
  - The helper checks for signal with an unmuted preview and prepares the Apple Audio Unit and renderer before it opens a private `mutedWhenTapped` tap of Music alone. The socket heartbeat and native watchdog bound the time a failed backend or stalled renderer can hold that tap. The helper owns the mute for the lifetime of the tap and never adjusts the volume mixer. Toggle off to return to native playback. Quit and sleep turn Karaoke off.
  - The helper reports the Audio Unit's measured alignment plus the render queue estimate derived from Core Audio timestamps. The views shift the lyric lookup by that delay. The existing loopback continues to feed beat effects and lights, and the backend resets their analysis at handoff.
  - The standard Mac build places the native app in `Contents/Helpers` and signs it with the outer app. For a development copy, run `bash packaging/build-karaoke.sh arm64` (Intel uses `x64`) from the repo root before `npm start` in `electron`.

Not checked yet on a Mac: more than one display, the menu bar icon and the notification by eye, a packaged build (including the in-process audio capture from inside the asar archive).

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

The list only includes screens that are showing a view and are matched to a connected display, and is empty unless full screen is on. Listeners are called after the app has updated its own windows, only when the list actually changed.

## Files

```
main.js               app entry: home window, full screen, backend, feed, windows, hotkeys, tray, quit
displays.js           getEnabledDisplays() / onEnabledDisplaysChanged() for other modules
viewpreload.js        window.afterglow for view pages, Esc and the Exit full screen / Settings buttons
home/index.js         the home window: feed relay, app state, IPC
home/preload.js       bridge for the home page
home/renderer/        the home page (index.html, home.css, home.mjs, model.mjs = pure logic,
                      look.css = the look shared with the flyout, previews.mjs = view drawings,
                      picker.mjs = the look picker)
flyout/index.js       the tray flyout window (reuses HomeWindow's relay), placed by lib/flyout.js
flyout/preload.js     bridge for the flyout page
flyout/renderer/      the flyout page (index.html, flyout.css, flyout.mjs)
floating/index.js     the floating lyrics window: open/close, click-through, drag, resize, its settings
floating/preload.js   bridge for the floating lyrics page (web/views/floating/, served by the backend)
lib/floating.js       floating lyrics rules: its preferences, where it opens, per-monitor places (pure)
lib/appstate.js       home vs full screen rules: startup modes, transitions, Esc, close, hotkeys
lib/appprefs.js       the app's own preferences (config.json "desktop_app", or a temp file with the mock)
lib/updates.js        updates: when to check, download and install (electron-updater), the Mac check, the texts
lib/homebridge.js     the screens the home window draws, its message shapes
lib/flyout.js         where the tray flyout opens (pure)
settings/index.js     the settings window: feed relay, IPC, startup setting
settings/preload.js   bridge for the settings page
settings/lights.js    the Lights page's feed messages (subscribe, lights_action) and IPC channel names
settings/renderer/    the settings page (index.html, settings.css, settings.mjs, model.mjs = pure logic); lights.mjs and lightspage.mjs = the Lights page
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
lib/desktop.js        desktop lyrics (Windows): the windows behind the desktop icons, kept in place
lib/desktop-native.js the Windows calls desktop lyrics needs (user32, dwmapi, shell32 through koffi)
overlay/              the glow border windows (own README)
build/installer.nsh   installer step: removes the startup entry and a waiting update on uninstall (see ../packaging/)
lib/trayicon.js       tray icon drawn in code
test/                 unit tests (node --test)
```

## Tests

```powershell
cd electron
npm test
```

Covers monitor-to-display matching, view cycling, the layout rules, `config.json` editing, the in-memory (mock) mode, backend start/stop, the feed client, and the settings window's pure parts (setting validation, pending/saved logic, monitor diagram maths, labels, IPC message shapes, window placement, the startup command line), and the home window and full screen (startup modes incl. launch at sign-in, start/stop transitions, the Esc ordering run through the real view preload in a fake page, close behavior, the first-run flag, app preferences in `config.json`, the connection card's texts for every state), and updates (`test/updates.test.js`: development copies skipped, check timing, background download and install on the next start, the setting, quiet errors, the Mac release check, every message, the electron-updater settings, the build's publish settings). Manual check: run with the mock on port 8805, confirm one window per screen at exactly the screen's size, try each hotkey, then quit (and once, end the Electron process in Task Manager): in both cases no `python.exe` running `backend_guard.py` should be left and port 8805 should be free.

The glow border around each screen is documented in [overlay/README.md](overlay/README.md).
