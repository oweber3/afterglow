# Glow overlay

A glowing border around every screen that shows an Afterglow view, in the current album's colors. It brightens with the music, flares on each beat, cross-fades to the new colors when the song changes, and fades away after 5 seconds of pause.

## What it does

- **One window per enabled display** (`displays.getEnabledDisplays()`; follows `onEnabledDisplaysChanged`). Each is transparent, frameless, always on top (above the taskbar), ignores the mouse (`setIgnoreMouseEvents(true, {forward: true})`), is left out of the taskbar, and can never take focus (`focusable: false`, shown with `showInactive()`).
- **Look.** A 6 px border (4 to 8, configurable) drawn as a gradient of `track.palette` that runs continuously around the screen, with a soft glow fading inward. Three glow layers: a short halo, a wider bloom, and a widest flare layer that only lights up on beats. Corners are mitred, so the glow doesn't double up there.
- **Brightness** follows `audio.level`. The level is smoothed first (40 ms attack, 220 ms release), then a damped spring (stiffness 300, damping 20) follows it, so changes overshoot slightly and settle. The **beat flare** is a stiffer spring (stiffness 1400, damping 40) held at 1 for 80 ms after `beat: true`. It peaks about 70 ms after the beat at about 1.1, dips slightly below rest, and has settled about 250 ms after the beat, well before the next beat at 120 BPM. Beats less than 150 ms apart count as one.
- **No `audio` messages** (none at all, or none for 750 ms): a steady glow at a fixed brightness.
- **Reduced motion** (`settings.reduced_motion: true`, the OS "show animations" setting off, i.e. `prefers-reduced-motion`, or `AFTERGLOW_GLOW_MOTION=reduced`): steady glow, no flare, no overshoot. The color cross-fade and the pause fade still happen; they are plain opacity fades.
- **Track change:** the colors cross-fade over 800 ms. The same song with corrected colors (album art arriving late) also cross-fades.
- **Pause:** stays lit for 5 s, then fades out over 1.5 s, and fades back in over 0.6 s when playback resumes. Nothing playing (`track: null`) and a lost feed count as paused. Starting the app while paused shows nothing until playback starts.
- **Cost.** Paint happens once per palette. Each frame only changes the opacity of a few composited layers, so the GPU does the work. Updates are capped at 60 per second, even on 144/240 Hz screens. The frame loop stops completely when nothing moves: steady glow, reduced motion, or faded out. Measured on this PC (12 cores, three screens, mock feed with audio at 30 Hz): the three glow pages together use about 1 % of one core, and the whole app with the overlay about 0.4 to 0.8 % of the machine, against 0.2 to 0.6 % without it.

## Running it

Until `main.js` loads the overlay itself (see "Wiring into main.js"), use the dev launcher. It starts the whole app plus the glow. From `electron/`:

```powershell
$env:AFTERGLOW_MOCK = "1"; $env:AFTERGLOW_PORT = "8808"; npx electron overlay/launch.js
```

Quit with Ctrl+Alt+Q or the tray. The mock plays at once (audio at 30 Hz, a beat every 500 ms). Drive it with `POST http://127.0.0.1:8808/mock/control` (`{"track":1}` shows the cross-fade, `{"playing":false}` the pause fade).

| Setting | Meaning |
|---|---|
| `AFTERGLOW_GLOW_BORDER_PX=N` | Border width in px, 4 to 8 (default 6). A `glow_border_px` field in the `settings` message overrides it. |
| `AFTERGLOW_GLOW_MOTION=reduced` | Force reduced motion |
| `AFTERGLOW_GLOW_METRICS=1` | Launcher only: log CPU use every 2 s (glow pages, GPU, main process, total) |
| `AFTERGLOW_GLOW_CAPTURE=<dir>`, `AFTERGLOW_GLOW_CAPTURE_AT=ms,ms` | Launcher only: save PNGs of each glow window (over dark grey) |
| `AFTERGLOW_GLOW_CAPTURE_FLARE=1` | Launcher only: hold the beat flare at its peak for those captures |
| `AFTERGLOW_GLOW_TRACE=1` | Launcher only: write per-frame values (visibility, brightness, flare, cross-fade) to `<capture dir>/trace-<n>.json` just before `AFTERGLOW_QUIT_AFTER_MS` |
| `AFTERGLOW_GLOW_OFF=1` | Launcher only: don't start the overlay (CPU baseline) |

## Wiring into main.js

```js
const overlay = require('./overlay');
overlay.start();   // any time after require; waits for app ready and for the backend
overlay.stop();    // optional; it also cleans up on its own when the app quits
```

`start(options)` accepts `borderPx`, `reducedMotion`, `wsUrl` (defaults to `displays.getBackendInfo().wsUrl`) and `log`. On `before-quit` the glow windows close at once. The feed connection is closed on `will-quit`, after the backend has stopped, so the backend doesn't log errors from a socket closing while it shuts down.

## Over full-screen games

The glow only appears on screens that show an Afterglow view. A game can still end up in front of a view window.

- **Exclusive full screen** (older DirectX games with "Fullscreen" rather than "Borderless"/"Windowed fullscreen"): the game takes over that monitor and Windows draws no other window on it, always-on-top ones included. The glow is simply not visible there while the game runs and comes back when you leave the game. It never takes focus, so it can't knock the game out of full screen or minimize it. Other monitors keep glowing.
- **Borderless / windowed full screen** (most modern games, and DirectX 12/flip-model games, which Windows' "fullscreen optimizations" treat the same way): the game is an ordinary window. The glow is drawn on top of the game's edges, and clicks and keys still go to the game. Because another window overlaps the game, Windows can't hand the game the screen directly ("independent flip"). That can add a little latency and, on some setups, affect variable refresh rate. If that matters, turn that screen's view off (Ctrl+Alt+1/2/3 or the tray), which removes its glow too.
- The overlay is a normal window, not something injected into the game, so anti-cheat software has nothing to object to.

## Files

```
index.js            start() / stop(): feed (web/shared/client.js, in the main process) -> glow windows
manager.js          one transparent click-through window per enabled display
preload.js          bridge: feed messages in, "ready" out
launch.js           dev launcher: the app + the overlay, with optional diagnostics
renderer/index.html the glow page (strict CSP, no network access of its own)
renderer/overlay.css layers, gradient, masks
renderer/overlay.mjs messages -> model -> layer opacities, frame loop
renderer/glow.mjs   pure logic: smoothing, springs, flare, cross-fade, pause fade
test/               node --test: glow.test.mjs (logic), manager.test.js (windows, fake BrowserWindow)
```

The feed runs once in the main process instead of in each page. That way the page can load from `file://` (the backend refuses WebSocket connections from `file://` pages), all screens share one connection, and the page gets no network access at all.

## Tests

```powershell
cd electron
node --test "overlay/test/*.test.*"
```
