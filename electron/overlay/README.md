# Glow overlay

A glowing border around every screen that shows an Afterglow view, in the current album's colors. There are four styles:

- **orbit** (default): the border stays softly lit, and two comets of light (bright head, long fading tail) travel round the screen's edges and turn the corners, speeding up briefly on each beat.
- **pulse**: the whole glow breathes with the music (brighter and reaching further inward when it's loud) and kicks on each beat with a flare that rolls in from the edges.
- **drift**: one continuous glowing line 6 px in from the screen's edges with slightly rounded corners, uneven in thickness and brightness from summed waves that slowly morph while the whole pattern glides round the frame, surging and easing every ~2.6 s.
- **ambient**: an Ambilight-style glow where each edge of the screen takes the colors sampled from the matching side of the album cover, blended smoothly along each edge and around corners, with a slow edge shimmer and out-of-phase breathing.

In all four styles the colors cross-fade to the new album's colors when the song changes, and the glow fades away after 5 seconds of pause.

## What it does

- **One window per enabled display** (`displays.getEnabledDisplays()`; follows `onEnabledDisplaysChanged`). Each is transparent, frameless, always on top (above the taskbar), ignores the mouse (`setIgnoreMouseEvents(true)`, without `forward`, which made the pointer flicker between the arrow and the hand over the view underneath), is left out of the taskbar, and can never take focus (`focusable: false`, shown with `showInactive()`).
- **Border.** A 6 px line (4 to 8, configurable) drawn as a gradient of `track.palette` that runs continuously around the screen, with a soft glow fading inward. Glow layers: a short halo, a wider bloom, and a widest flare layer that only lights up on beats (pulse). Their depths are whole pixels, scale with the screen (3.4 %, 10 % and 17 % of its shorter side, at least 36, 100 and 160 px) and with the border width (× √(width / 6), so 4 px is a little tighter and 8 px reaches further). Nothing is ever painted further in than the flare layer, so the page is built as four edge bands (a top and a bottom as deep as that layer, a left and a right that wide and running the full height) and every layer is built inside the band it draws in; see [Cost](#cost). Nothing is ever painted further in than the flare layer, so the page is built as four edge bands (a top and a bottom as deep as that layer, a left and a right that wide and running the full height) and every layer is built inside the band it draws in; see [Cost](#cost).
- **Finish.**
  - *Colours.* The palette runs evenly along the perimeter (c0 → c1 → c2 → c0, each a third of the way round, measured along the edges rather than by angle, so long and short edges get the same pace), blended in OKLab, ending on the colour it started with (no seam). Each colour is made fit to glow on black: OKLab lightness kept between 0.64 and 0.79 (dark palette entries are lifted, near-whites pulled down so they stay coloured) with at least 0.12 chroma; greys stay grey. The inward glow uses a deeper, more saturated tone of the same colours (lightness 0.58 to 0.72, chroma at least 0.17), so pale palettes glow as colour rather than grey haze.
  - *Falloff.* The glow fades as (1 − t)^2.2 over the layer's depth (20 mask stops, denser near the edge): bright at the line, no visible steps, and zero slope at the inner end so it has no hard inner edge.
  - *Corners.* Each soft layer is four edge strips plus four corner squares. In a corner the fade is radial round the layer's inner corner point, so the glow turns the corner on quarter circles that meet the strips with the same value and slope: no crease, no dark notch, nothing drawn twice. The line's top and bottom run the full width and the sides fit between them, so the corners aren't doubled either.
- **Level and beats.** The audio level is smoothed (40 ms attack, 220 ms release), then a damped spring (stiffness 300, damping 20) follows it, so changes overshoot slightly and settle. The **beat flare** is a stiffer spring (stiffness 1400, damping 40) held for 80 ms after `beat: true`. It peaks about 70 ms after the beat (about 1.1 at default sensitivity), dips slightly below rest, and has settled about 250 ms after the beat. Beats less than 150 ms apart count as one. Every beat is drawn on every screen frame for 300 ms after it, then the page is back at its own update rate (20 a second; see [Cost](#cost)).

### Orbit

- Two comets, opposite each other (the second at 70 %). Each is a gradient bar slid along the edge strips with `translate`: a tail 20 % of the perimeter long that fades in from nothing (alpha (1 − t)² · (1 − 0.15 t), running c2 → c1 → c0 towards the head), the head (c0 with 22 % white mixed in, so it stays coloured), and a soft lead of about 1.2 % of the perimeter ahead of it. The comet's glow over the inward glow uses the same falloff as the border; in each corner it is a small canvas filled while a comet passes, running along the same quarter circles as the border's corner glow, so comets sweep round corners instead of being cut at a mitre. On the line itself the comet runs straight round the corner.
- **Constant speed along the perimeter, not constant angle.** The comet covers the same number of pixels per second on the long and the short edges. Base speed is one lap every 7 s.
- **Beat push.** A spring (stiffness 200, damping 18) adds to the speed for 90 ms after each beat. Speed rises to about 1.6× about 110 ms after the beat, eases back to normal within about 300 ms, and dips to about 0.95× before settling. It never goes below 0.3× or backwards. The same beat flare also brightens the comet. The every-frame burst ends 300 ms after the beat, while the push is still easing: the rest of it is drawn at the page's update rate, at the exact values for those times.
- **Comet brightness** follows the smoothed level. The border underneath stays softly lit.
- **No audio:** the comets orbit at base speed, steady brightness.

### Pulse

The level drives both the glow's intensity and its **reach** (how far it extends inward), and each beat kicks it. The numbers are layer opacities before `glow_brightness`; `pulseLayers()` in `web/shared/overlay/glow.mjs`.

- **Level.** The smoothed, spring-followed level is stretched so that 0.15 counts as quietest and 0.9 as fullest (a little spring overshoot past that is allowed, up to 1.15). From quiet to full: the border line goes 0.55 → 1, the short halo 0.2 → 0.95, and the wide bloom 0.03 → 0.65, so quiet passages show little more than the border and a short halo, loud choruses a glow reaching about 10 % of the screen height inward. With the mock's audio that is the halo moving between about 0.35 and 0.6 and the bloom between 0.13 and 0.32 between beats.
- **Beats** come in two parts. The flare (the stiff spring above: peak about 80 ms after the beat) lifts the border (+0.3) and the halo (+0.45). A second, softer wave (stiffness 600, damping 34, starting 40 ms after the beat and held for 110 ms) peaks about 155 ms after the beat at about 0.95 and has settled about 280 ms after it; it lights the widest flare layer (0.8) and, with the flare, the bloom (+0.35). The near layers peak first and the wide ones about 70 ms later, so each kick rolls inward from the edges and then settles. Measured over the mock (border 6, 2560x1440, a column away from the corners, 10 frames 50 ms apart): the glow's reach goes from about 85-95 px between beats to about 190 px at the kick and stays above 140 px for about 150 ms, and the glow 30 px in goes from about 45 to 150 (of 255) and back (before: reach 92 → 193 px for about 50 ms, 30 px in 38 → 95).
- `glow_beat_sensitivity` scales both beat parts (0 = no kicks); `glow_brightness` scales everything. Calm (0.6 / 0.3 / 5) gives a dim glow with small kicks, Lively (1 / 1 / 8) the full range with kicks about 1.4 times the default.
- Only layer opacities change per frame; the layers are painted once.

### Drift

- One continuous rounded-rectangle ribbon (`6` px inset from the edge, `14` px corner radius) whose thickness and opacity vary smoothly along its length from four summed spatial sine waves (`2, 3, 5, 7` cycles around the perimeter) with slow incommensurate phase drifts so the shape slowly evolves.
- Travels together around the edge with a smooth periodic surge rhythm (every `2.6` s) rather than bouncing or pulsing with the audio.
- Uses the same OKLab-normalized `track.palette` / `accent_color` colours (`vivid` for the core line, `glowTone` for the soft glow) with 800 ms cross-fades.
- `glow_beat_sensitivity` scales the travel speed and surge strength (Calm / Normal / Lively presets); `glow_border_px` (4..8) scales thickness; `glow_brightness` scales overall opacity.
- **One smooth field.** Every pixel near the edge gets two numbers: how far round the line it is and how far from it (`driftLocate` in `glow.mjs`; round each corner, inside a 40 px square, the position follows the angle so the colours and the thickness turn the corner without a crease). Its light follows from those alone (`driftShade`): the line itself, anti-aliased to one device pixel, its middle running towards white where it is brightest, and a glow round it (a close Gaussian halo plus a longer, fainter tail) that has faded out before the strips end. Colours come from a 256-step table round the palette, blended between steps; the output is dithered so the long falloff shows no 8-bit bands.
- **Drawn by the GPU.** Four slim edge `<canvas>` strips (`32` px deep, leaving the interior of the screen transparent), each with a small WebGL shader that evaluates the field per pixel at the screen's own resolution (up to 2x). The main thread sets a few numbers per frame (about 0.2 ms an update, against about 1 ms for the old 2D-canvas drift, which drew a polygon at quarter resolution and scaled it up: its glow came out in visible blocks). Drift is all motion, so while it moves it updates up to 60 times a second instead of 20 (`DRIFT.outRate`, `frameRate` in `glow.mjs`); `?rate=` still overrides. The WebGL contexts are only made the first time drift shows, and a lost context is rebuilt when the GPU comes back.
- **Without WebGL** (or a software one, or `?drift=cpu`): the same formulas on the CPU, at a third of the resolution (the compositor scales it up smoothly), at the usual 20 updates a second; about 2.5 ms an update on a 2560 x 1440 screen. `?drift=gpu` forces WebGL even when it is software. A strip whose shader will not build (or will not rebuild after a lost GPU) switches to this copy on a fresh canvas. `electron/overlay/test/drift.test.mjs` checks the reference (`glow.mjs`: no jumps along the edges or round the corners, no steps in the glow); `tests/test_drift_browser.mjs` draws the page in headless Chromium and holds both the shader and the CPU copy to it, pixel by pixel, light and colour (it skips where the visual tests' Playwright is not installed).

### Ambient

- **Side-matched colors.** Reads `track.palette_sides` (`top`, `right`, `bottom`, `left`, ordered clockwise around the screen) and lays those samples along each matching screen edge, blended smoothly in OKLab along the edges and across the corners (`ambientRingStops()` in `web/shared/overlay/glow.mjs`). Missing or invalid `palette_sides`, or a fixed `accent_color`, falls back to the 3-color `track.palette` / accent laid around the ring.
- **Gentle motion.** Each edge stays pinned to its cover side while an oversized pre-painted gradient strip (`ambientEdgeStops()`, padded `[21 %, 79 %]` inside a `128 %` strip so endpoints match the corners) glides `±12 %` along its edge via CSS `translate3d` (`22–29 s` cycles, out of phase per edge), while soft pools of light sweep smoothly across each edge (`17–23 s` per pass, distinct speeds and directions per edge) and `halo`/`bloom` breathe out of phase per edge (`6.9–9.1 s`, `0.56–1.0`) — all modulated smoothly via `mix-blend-mode: multiply` over a taper mask that fades cleanly to the shared corner brightness (`0.78`) at both ends so corners stay seamless. Smoothed audio `level` nudges `halo` and `bloom` gently up when loud (`ambientLayers(out)`), with zero beat flashes.
- **Low cost.** Painted once per palette/size inside the four edge bands (`core`, `halo`, `bloom`; no `flare`). Edge drift and breathing run purely on the compositor via CSS `@keyframes`, so the JS frame loop sleeps completely when audio is absent or steady (and under reduced motion, which disables the CSS animations for the still look).

### All styles

- **No `audio` messages** (none at all, or none for 750 ms): steady brightness.
- **Reduced motion** (`settings.reduced_motion: true`, the OS "show animations" setting off, i.e. `prefers-reduced-motion`, or `AFTERGLOW_GLOW_MOTION=reduced`): a steady glow in any style (ambient stays ambient). No comets, no flare, no overshoot. The color cross-fade and the pause fade still happen; they are plain opacity fades.
- **Switching style** while shown cross-fades over 700 ms (the comets fade out while the pulse glow fades in, and the reverse). Before anything is on screen, the new style applies at once.
- **Track change:** the colors cross-fade over 800 ms. The same song with corrected colors (album art arriving late) also cross-fades.
- **Pause:** stays lit for 5 s, then fades out over 1.5 s, and fades back in over 0.6 s when playback resumes. Nothing playing (`track: null`), a lost feed and `glow_enabled: false` all fade it out. Starting the app while paused shows nothing until playback starts.

## Settings

Read from the backend's `settings` message when present. Missing or invalid values fall back to the default.

| Field | Values | Default |
|---|---|---|
| `glow_style` | `"orbit"`, `"pulse"`, `"drift"`, or `"ambient"` | `"orbit"` (or `AFTERGLOW_GLOW_STYLE` / `--glow-style`) |
| `glow_enabled` | bool | `true` |
| `glow_brightness` | 0..1, multiplies the whole glow | `1` |
| `glow_beat_sensitivity` | 0..1. Scales the beat flare (pulse), push and comet flash (orbit); 0 = ignore beats | `0.7` (the strength described above) |
| `glow_border_px` | 4..8 | `6` (or `AFTERGLOW_GLOW_BORDER_PX`) |
| `reduced_motion` | bool | `false` |
| `accent_color` | `"album"` or a fixed `"#rrggbb"`. A fixed colour replaces the album's palette with `paletteFromAccent(color)` (copied from `web/shared/prefs.js`, kept in step by `test/accent.test.mjs`), cross-fading over 800 ms like a track change; "album" fades back | `"album"` |

## Cost

Only the border is ever painted, so the page is built as four edge bands (`web/shared/overlay/index.html`): a top and a bottom band as deep as the deepest glow layer (flare), and a left and a right of that width running the full height. Every layer is built inside the band it draws in, and each layer's box is only as deep as its own layer, so nothing composited is bigger than the strip it lights up. A layer that covers the whole screen but paints only the border still costs the GPU its whole area every frame; that, not the window blending, was the glow's cost (macOS WindowServer CPU did not move with the glow on or off).

The whole glow's fade stays a single opacity over everything (`#glow`): the layers overlap, so fading each of them on its own would brighten every seam. It is a group, and needs an offscreen surface, only while the glow fades in or out or while `glow_brightness` is below 1; fully shown at the default brightness it costs nothing. Both palettes are drawn plainly while only one of them is on screen, and `plus-lighter` (a layer of its own per band) is switched on only for the 800 ms colour cross-fade, where the two palettes would otherwise dip.

Paint happens once per palette and screen size (drift excepted: see [Drift](#drift)). Each frame changes only layer opacity and, in orbit, the `translate` of the comet sprites, plus a small corner canvas (about 62 x 62 px, shown at twice the size) filled while a comet passes that corner; everything else is the GPU's work. Strips and corners with no comet on them are hidden. Updates are capped at 20 a second (`OUT_RATE`; `?rate=5..60` on the page changes it, to compare on one machine), even on 144/240 Hz screens: the beat and the palette move far slower than the screen refreshes, and every spring is solved exactly, so one update 50 ms after another draws the same curve as three 16.7 ms ones. A beat is the exception — for 300 ms after it the page takes every screen frame, so its flare and its wave are the ones the screen's own rate shows — and after that the cap is back: what orbit's push still has to ease is drawn 20 times a second, from the exact values the burst left. The frame loop stops completely when nothing moves: ambient when no audio is used or audio is steady (its edge drift, traveling pools, and breathing run in CSS on the compositor), pulse with a steady glow, reduced motion, or faded out. Orbit always moves while shown.

Layer area per frame is what decides the GPU cost. One glow page on a 1920 x 1243 point screen at 2x (3840 x 2486 device px, 9.55 Mpx per full screen), Chromium's compositor layer tree, one palette on screen (a colour cross-fade adds the second palette's layers for 800 ms), counted without the browser's own layers and without the full-screen `#glow` fade container, which paints nothing:

| glow_style | before: full-screen layers of the glow's | before: layer area | after: full-screen | after: layer area |
|---|---|---|---|---|
| orbit | 7 | 60.2 Mpx (6.3x the screen) | 1 (paints nothing) | 14.3 Mpx (1.5x) |
| pulse | 6 | 47.7 Mpx (5.0x) | 1 (paints nothing) | 13.4 Mpx (1.4x) |
| drift | 2 | 10.3 Mpx (1.1x) | 1 (paints nothing) | 4.5 Mpx (0.5x) |

At the widest border (`glow_border_px` 8) the glow's layer area is 16.7 Mpx (orbit), 15.6 (pulse) and 5.1 (drift); at 4 it is 11.6, 11.0 and 3.8. The layers are more numerous (33 small ones instead of 16 in orbit) but each is only the strip it draws.

What that does to the cost, measured in headless Chromium 159 on this PC (1920 x 1243 points at 2x, the glow page with a stand-in for the preload and a mock feed at 30 Hz with a beat every 500 ms, 3 runs of 6 s, median; software compositing, so CPU stands in for the GPU's per-pixel work; compare before with before and after with after):

| glow_style | before: compositor frames/s | before: CPU, whole browser | after: frames/s | after: CPU, whole browser | CPU per frame |
|---|---|---|---|---|---|
| orbit | 18.0 | 102.9 % of one core | 60.0 | 49.2 % | 57.2 -> 8.2 ms |
| pulse | 31.2 | 118.9 % | 58.4 | 44.4 % | 38.1 -> 7.6 ms |
| drift | 59.9 | 44.7 % | 60.1 | 43.6 % | 7.5 -> 7.3 ms |
| ambient | – (not measured) | – | – | – | 0 ms JS when steady (frame loop sleeps; CSS compositor `translate3d` edge drift + traveling pools + breathing across 3 band layers: core, halo, bloom) |

Both columns were measured before the update rate was capped, so their frames/s is the screen's: one glow frame per screen frame. A page writes 20 a second now, and every screen frame for 300 ms after a beat.

(The GPU process alone: orbit 100.6 % -> 40.1 %, pulse 99.4 % -> 17.7 %, drift 8.8 % -> 6.8 %. The main thread's own per-frame work barely changed: 0.88 -> 0.66 ms per frame in orbit. Drift hardly moves: its cost is its four canvas strips, one paint per frame, which the bands leave alone.)

Before and after screenshots of the page alone (transparent, over mid grey and over black; every style, borders 4/6/8, brightness 1.0 and 0.6, steady, mid colour cross-fade, mid pause-fade, mid style cross-fade, reduced motion) differ by at most 6/255 in the steady and cross-fade looks, 24 of 96 pairs bit for bit identical (all of drift's), and the largest difference anywhere is 25/255 on 0.04 % of the pixels of a mid style cross-fade: 8-bit rounding in the compositing path, with no change of shape, position or colour of the glow.

Measured earlier on this PC (12 cores, three screens), for reference:

| | glow pages | whole app | share of the machine |
|---|---|---|---|
| no overlay | – | 3–7 % | 0.2–0.6 % |
| pulse | 0.9 % | 5–9 % | 0.4–0.75 % |
| orbit | 1.2–1.3 % | 6–10 % | 0.5–0.8 % |
| reduced motion | 0.1 % | 3–5 % | 0.2–0.4 % |

And after the glow-polish changes (`tests/perf`, `npm run app`, orbit, three screens, 60 s; % of one core, process CPU time):

| | each glow page: main thread busy | its renderer process | private MB | GPU process (whole app) |
|---|---|---|---|---|
| before | 1.6 % | 4.6 % | 42–46 | 48.8 % |
| after | 2.0–2.2 % | 5.1–5.3 % | 43–45 | 43.9 % |

The GPU process gained most there: the comet glow no longer masks moving sprites (an offscreen pass per strip per frame) and empty strips are hidden. The page itself does a little more per frame: the corner canvases are filled pixel by pixel (at half resolution, into a reused buffer) while a comet passes. An earlier try that restyled a CSS gradient per frame for the corners grew each page to about 100 MB, so don't do that.

## Running it

`main.js` starts the overlay. To try options and diagnostics, use the dev launcher. It runs the whole app, with the overlay started using the launcher's options. From `electron/`:

```powershell
$env:AFTERGLOW_MOCK = "1"; $env:AFTERGLOW_PORT = "8808"; npx electron overlay/launch.js --glow-style pulse
```

Quit with Ctrl+Alt+Q or the tray. The mock plays at once (audio at 30 Hz, a beat every 500 ms). Drive it with `POST http://127.0.0.1:8808/mock/control` (`{"track":1}` shows the color cross-fade, `{"playing":false}` the pause fade).

| Setting | Meaning |
|---|---|
| `AFTERGLOW_GLOW_STYLE=orbit\|pulse\|drift\|ambient` | Default style (also `start({style})`, launcher `--glow-style`) |
| `AFTERGLOW_GLOW_BORDER_PX=N` | Border width in px, 4 to 8 (default 6) |
| `AFTERGLOW_GLOW_MOTION=reduced` | Force reduced motion |
| `AFTERGLOW_GLOW_SWITCH=ms:style,...` | Launcher only: switch style live at these times, as a settings change would |
| `AFTERGLOW_GLOW_METRICS=1` | Launcher only: log CPU use every 2 s (glow pages, GPU, main process, total) |
| `AFTERGLOW_GLOW_CAPTURE=<dir>`, `AFTERGLOW_GLOW_CAPTURE_AT=ms,ms` | Launcher only: save PNGs of each glow window (over dark grey) |
| `AFTERGLOW_GLOW_CAPTURE_FLARE=1` | Launcher only: hold the beat flare at its peak for those captures |
| `AFTERGLOW_GLOW_CAPTURE_CORNER=px` | Launcher only: put the first comet's head this far past the top-right corner before each capture |
| `AFTERGLOW_GLOW_TRACE=1` | Launcher only: write per-frame values (time, visibility, brightness, flare, wave, color cross-fade, beat, style weight, comet position, speed) to `<capture dir>/trace-<n>.json` just before `AFTERGLOW_QUIT_AFTER_MS` |
| `AFTERGLOW_GLOW_CAPTURE_OVER=view` | Launcher only: composite each capture over the view window on the same screen instead of dark grey |
| `AFTERGLOW_GLOW_CAPTURE_SEQ=n:ms` | Launcher only: at each capture time take n crops ms apart (crop `AFTERGLOW_GLOW_CAPTURE_RECT=x,y,w,h`, default `0,0,640,400`), each logged with the brightness, flare and time since the beat |
| `AFTERGLOW_GLOW_SET=<json>` | Launcher only, mock only: send these settings once (`set_settings`), e.g. `{"glow_style":"pulse","glow_border_px":8}` |
| `AFTERGLOW_GLOW_OFF=1` | Launcher only: don't start the overlay (CPU baseline) |

## API

```js
const overlay = require('./overlay');
overlay.start();   // any time after require; waits for app ready and for the backend
overlay.stop();    // optional; it also cleans up on its own when the app quits
```

`start(options)` accepts `borderPx`, `style`, `reducedMotion`, `wsUrl` (defaults to `displays.getBackendInfo().wsUrl`) and `log`. Only the first call counts. On `before-quit` the glow windows close at once. The feed connection is closed on `will-quit`, after the backend has stopped.

## Over full-screen games

The glow only appears on screens that show an Afterglow view. A game can still end up in front of a view window.

- **Exclusive full screen** (older DirectX games with "Fullscreen" rather than "Borderless"/"Windowed fullscreen"): the game takes over that monitor and Windows draws no other window on it, always-on-top ones included. The glow is simply not visible there while the game runs and comes back when you leave the game. It never takes focus, so it can't knock the game out of full screen or minimize it. Other monitors keep glowing.
- **Borderless / windowed full screen** (most modern games, and DirectX 12/flip-model games, which Windows' "fullscreen optimizations" treat the same way): the game is an ordinary window. The glow is drawn on top of the game's edges, and clicks and keys still go to the game. Because another window overlaps the game, Windows can't hand the game the screen directly ("independent flip"). That can add a little latency and, on some setups, affect variable refresh rate. If that matters, set `glow_enabled` to false or turn that screen's view off (Ctrl+Alt+1/2/3 or the tray).
- The overlay is a normal window, not something injected into the game, so anti-cheat software has nothing to object to.

## Files

```
index.js             start() / stop(): feed (web/shared/client.js, in the main process) -> glow windows
manager.js           one transparent click-through window per enabled display
preload.js           bridge: feed messages in, "ready" out
launch.js            dev launcher: the app + the overlay, with options and diagnostics
web/shared/overlay/index.html  the glow page (strict CSP, no network access of its own)
web/shared/overlay/overlay.css edge bands, layers, strips and corners, masks, comet sprites
web/shared/overlay/overlay.mjs messages and settings -> model -> layer opacities and comet positions, frame loop,
                     drift's WebGL shader (and its CPU fallback)
web/shared/overlay/glow.mjs    pure logic: smoothing, springs, flare, beat wave and pulse layers, beat push,
                     perimeter positions, colours (OKLab), ring stops, falloff, comet profile, depths,
                     style and color cross-fades, pause fade, drift's field (driftLocate, driftShade)
test/                node --test: glow.test.mjs (logic), frameloop.test.mjs (the update rate, the 300 ms burst every
                     beat takes, frameLook keys), accent.test.mjs (accent copy matches web/shared/prefs.js),
                     bands.test.mjs (the four edge bands and every piece inside its band), drift.test.mjs (drift's field and
                     shader), manager.test.js (windows, fake BrowserWindow)
```

The desktop overlays share the main process's feed so their local pages need no network access. Lock screen mode embeds the same page in Bubbles, supplies messages from the lyrics feed, and draws the glow with the lyrics in each captured frame.

## Tests

```powershell
cd electron
npm test     # includes overlay/test
```
