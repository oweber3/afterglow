# Afterglow

Synced lyrics for Apple Music, on every screen. Afterglow follows the song you're playing and fills your displays with its lyrics, the album art and a soft glow around the edges. Free, with no account, no ads and no admin rights.

**[Download the latest release](https://github.com/oweber3/afterglow/releases/latest)**: [`Afterglow-Setup.exe`](https://github.com/oweber3/afterglow/releases/latest/download/Afterglow-Setup.exe) for Windows 11, [`Afterglow-Mac.dmg`](https://github.com/oweber3/afterglow/releases/latest/download/Afterglow-Mac.dmg) for a Mac with Apple silicon, [`Afterglow-Mac-Intel.dmg`](https://github.com/oweber3/afterglow/releases/latest/download/Afterglow-Mac-Intel.dmg) for an Intel Mac. Website: <https://oweber3.github.io/afterglow/>.

## What it does

- **Fifteen looks.** Kinetic, Bubbles, Constellation, Ribbon, Neon, Cascade, Lens, Aura, Glass, Liquid, Map, Eclipse, Vinyl, Notifications and Album. Each has its own options, set in Settings (which shows every look playing live) or in a small panel on the screen itself.
- **Lyrics in time.** Word by word when the song has word timing, line by line otherwise. They stay in step after a skip, a late start or waking your PC. Explicit songs get the uncensored lyrics. Duets and backing vocals show in Bubbles. If one song runs early or late, nudge it 0.1 s at a time (Ctrl+Alt+, and Ctrl+Alt+.) and Afterglow remembers it for that song.
- **Every screen.** One full-screen window per display, each with its own look. Start or stop with Ctrl+Alt+F (Ctrl+Option+F on a Mac). Floating lyrics (Ctrl+Alt+L) is a small see-through window that stays on top while you work.
- **Real album art, live when available.** Use the cover as any look's background and drag it to frame it. Where Apple Music has motion artwork, it moves. Songs with no cover in the player get one from Apple's catalog.
- **A glow around each screen.** Orbit, Pulse, Drift or Ambient, in Calm, Normal or Lively, following the beat.
- **A player bar.** Move the mouse and a glass bar appears: play, pause, skip, seek, shuffle, repeat, volume and a button for the next look. Choose where it sits, how big it is and when it hides.
- **Sing along.** Turn on **Show full line** in a look's gear menu to read the whole line in gray, with each word lighting up as it's sung.
- **Karaoke on a Mac.** Open a look's gear menu and turn on **Karaoke** to lower the singer in Apple Music. You can set how loud the singer stays, from 0 (removed as much as possible, the default) to 100 (the normal song), while the music plays. Afterglow remembers that level. The switch itself starts off each time you open Afterglow. Karaoke needs macOS 14.2 or later and Apple's built-in voice isolation.
- **Lights that follow the album colors and the beat.** Philips Hue lights, Govee lamps (over your home network, no account) and Bluetooth LED strips take the cover's colors, each color on its share of your lights, and can pulse on the beat with the screen's glow. Off until you set it up: see [Lights](#lights-philips-hue-govee-and-bluetooth-strips).
- **Apple Music and other players.** On Windows it follows Apple Music for Windows; other players that show up in Windows' media controls work as a fallback, though the timing is tuned for Apple Music. On a Mac it follows the Music app.
- **Out of the way.** It lives in the tray or menu bar, can start with your computer, and updates itself.

Afterglow checks KPoe (LyricsPlus) and NetEase Cloud Music by default, then AMLL TTML DB and LRCLIB. You can turn KPoe and NetEase off separately in Settings → Appearance. The Album look works for every song.

## Requirements

- Windows 11, or macOS 13 or later (the glow follows the beat on macOS 14.2 or later)
- Apple Music (or, on Windows, another player that shows up in Windows' media controls)

To run from a repo checkout (development) you also need Python 3.12 or newer (`py -3.12` must work) and, for the desktop app, Node 24. The installed app needs neither: Python and the backend are bundled (see [Install](#install)).

No admin rights, accounts, API keys or paid services.

## First run

Afterglow isn't code-signed, so your computer warns you once. Only continue with a copy from the releases page.

- **Windows:** open the setup file. When "Windows protected your PC" appears, click **More info**, then **Run anyway**.
- **Mac:** open the disk image and drag Afterglow to Applications. Open it, then close the warning. In System Settings > Privacy & Security, scroll down and click **Open Anyway**. When asked whether Afterglow may control Music, click **Allow**. Optionally allow System Audio Recording so the glow follows the beat.

First-time setup explains how Afterglow follows Apple Music and lets you preview a look with sample lyrics. You can get started without playing a song.

## Install

Afterglow can be installed like a normal Windows app from a single setup file. The installed app needs no Python or Node: the backend is bundled.

**Download** `Afterglow-Setup.exe` from the [latest release](https://github.com/oweber3/afterglow/releases/latest) (Mac: `Afterglow-Mac.dmg`, or `Afterglow-Mac-Intel.dmg` on an Intel Mac; on a Mac, see [First run](#first-run)), or build it yourself:

**Build the setup file** (on a PC with Python 3.12 and Node 24; the first build downloads its tools; after that a build takes about a minute):

```powershell
.\packaging\build.ps1
```

It writes `packaging\out\Afterglow-Setup-<version>.exe` (about 135 MB; about 380 MB once installed). See [packaging/README.md](packaging/README.md) for what it does and how to test a build.

**Install:** double-click the setup file. It installs for your Windows account only (no admin rights) into `%LOCALAPPDATA%\Programs\Afterglow`, adds Afterglow to the Start menu and the desktop, and opens it. The setup file is not code-signed, so Windows shows **"Windows protected your PC"** (SmartScreen) the first time: click **More info**, then **Run anyway**. Do that only for a setup file you built yourself or got from someone you trust.

- **Your settings** are in `%APPDATA%\Afterglow\config.json` (the installed app never uses the repo's `config.json`), lyric and artwork caches in `%LOCALAPPDATA%\Afterglow`, and the backend's log in `%LOCALAPPDATA%\Afterglow\logs` (`~/Library/Logs/Afterglow` on a Mac). Updating or uninstalling keeps all of them; delete those folders by hand to remove them.
- **Updates:** the installed app checks GitHub for a new release shortly after it starts and every few hours and downloads it in the background; the new version is installed the next time Afterglow starts (or at once with **Restart now** in the Afterglow window). Settings → General shows the version, has **Check for updates**, and **Install updates automatically** (on by default; off: it only tells you, and downloads when you click). Your settings are kept. On a Mac it also installs updates itself and keeps its permissions; a copy run straight from the disk image or a read-only folder points you to the download page instead. Copies run with `npm start` never update. Users of 0.1.0 need to install a newer version by hand once.
- **What's new:** the first time Afterglow opens after an update, the Afterglow window shows a short summary of what changed since the version you last saw, with **See everything that changed** for the full list on GitHub. It's always there under (?) → **What's new**, and in the tray menu. What each part of the version number means: [docs/VERSIONING.md](docs/VERSIONING.md).
- **Launch at Windows startup** (in Settings) registers the installed `Afterglow.exe`; uninstalling removes that entry.
- **Uninstall:** Windows Settings → Apps → Installed apps → Afterglow → Uninstall. It removes the app, its shortcuts and the startup entry, and with them any update Afterglow had already downloaded and was waiting to install. Your settings, caches and log stay behind: delete `%APPDATA%\Afterglow` and `%LOCALAPPDATA%\Afterglow` by hand to remove them. On a Mac, dragging Afterglow to the Trash leaves any pending update in `~/Library/Caches/com.afterglow.desktop.update`.
- Run either the installed app or a development copy (`npm start`), not both: both use port 8765 by default.

## Setup and run

```powershell
.\run.ps1 -Open
```

The first run creates a Python environment in `.venv` and installs dependencies. After that it starts the server at <http://127.0.0.1:8765/> and opens the test page.

- `.\run.ps1`: start without opening a browser
- `.\run.ps1 -Verbose`: also log every timing sample
- Stop with `Ctrl+C`

Manual equivalent:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m afterglow --open
```

### Desktop app

The desktop app starts the lyrics service for you. On the first run, choose a starting look and your startup preferences. You can **Skip setup** and come back through **How it works → Run the first-time setup again**.

On **Home**, pick a screen and choose a look. Star a look to save it under **Favorites**. With the gallery focused, use the arrow keys to choose a look or **Home** and **End** to jump to the first and last choices. The same keys work in setup and the Windows tray panel. In the tray, moving to **Off** leaves lyrics running until you press **Enter** or **Space**.

Choose **Show lyrics** or press **Ctrl+Alt+F** to start full screen. Press **Esc** on a lyric screen to return, or move the mouse and choose **Exit full screen** in the top left. **Floating lyrics** (**Ctrl+Alt+L**) stays above your other windows. **Ctrl+Alt+T** switches click-through on and off.

By default, closing Home leaves Afterglow running in the tray or menu bar. Turn off **Keep running when I close the window** in Settings to quit on close. A development copy started with `npm start` against the real backend defaults to full screen after setup until you change that preference. The installed app and the mock default to Home. Development requires Node 24 and the Python environment above.

```powershell
cd electron
npm install
npm start
```

See [electron/README.md](electron/README.md) for hotkeys, the tray, the settings window and options. The glow border is described in [electron/overlay/README.md](electron/overlay/README.md).

### Running against the mock

`mock/feed.py` speaks the same message format with made-up songs, so views can be developed without Apple Music. See [mock/README.md](mock/README.md).

## Lights (Philips Hue, Govee and Bluetooth strips)

Afterglow can fade Philips Hue color lights to the song's album colors, the app's accent color, or a fixed color. Sync starts off. In **Settings → Lights**, search for your Hue Bridge or enter its LAN address, then press the round button on the bridge when prompted. Select the rooms, zones or lights you want to sync, use **Identify** to see which lights a target controls, then turn **Sync lights** on.

Pairing and light control run on your home network. Search checks the LAN first and queries Philips Hue's public discovery directory only if it finds no local bridge. There is no Hue account to sign in to.

Govee lights use Govee's official LAN API, with no account or key. In the Govee Home app, open the light's settings and switch on **LAN Control**. Then press **Scan** under **Govee** in **Settings → Lights** and switch on **Follow the music** for each light. A Govee light shows one color at a time and changes at most about twice a second (ten times while it follows the beat). Govee lights can't fade, so the fade speed applies to Hue only. Afterglow remembers the lights it found and looks for a light again if its address changes. Real-lamp checks: [docs/GOVEE_TESTING.md](docs/GOVEE_TESTING.md).

Bluetooth LED strips work without an account or hub: Afterglow talks to the strip over Bluetooth, the way its phone app does. It knows the three controllers most no-name and store-brand strips use: ELK-BLEDOM/MELK (apps such as Lotus Lantern, duoCo Strip, Lotus Lamp X), Triones (HappyLighting, Triones, LED BLE) and BJ_LED (MohuanLED). Close the strip's app on your phone first (a strip takes one connection at a time and hides while it has one), press **Scan** under **Bluetooth strips** and switch on **Follow the music** for your strip. Neighbors' strips turn up too, often with the same name, so each row says how close the strip is and how its ID ends. A strip that answers to none of the three is listed as one Afterglow can't control yet. The strip shows one color at a time, up to about five changes a second (more while it follows the beat), and can't fade. Strips can't report their own state, so when sync stops a strip keeps its last color (or switches off, if you chose that in its options); Afterglow lets go of it so its phone app can connect again. Afterglow converts the screen's colors for the LEDs, so mid-tones such as orange and amber don't come out washed-out or yellow.

**A strip's options.** Under each strip, **Options** opens: **Name** (your own name for it), **Identify** (the strip shows red, then green, then blue), **Colors** (if Identify showed the wrong colors, swap green and blue or red and green: cheap strips often have two wires swapped), **Match colors** (the strip turns white and two sliders, **Warmth** and **Tint**, adjust it until it matches the white square on the page, which sits on your screen), **When sync stops** (keep its color, or turn off) and **Forget** (takes it off the list until the next scan). The options are saved with the strip in `config.json`. On a Mac, macOS asks for Bluetooth permission the first time. Current Monster Smart Lighting strips are Wi-Fi devices and are not supported yet; Monster strips that pair with a Bluetooth-only app may work if they use one of these controllers. Real-strip checks: [docs/BLUETOOTH_TESTING.md](docs/BLUETOOTH_TESTING.md).

**Album colors.** With **Colors from: Album**, the lights take the cover's own colors, each on its share of your lights. A mostly blue cover with a red title gives mostly blue lights and one red one, and lights next to each other get different colors when there are enough of them. Hue and Govee lights and Bluetooth strips count as one room. Pale colors get a little more saturation, because LEDs show pale colors as washed-out white. Greys and whites become white light, warmer or cooler to match the gray. A dark cover dims the lights instead of being lifted to full brightness, but they never go dark.

**Follow the beat.** **Pulse** makes the lights flash on every beat, together with the screen's glow, and glow back down before the next one (Hue lights fade; Govee and Bluetooth lights step down a few times a beat). Loud parts flash deeper, and in loud parts the first beat of every bar flashes the cover's next color. **Color shift** moves the colors one light along every bar (four beats). Both get brighter in the loud parts of the song. The lights and the screens use the same beat clock (`afterglow/rhythm.py`), which works out the song's tempo (helped by the tempo Deezer lists for the song, see [`audio`](#audio-server--client)) and sends each command early, so the lights land on the beat instead of after it. A Hue Bridge takes about ten commands a second, so with more Hue lights than that allows, they take turns. Until the beat clock has found the tempo (a song's first seconds, a loose beat), Pulse flashes on the kicks it hears; with no kicks either (a quiet intro, a breakdown) the lights breathe with how loud the song is. Color shift moves every 8 seconds when there is no steady beat. Beat effects stop while paused, with **Reduce Motion** on, or when `audio_enabled` is `false`. Above about 166 beats a minute the lights pulse on every other beat, so they never flash three times a second or more, and a pulse never goes fully on and off.

Pause can dim the lights to 30% of their selected brightness. With no track loaded the lights keep their last color. Turning sync off, forgetting the bridge, or closing Afterglow restores each light's previous state. Afterglow also tries to restore that state when it starts after a crash.

To try the backend flow without a bridge, run the mock on a development port:

```powershell
.\.venv\Scripts\python -m mock.feed --port 8900
```

Connect a WebSocket client to `ws://127.0.0.1:8900/ws`. Subscribe to `lights`, send `discover`, then send `pair` with the returned bridge ID. The mock waits about three seconds in `press_button` before returning three targets. Add `--lights-fail` to simulate a button timeout.

### Tests

```powershell
.venv\Scripts\python -m pytest
node --test tests/test_*.mjs
cd electron; npm test
```

Three more suites open real Chromium windows and need a quiet machine (each has its own `npm install`, see its README):

- **Visual tests** (`tests/visual`): screenshots of every view at 2560x1440 and 1080x1920 against saved baselines, plus status, reconnect, console-error and frame-rate checks. See [tests/visual/README.md](tests/visual/README.md).
- **Latency test** (`tests/latency`): how long after a word's (or a line's) true start each lyric view shows it, for word-synced and line-synced lyrics, and the delay from a mock control to the view. Headed only. See [tests/latency/README.md](tests/latency/README.md).
- **Performance measurements** (`tests/perf`): CPU, memory and frame rate per view, of the app and of the backend, written to JSON so runs can be compared. Headed only. See [tests/perf/README.md](tests/perf/README.md).

### Measuring timing drift

Let Apple Music play without seeking, then run:

```powershell
.venv\Scripts\python -m tools.measure_drift --tracks 2 --out samples.jsonl
.venv\Scripts\python -m tools.replay_samples samples.jsonl
```

The first command prints how far each report strays from a steady clock and saves the raw reports. The second replays them through the real position clock. The tolerance in [Timing](#timing) was chosen this way. `samples.jsonl` contains song titles, so don't commit it.

## Test page

<http://127.0.0.1:8765/test/> shows:

- title, artist, album, album art and source app
- the album color and 3-color palette
- the lyrics status, lyrics offset and reduced-motion setting, the glow settings, and the `status` message (audio on/off/unavailable, version)
- which player controls are available, shuffle and repeat, with play/pause, previous and next buttons
- the live audio level, frames per second and beats
- the live position, ticking, with a progress bar
- a timing debug panel: the raw reported position, how old it is, drift against our clock, and a log of play/pause/seek/adjust events
- detected monitors (ID, name, resolution, position, orientation, scale, assigned view) and a map of the desktop layout

## config.json

Created on first run: at the repo root for a development copy (it is not committed, since it is specific to your PC), in `%APPDATA%\Afterglow\config.json` for the installed app (see [Install](#install)). `--config <path>` or the `AFTERGLOW_CONFIG` environment variable picks another file. You can edit it while Afterglow runs; changes are picked up within a few seconds.

```json
{
  "host": "127.0.0.1",
  "port": 8765,
  "lyrics_offset_ms": 0,
  "lyrics_kpoe": true,
  "song_offsets_ms": {},
  "all_monitors_enabled": true,
  "reduced_motion": false,
  "audio_enabled": true,
  "karaoke_singer_level": 0,
  "lights_enabled": false,
  "lights_source": "album",
  "lights_color": "#ff8a3d",
  "lights_brightness": 0.7,
  "lights_speed": "medium",
  "lights_dim_on_pause": true,
  "lights_targets": [],
  "lights_beat": "off",
  "glow_enabled": true,
  "glow_style": "orbit",
  "glow_border_px": 6,
  "glow_brightness": 1.0,
  "glow_beat_sensitivity": 0.7,
  "motion_artwork": true,
  "motion_backgrounds": true,
  "bubbles_header": "song",
  "bubbles_background": "black",
  "bubbles_place_card": true,
  "bubbles_map_moments": true,
  "lyrics_text_scale": 1.0,
  "accent_color": "album",
  "bubbles_clock_font": "rounded",
  "bubbles_song_font": "system",
  "kinetic_background": "black",
  "constellation_background": "black",
  "ribbon_background": "black",
  "neon_background": "black",
  "cascade_background": "black",
  "album_background": "color",
  "lyrics_font": "view",
  "lyrics_align": "view",
  "lyrics_extra": "off",
  "lens_background": "black",
  "glass_background": "black",
  "controlbar_hide": "normal",
  "controlbar_position": "bottom",
  "controlbar_size": "normal",
  "lyrics_text_scale_views": {},
  "render_quality": "auto",
  "album_layout": "cover",
  "kinetic_card": "off",
  "lens_highlight": "accent",
  "monitors": {
    "ACR1202-2e552a": { "name": "XV275U F5",    "view": "kinetic",   "enabled": true },
    "GSM5CE4-863495": { "name": "LG ULTRAGEAR", "view": "album_art", "enabled": true },
    "AUS2489-401af5": { "name": "VG249Q3A",     "view": "bubbles",   "enabled": true }
  }
}
```

| Key | Meaning |
|---|---|
| `host`, `port` | Where the server listens. Keep `127.0.0.1` unless you want other devices on your network to reach it. `--host` / `--port` on the command line override these. |
| `lyrics_offset_ms` | Lyrics timing offset, from −10000 to 10000. Positive shows lyrics earlier. A fine adjustment on top of the built-in lead (see [Lyric timing end to end](#lyric-timing-end-to-end)): 0 is right for most setups. Set with `[` / `]` (50 ms steps) in a view that has keyboard focus, and saved here. |
| `song_offsets_ms` | Saved lyric timing nudges by `track.song_key` (default `{}`). Each offset is rounded to a 100 ms step and clamped to ±5000 ms. The oldest entries are dropped when the map exceeds 2000 songs. |
| `all_monitors_enabled` | Master on/off for every monitor. |
| `reduced_motion` | `true` asks every view for calmer motion (sent as `settings.reduced_motion`). Default `false`. |
| `audio_enabled` | `false` turns off system audio capture and the `audio` messages. Default `true`. |
| `karaoke_singer_level` | How loud the singer is while Karaoke is on (Mac), a whole number from `0` (removed as much as possible) to `100` (the normal song). Default `0`. Saved shortly after you change it, and read when Afterglow starts, so a hand edit made while it runs has no effect until the next start. |
| `lights_enabled` | Turns light sync (Hue, Govee and Bluetooth strips) on. Default `false`. |
| `lights_source` | `album` gives the selected lights the cover's colors, each on its share of them. `accent` uses `accent_color` or the album accent. `fixed` uses `lights_color`. Default `album`. |
| `lights_color` | Lower-case `#rrggbb` used by the fixed source. Default `#ff8a3d`. |
| `lights_brightness` | Brightness from `0.1` to `1.0`. Default `0.7`. |
| `lights_speed` | `slow` fades in about 4 s, `medium` in 2 s, and `fast` in 0.8 s. Default `medium`. |
| `lights_dim_on_pause` | Dims to 30% of the selected brightness when playback pauses. Default `true`. |
| `lights_targets` | Up to 50 target IDs from the `lights` message: Hue targets, Govee lights (`govee:<device>`) and Bluetooth strips (`ble:<device>`). Default `[]`. |
| `lights_beat` | Follow the beat: `off` (colors only), `pulse` (flash on every beat) or `shift` (the colors move one light along every bar). Off while paused and with `reduced_motion`. Default `off`. |
| `glow_enabled` | Glow overlay on/off. Default `true`. |
| `glow_style` | `orbit` (light traveling round the border), `pulse`, `drift` (an uneven line of light gliding round the edge), or `ambient` (steady glow taking its colors from each side of the album cover). Default `drift`. |
| `glow_border_px` | Glow border width, whole pixels 4 to 8. Default `6`. |
| `glow_brightness` | 0 to 1. Default `1`. |
| `glow_beat_sensitivity` | How strongly the glow reacts to beats, 0 to 1. Default `0.7`. |
| `motion_artwork` | `true` (the default) turns on the **unofficial** Apple Music motion artwork lookup (see [Motion artwork (unofficial)](#motion-artwork-unofficial)). Only a real `true` turns it on when the key is there; leave the key out and it is on, save `false` and it stays off. |
| `lyrics_kpoe` | `true` by default. Set to `false` to stop trying KPoe (LyricsPlus) before AMLL and LRCLIB on the next song. |
| `lyrics_netease` | `true` by default. Set to `false` to stop trying NetEase Cloud Music after KPoe and before AMLL and LRCLIB on the next song. |
| `motion_backgrounds` | `true` (the default) plays that live album art behind the views too (the "Album art" background of every view); `false` keeps the still cover there. The Album view's own cover follows `motion_artwork` alone. Does nothing while `motion_artwork` is off. A value that is not `true` or `false` means `true`. |
| `bubbles_header` | What the Bubbles view shows at the top: `song`, `clock`, `both` (song + clock) or `none`. Default `song`. Clicking the top of the Bubbles view steps song, clock, both, none (and saves it). |
| `bubbles_background` | The Bubbles view's background: `black`, `art` (the album art, blurred), `color` (soft album colors, as in the other views) or `cover` (the album art itself, sharp, as in the other views). Default `cover`. |
| `bubbles_place_card` | `true` shows the Bubbles view's place card when a lyric names a place; `false` hides it. Default `true`. Used by the Bubbles view. |
| `bubbles_map_moments` | With the place card on, `true` also gives a few lines that don't name a real place a drawn map: a journey (a dotted route with a dot traveling along it) for lines about leaving or distance ("drive away", "miles from home"), or a mood map for a town, a city, a road, the sea or home. At most one of these every four lines, never next to another map card. `false`: only lines naming a real place get a card. Default `true`. A value that is not `true` or `false` falls back to `true`. Used by the Bubbles view. |
| `lyrics_text_scale` | Lyric text size as a factor, 0.75 to 1.5 (the settings window shows 75% to 150%). Default `1.0`, today's size. Used by the lyric views that have no size of their own in `lyrics_text_scale_views`. |
| `lyrics_text_scale_views` | Lyric text size for single views, e.g. `{"bubbles": 1.15, "album": 0.8}`: view folder name (`album`, `bubbles`, `cascade`, `constellation`, `kinetic`, `lens`, `neon`, `ribbon`, `aura`, `glass`, `notifications`, `liquid`, `map`, `eclipse`) to a factor 0.75 to 1.5. A view without an entry uses `lyrics_text_scale`. Default `{}`. A hand-edited entry outside 0.75 to 1.5 is clamped; an unknown view or a value of the wrong type is dropped. A config that still has the retired `album_lyrics_size` and no `lyrics_text_scale_views` gets `small` as an Album size of 0.8 and `large` as 1.25. |
| `accent_color` | `"album"` (default: the color follows the album, as before) or a fixed color `"#rrggbb"` (lower case). Used by the lyric views. |
| `bubbles_clock_font` | Font style of the Bubbles view's clock: `system` (the OS font: SF Pro on a Mac, Segoe UI on Windows), `rounded`, `clean`, `thin`, `serif`, `condensed` or `heros` (a Helvetica clone, TeX Gyre Heros, regular and bold only) (fonts bundled with the views, SIL Open Font License; Heros: GUST Font License, web/shared/fonts/GUST-FONT-LICENSE.txt). Default `rounded`. |
| `bubbles_song_font` | Font style of the Bubbles view's song header (title and artist, and the song line under the clock); same values as `bubbles_clock_font`. Default `system`. |
| `kinetic_background`, `constellation_background`, `ribbon_background`, `neon_background`, `cascade_background`, `lens_background`, `glass_background`, `liquid_background`, `album_background` | What each view shows behind its lyrics: `black`, `art` (the album art, enlarged, blurred and darkened) `color` (a soft, slowly drifting gradient of the album's colors, kept dark so lyrics stay readable) or `cover` (the album art itself, sharp, filling the screen under a light dimming scrim; drag on empty background to pan it, double-click to reset; the crop is remembered per album and screen). `album_background` has no `cover` (its own sharp cover sits in front). Default `black`, except `album_background` (`color`), `ribbon_background` and `cascade_background` (`cover`), `lens_background` (`art`) and `liquid_background` (`cover`). The view's own effects stay on top. |
| `lyrics_font` | Font in Floating lyrics and these looks (Kinetic, Bubbles, Constellation, Ribbon, Neon, Cascade, Lens, Aura, Glass, Liquid, Eclipse, Vinyl): `view` (each view's own font) or one of the font styles of `bubbles_clock_font`. Default `view`. |
| `controlbar_hide` | How long the hover player bar stays after the mouse stops: `fast` (1.5 s), `normal` (the cursor's own delay, about 2 s), `slow` (6 s) or `never` (always visible). Default `normal`. |
| `controlbar_position` | Where the player bar sits: `bottom` or `top` (under the view's own song card or header there, if it has one). Default `bottom`. |
| `controlbar_size` | `normal`, or `compact` (smaller, without the time text). Default `normal`. |
| `render_quality` | How much the views draw: `full` (everything as designed), `balanced` (soft effect layers such as glows and blurs at half resolution, background motion capped at 30 fps; smoother on laptops) or `auto` (`full` while the computer is plugged in and cool; `balanced` on battery, or when the system reports serious or critical thermal pressure and for a minute after it stops; with no power information, `balanced` on a high-density Mac screen and `full` elsewhere). Default `auto`. |
| `lyrics_align` | How lyric lines are aligned in the views that have lines to align (Ribbon, Neon, Cascade, Aura): `view` (each view's own layout), `left` or `center`. Bubbles, Kinetic, Constellation, Lens, Glass, Notifications, Liquid, Map, Eclipse, Vinyl and Album keep their own layout. Default `view`. |
| `lyrics_full_line` | `true` to show the line being sung whole, its words gray until each is sung (for singing along). Used by Bubbles, Cascade, Constellation, Neon, Ribbon, Liquid, Notifications and Eclipse. Aura, Glass and Map always do; Kinetic and Lens show a word at a time and ignore it. Default `false`. |
| `lyrics_extra` | `off`, `translation` or `roman`. Kept for protocol compatibility. This setting has no visible effect. Default `off`. |
| `album_layout`, `kinetic_card`, `lens_highlight`, ... | Each view's own look options (named `<view>_<option>`): see [Each view's look options](#each-views-look-options) for every key, its values and its default. Choose a look in Settings → Looks to see its options, or open Quick Settings on that screen. |
| `monitors.<id>.view` | `kinetic`, `bubbles`, `constellation`, `ribbon`, `neon`, `cascade`, `lens`, `aura`, `glass`, `notifications`, `liquid`, `map`, `eclipse`, `vinyl`, `album_art`, or `off` (the hotkey cycle uses this order) |
| `monitors.<id>.enabled` | Per-monitor on/off |

The desktop app also keeps its own preferences in this file under a `"desktop_app"` key (`start_full_screen`, `close_quits`, `keep_home_open`, and two "shown once" flags, plus `floating_lyrics`: the floating lyrics window's `open_on_start`, `click_through`, `font_size` (14 to 72), `opacity` of its backing (0 to 1), and its place per monitor; see electron/README.md). Only the app writes it; the backend keeps it untouched and does not send it in `settings`. Don't hand-edit it while the app runs.

A hand-edited `bubbles_header` / `bubbles_background` / `bubbles_clock_font` / `bubbles_song_font` / `<view>_background` / `lyrics_font` / `lyrics_align` / `lyrics_extra` / `controlbar_hide` / `controlbar_position` / `controlbar_size` / `render_quality` that isn't one of its values falls back to the default. A hand-edited `lyrics_text_scale` outside 0.75 to 1.5 is clamped; one of the wrong type falls back to `1.0`. A hand-edited `accent_color` that is not `"album"` or a `#rrggbb` color (upper-case digits are lower-cased) falls back to `"album"`; a `bubbles_place_card` that is not `true` or `false` falls back to `true`. A view look option that isn't one of its values falls back to its default (a color option's upper-case `#RRGGBB` is lower-cased). A hand-edited glow value that is out of range is clamped (e.g. `glow_border_px: 12` becomes 8); one of the wrong type falls back to the default. Keys Afterglow doesn't know are kept.

#### Each view's look options

Every lyric view has its own look options. They are listed once, in `web/shared/data/viewoptions.json` (`"options"`), which the backend (`afterglow/viewoptions.py`), the mock feed, the views' quick panels and the settings window all read; a new option is added there. Each default keeps the view's look from before the option existed, so a `config.json` without them looks the same, except the song cards that Neon and Ribbon now show by default (`neon_card`, `ribbon_card`). A view also takes each option as a URL parameter, which wins over the setting (for testing: Kinetic, Neon and Ribbon use the key, e.g. `?kinetic_card=always`; the others a short name, e.g. `?layout=card`, see the view's `options.js`).

| Key | View | Values | Default | What it does |
|---|---|---|---|---|
| `album_layout` | Album | `cover`, `card` | `cover` | Layout: a big cover, or a song card at the top with the lyrics filling the screen |
| `album_card_style` | Album | `glass`, `tint`, `clear` | `glass` | Card style: the song card's surface in the card layout |
| `album_cover_size` | Album | `small`, `medium`, `large` | `medium` | Cover size: how big the cover is |
| `album_corners` | Album | `square`, `soft`, `round`, `circle` | `soft` | Cover corners: the shape of the cover |
| `album_colors` | Album | `album`, `mono`, `ember`, `ocean`, `violet`, `forest` | `album` | Colors: follow the album, or one fixed color theme |
| `album_glow` | Album | `off`, `soft`, `normal`, `strong` | `normal` | Glow: the colored light behind the cover |
| `album_align` | Album | `center`, `left` | `center` | Song details: title, artist and album under the cover, centered or on the left |
| `album_show_album` | Album | `true`, `false` | `false` | Album name: show the album under the artist |
| `album_progress` | Album | `true`, `false` | `true` | Retired: still sent and accepted, but ignored since the Album screen uses the player bar (which has the time bar) |
| `album_controls` | Album | `true`, `false` | `true` | Retired: still sent and accepted, but ignored since the Album screen uses the player bar (which has the buttons) |
| `album_idle_text` | Album | `true`, `false` | `true` | Nothing playing note: show a note while nothing is playing |
| `album_lyrics_size` | Album | `small`, `medium`, `large` | `medium` | Retired: still sent and accepted, but ignored (the view's lyric size sets it) |
| `album_lyrics_dim` | Album | `faint`, `normal`, `bright` | `normal` | Other lines: how bright the lyric lines around the sung one are |
| `bubbles_card_style` | Bubbles | `row`, `stack`, `compact` | `row` | Song card: how the song looks at the top of the chat |
| `bubbles_card_album` | Bubbles | `true`, `false` | `false` | Album name: show the album under the artist in the song card |
| `bubbles_theme` | Bubbles | `classic`, `album`, `gradient`, `green`, `mono` | `classic` | Bubble color: the color of the sung side's bubbles |
| `bubbles_shape` | Bubbles | `round`, `pill`, `square` | `round` | Retired: still sent and accepted, but ignored (bubbles are always round) |
| `bubbles_tail` | Bubbles | `corner`, `curl`, `none` | `corner` | Retired: still sent and accepted, but ignored (bubbles always have the corner tail) |
| `bubbles_column` | Bubbles | `narrow`, `normal`, `wide` | `normal` | Retired: still sent and accepted, but ignored (the chat is always the normal width) |
| `bubbles_history` | Bubbles | `few`, `normal`, `many` | `normal` | Retired: still sent and accepted, but ignored (the chat always keeps some earlier lines) |
| `bubbles_bounce` | Bubbles | `calm`, `normal`, `lively` | `normal` | Bounce: how much the words and bubbles bounce as they're sung |
| `bubbles_ripples` | Bubbles | `true`, `false` | `true` | Retired: still sent and accepted, but ignored (ripples are always on) |
| `bubbles_typing` | Bubbles | `true`, `false` | `true` | Retired: still sent and accepted, but ignored (typing dots are always on) |
| `bubbles_duet_sides` | Bubbles | `true`, `false` | `true` | Singers on their own sides: a duet gives each singer a side and their own bubble color; off, a duet is laid out as if it were not one |
| `bubbles_backing` | Bubbles | `true`, `false` | `false` | Backing vocals: a line's backing vocals get a small bubble of their own, and can bring the line in early |
| `bubbles_timestamp` | Bubbles | `true`, `false` | `false` | Time stamp: the time over the song's first bubble, and again after 12 seconds of quiet |
| `bubbles_pause_sides` | Bubbles | `true`, `false` | `false` | Sides by pause: lines swap sides after a pause instead of every line, never more than three in a row; not for a duet's singers |
| `cascade_card` | Cascade | `off`, `glass`, `minimal` | `off` | Song card: the cover, title and artist of the song playing |
| `cascade_card_position` | Cascade | `top-left`, `top`, `top-right`, `bottom-left` | `top-left` | Card position: where the song card sits; bottom shares the player bar's strip on wide screens |
| `cascade_size` | Cascade | `small`, `medium`, `large` | `medium` | Retired: still sent and accepted, but ignored (the view's lyric size sets it) |
| `cascade_echo` | Cascade | `off`, `faint`, `clear` | `faint` | Previous line: how clearly the line just sung stays below the current one |
| `cascade_spacing` | Cascade | `tight`, `normal`, `airy` | `normal` | Retired: still sent and accepted, but ignored (the rows always have the normal spacing) |
| `cascade_case` | Cascade | `as-is`, `upper`, `lower` | `as-is` | Letter case: show lyrics as written, in capitals or in small letters |
| `cascade_theme` | Cascade | `album`, `warm`, `cool`, `mono` | `album` | Colors: follow the album colors or use a fixed color theme |
| `cascade_highlight` | Cascade | `glow`, `color`, `none` | `glow` | Word highlight: how the word being sung stands out |
| `cascade_underline` | Cascade | `sweep`, `line`, `off` | `sweep` | Underline: the line that sweeps under the words as they are sung |
| `cascade_glow` | Cascade | `off`, `soft`, `normal`, `strong` | `normal` | Glow strength: brightness of the glow around words and behind the lyrics |
| `cascade_movement` | Cascade | `calm`, `normal`, `lively` | `normal` | Movement: how much words bounce and lines tilt as they arrive and leave |
| `constellation_card` | Constellation | `off`, `plate`, `minimal` | `off` | Song card: the star-chart plate with the cover, title and artist at the top |
| `constellation_card_position` | Constellation | `left`, `center`, `right` | `center` | Card position: where the song card sits along the top |
| `constellation_colors` | Constellation | `album`, `ice`, `gold`, `rose`, `mono` | `album` | Colors: the glow of the newest star and the tint of links and words |
| `constellation_star_shape` | Constellation | `four`, `six`, `dot` | `four` | Star shape: how each word's star is drawn |
| `constellation_star_size` | Constellation | `small`, `medium`, `large` | `medium` | Star size: the size of the stars |
| `constellation_label_size` | Constellation | `small`, `medium`, `large` | `medium` | Retired: still sent and accepted, but ignored (the view's lyric size sets it) |
| `constellation_links` | Constellation | `solid`, `dashed`, `none` | `solid` | Links: the lines joining one word's star to the next |
| `constellation_link_brightness` | Constellation | `faint`, `normal`, `bright` | `normal` | Retired: still sent and accepted, but ignored (the links are always the normal brightness) |
| `constellation_sky` | Constellation | `none`, `sparse`, `normal`, `dense` | `normal` | Sky stars: how many small stars fill the sky behind the lyrics |
| `constellation_drift` | Constellation | `true`, `false` | `true` | Retired: still sent and accepted, but ignored (the sky always drifts and twinkles) |
| `constellation_linger` | Constellation | `short`, `normal`, `long` | `normal` | Line stays: how long a finished line stays before it fades |
| `constellation_ghost` | Constellation | `true`, `false` | `false` | Keep last line: the previous line stays as a faint constellation behind the current one |
| `kinetic_card` | Kinetic | `always`, `start`, `off` | `off` | Song card: the song and artist at the top: always, or for the first few seconds of each song |
| `kinetic_card_place` | Kinetic | `left`, `center` | `left` | Card position: where the song card sits along the top |
| `kinetic_card_art` | Kinetic | `true`, `false` | `true` | Cover in card: the album cover beside the song name |
| `kinetic_entrance` | Kinetic | `rise`, `zoom`, `slide` | `rise` | Entrance: how each new word comes in |
| `kinetic_speed` | Kinetic | `calm`, `normal`, `snappy` | `normal` | Speed: how quickly words spring into place |
| `kinetic_history` | Kinetic | `0`, `1`, `3` | `3` | Earlier words: how many of the line's earlier words stay above the current one |
| `kinetic_position` | Kinetic | `middle`, `lower` | `middle` | Word position: where the current word sits on screen |
| `kinetic_colour` | Kinetic | `accent`, `palette`, `white` | `accent` | Word color: accent: the song's color. Palette: each word takes the next album color |
| `kinetic_glow` | Kinetic | `off`, `soft`, `strong` | `soft` | Glow: the light around the words |
| `kinetic_blur` | Kinetic | `true`, `false` | `true` | Motion blur: soft blur while words move. Off uses less graphics power |
| `neon_card` | Neon | `always`, `start`, `off` | `always` | Song card: a small neon sign with the song and artist at the top: always, or for the first few seconds of each song |
| `neon_card_frame` | Neon | `tube`, `pill`, `none` | `tube` | Retired: still sent and accepted, but ignored (the song card always has the tube frame) |
| `neon_card_place` | Neon | `center`, `left` | `center` | Card position: where the song card hangs along the top |
| `neon_colours` | Neon | `album`, `classic`, `mono` | `album` | Tube colors: album: the cover's colors. Classic: pink, cyan and amber. One color: the accent only |
| `neon_glow` | Neon | `soft`, `normal`, `intense` | `normal` | Glow: how far the light spreads. Soft uses the least graphics power |
| `neon_flicker` | Neon | `off`, `subtle`, `lively` | `subtle` | Flicker: off: words fade on. Subtle: a quick strike as each word lights. Lively: lit words buzz now and then too |
| `neon_outline` | Neon | `true`, `false` | `true` | Unlit tubes: show the glass outline of words not sung yet |
| `neon_wall` | Neon | `brick`, `plain` | `brick` | Wall: the wall the sign hangs on |
| `neon_wash` | Neon | `true`, `false` | `true` | Retired: still sent and accepted, but ignored (the lit tubes always light the wall) |
| `ribbon_card` | Ribbon | `always`, `start`, `off` | `always` | Song card: the song and artist at the top on a small ribbon of their own: always, or for the first few seconds of each song |
| `ribbon_card_place` | Ribbon | `left`, `center` | `left` | Card position: where the song card sits along the top |
| `ribbon_card_progress` | Ribbon | `true`, `false` | `true` | Song progress: the card's ribbon lights up as the song plays |
| `ribbon_wave` | Ribbon | `flat`, `gentle`, `deep` | `gentle` | Wave: how far the lines curve |
| `ribbon_trail` | Ribbon | `off`, `thin`, `normal`, `bold` | `normal` | Retired: still sent and accepted, but ignored (the trail is always the normal width) |
| `ribbon_head` | Ribbon | `off`, `soft`, `bright` | `soft` | Light at the tip: the glow where the trail reaches the word being sung |
| `ribbon_idle` | Ribbon | `true`, `false` | `true` | Retired: still sent and accepted, but ignored (the ribbon always keeps moving between lines) |
| `ribbon_speed` | Ribbon | `calm`, `normal`, `snappy` | `normal` | Speed: how quickly lines slide in and out |
| `ribbon_lift` | Ribbon | `true`, `false` | `true` | Lift the sung word: the word being sung rises a little off the curve |
| `ribbon_sung` | Ribbon | `white`, `accent`, `dim` | `white` | Sung words: the color of words already sung |
| `lens_song_card` | Lens | `true`, `false` | `true` | Song card: the song and artist on top |
| `lens_highlight` | Lens | `accent`, `white`, or a color `"#rrggbb"` | `accent` | Sung words: the color a word lights up in as it is sung, and keeps |
| `aura_card` | Aura | `true`, `false` | `true` | Song card: the song and artist at the top |
| `aura_intensity` | Aura | `soft`, `rich`, `vivid` | `rich` | Color strength: how bright and saturated the colors are |
| `aura_softness` | Aura | `defined`, `soft`, `dreamy` | `soft` | Edges: how blurred the colors' edges are |
| `aura_drift` | Aura | `slow`, `medium`, `fast` | `medium` | Drift: how quickly the colors wander |
| `aura_pulse` | Aura | `true`, `false` | `true` | Pulse: the colors breathe with the music |
| `glass_song_card` | Glass | `true`, `false` | `true` | Song card: the song and artist on top |
| `glass_surface` | Glass | `glass`, `clear`, `frosted` | `glass` | Card surface: the card behind the words; `frosted` blurs and darkens what is behind it, so the words stay readable over a busy background |
| `glass_highlight` | Glass | `accent`, `white`, or a color `"#rrggbb"` | `accent` | Sung words: the color of the words being sung |
| `glass_rotation` | Glass | `off`, `subtle`, `gentle`, `strong` | `gentle` | Sway: how far the card sways |
| `glass_speed` | Glass | `slow`, `medium`, `fast` | `slow` | Sway speed: how quickly the card sways |
| `glass_tilt` | Glass | `flat`, `slight`, `medium`, `steep` | `slight` | Tilt: how far the card leans back |
| `lens_text` | Lens | `glow`, `plain` | `glow` | Text: lit words glow, or are plain with no glow (same colors and rules) |
| `lens_accent_words` | Lens | `true`, `false` | `true` | Highlight random words: about one word in five, picked at random, sits in a solid color box with dark text (the same words on every replay) |
| `liquid_background` | Liquid | `black`, `art`, `color`, `cover` | `cover` | Background: what sits behind the lyrics |
| `liquid_highlight` | Liquid | `accent`, `white`, or a color `"#rrggbb"` | `accent` | Goo: the color a word oozes out of the last one in |
| `liquid_melt` | Liquid | `true`, `false` | `true` | Melt: the line sags, drips and drains away at its end |
| `map_fills_display` | Map | `true`, `false` | `false` | Fill display: use the whole display for the map |
| `map_tilted` | Map | `true`, `false` | `true` | 3D map: tilt the city as you follow the route |
| `map_background` | Map | `black`, `art`, `color`, `pools`, `cover` | `pools` | Background: what sits around the map when it doesn't fill the display |
| `eclipse_flow` | Eclipse | `auto`, `on`, `off` | `auto` | Flow across screens: let the eclipse cross between screens that sit side by side (`off`: each screen keeps its own eclipse) |
| `notifications_background` | Notifications | `black`, `art`, `color`, `cover` | `black` | Background: what sits behind the lyrics |
| `notifications_top` | Notifications | `none`, `clock`, `song` | `none` | Top of screen: above the notifications, a lock-screen clock and date (`clock`) or a card with the song, its cover and how far it has played (`song`) |
| `album_karaoke` | Album | `true`, `false` | `false` | Retired, kept for message format v1 |
| `bubbles_karaoke` | Bubbles | `true`, `false` | `false` | Retired, kept for message format v1 |
| `cascade_karaoke` | Cascade | `true`, `false` | `false` | Retired, kept for message format v1 |
| `constellation_karaoke` | Constellation | `true`, `false` | `false` | Retired, kept for message format v1 |
| `kinetic_karaoke` | Kinetic | `true`, `false` | `false` | Retired, kept for message format v1 |
| `lens_karaoke` | Lens | `true`, `false` | `false` | Retired, kept for message format v1 |
| `neon_karaoke` | Neon | `true`, `false` | `false` | Retired, kept for message format v1 |
| `ribbon_karaoke` | Ribbon | `true`, `false` | `false` | Retired, kept for message format v1 |
| `aura_karaoke` | Aura | `true`, `false` | `false` | Retired, kept for message format v1 |
| `glass_karaoke` | Glass | `true`, `false` | `false` | Retired, kept for message format v1 |
| `liquid_karaoke` | Liquid | `true`, `false` | `false` | Retired, kept for message format v1 |
| `notifications_karaoke` | Notifications | `true`, `false` | `false` | Retired, kept for message format v1 |
| `map_karaoke` | Map | `true`, `false` | `false` | Retired, kept for message format v1 |
| `eclipse_karaoke` | Eclipse | `true`, `false` | `false` | Retired, kept for message format v1 |

A monitor shows Afterglow only when `all_monitors_enabled` is true, its `enabled` is true, and its `view` is not `off`.

Monitors are detected automatically every 3 seconds. A monitor seen for the first time is added with a default view: the main monitor gets `kinetic`, a portrait monitor gets `bubbles`, and any other gets `album_art`. A monitor's ID comes from its EDID maker and product code plus its connection path, so it stays the same across reboots and when other monitors are plugged in or out. Entries for unplugged monitors are kept, so their settings come back when they are reconnected.

Album art is cached in `%LOCALAPPDATA%\Afterglow\cache\art` and lyrics in `%LOCALAPPDATA%\Afterglow\cache\lyrics` (outside the repo). A "not found" answer is remembered for 24 hours; a failed lookup (no network) is not remembered. Lyrics cached before word timing, the AMLL source, or completeness filtering was added are looked up once more (the old copy is kept if that fails). The AMLL index is cached in `%LOCALAPPDATA%\Afterglow\cache\amll` and refreshed at most weekly.

When the player has no cover for a song (Apple Music on a Mac often has none for streamed songs whose cover isn't in its own cache), the cover is looked up on Apple's public iTunes Search API by the song's artist and title (nothing else is sent); the result that best matches title, artist, album and length is used at 600x600 (`afterglow/coverlookup.py`). Some songs are missing from that search (or only their single, of another length, is found): then, while motion artwork (below) is on, the same title and artist are looked up in the Apple Music catalog with the web player's public token, matched more strictly (the same title apart from tags like "(feat. X)" or "- Remastered", the same artist, give or take a "feat."/"with" guest, the same length when both are known, the player's album preferred and another album only at the same length), and that song's cover is used. Requests only go to Apple over https (`itunes.apple.com`, the catalog search on `amp-api.music.apple.com`, images from `*.mzstatic.com`, every redirect checked), images over 5 MB or that don't decode are dropped. On a Mac this happens at once; on Windows only after the song has played 2 s without a thumbnail; never while the song's length is still the previous song's, and again when its length changes. The player's own cover always wins: it replaces the looked-up one as soon as the player has it. A "no match" or a failed lookup is asked again after 2 minutes, also when the song comes back sooner. Switching motion artwork off stops a lookup that may be asking the catalog.

The installed app writes the backend's log to `~/Library/Logs/Afterglow/backend.log` on a Mac and `%LOCALAPPDATA%\Afterglow\logs\backend.log` on Windows (`Afterglow Dev` instead of `Afterglow` for the Dev build). The log includes a listening history. It records song titles, artists, albums and the player, along with the settings file path, warnings and errors. Review it before sharing a bug report. Afterglow rotates the log at 1 MB and keeps two older copies (`backend.log.1`, `backend.log.2`).

### Motion artwork (unofficial)

Some Apple Music albums have "motion artwork": a short, silent, looping video in place of the still cover. With this switch on, live album art plays wherever the album art shows, when the album has one:

- **Album view:** the normal cover and the expanded cover (click the cover). The still image stays under the video until it can play, the video fades in, loops, and any error leaves the still. (The expanded cover plays its own copy, so the small cover pauses meanwhile.)
- **Backgrounds:** in the "Album art" (sharp cover) background of every view the video plays instead of the still, filling the screen, with the same crop, dragging and scrim as the still (the tall 3:4 rendition on a portrait screen when the track has one). "Play live album art in backgrounds" (`motion_backgrounds`) turns this part off. The blurred "Blurred album art" background keeps its blurred still: a blurred video decodes exactly as much video as the sharp one (measured: no cheaper), and the Album view would decode a second copy beside its cover, so it was not worth the extra graphics power.
- Playback pauses while the window or tab is hidden and while the song is paused, and never starts under reduced motion, `?still=1` or a frame cap under 24 fps (`?fps=`). Nothing extra is downloaded: views only play `track.motion`.

- **On by default.** Turn it off in the desktop app's settings (Looks → Album → "Motion artwork (unofficial)"; right under it, "Play live album art in backgrounds", greys out while it is off), or set `"motion_artwork": false` in `config.json`. A config file from before `motion_backgrounds` existed is switched on once when Afterglow starts (its saved `false` was only the old default) and both keys are written out; after that a saved `false` stays `false`. Turning it off stops lookups at once and the views go back to the still cover.
- **Unofficial.** Windows only reports title, artist, album and duration, so the video is looked up in Apple's catalog using the developer token that Apple's public Apple Music website embeds in its JavaScript (the same one every visitor gets). No Apple account, login, cookie or personal token is used or asked for. This is not sanctioned by Apple and can stop working at any time; when it does, Afterglow just shows the still cover.
- What it sends: the song's title and artist (as a catalog search) and album ids to Apple, at most 2 requests a second, one lookup at a time (the missing-cover catalog search above may run beside it, sharing the token and that limit), in the background (lyrics and playback never wait for it). Any error pauses lookups for 10 minutes.
- Which album: the matching song's edition whose name best matches the player's album text. Another edition's video is used only when the names are the same apart from edition words such as "Deluxe" or "Explicit", so the video matches the cover. Many albums have none; singles never do.
- Files: the H.264 rendition nearest 1080 px (square and, when there is one, tall 3:4 for portrait screens) is downloaded whole (at most 60 MB each) to `%LOCALAPPDATA%\Afterglow\cache\motion` and served at `/motion/<file>.mp4`. "This album has none" is remembered for 30 days, videos until the cache passes 1 GB (oldest removed first). The token is kept there too (`token.json`), never in the repo or the logs.
- Reduced motion (setting, Windows animation effects or `?motion=reduced`): the video never plays.

### Lyrics sources and coverage

Afterglow tries the [AMLL TTML DB](https://github.com/amll-dev/amll-ttml-db) (community, CC0, per-word timing) and then [LRCLIB](https://lrclib.net). With `lyrics_kpoe` enabled, [KPoe (LyricsPlus)](https://github.com/ibratabian17/LyricsPlus) goes first. With `lyrics_netease` enabled, NetEase Cloud Music goes next, before AMLL and LRCLIB. The first word-synced result that fits the edition wins. A line-synced result is kept if nothing later offers suitable word timing.

- KPoe receives the track title, artist, album and duration, when available. On the next lookup of a song with a cached result from another source (even a word-synced one), Afterglow checks KPoe once, so the song can pick up Apple's word timing; if KPoe has only line timing, the better cached result is kept.
- NetEase receives the track title without the clean label and the artist. Afterglow checks duration locally. On the next lookup of a song with a cached result that is not word-synced or came from LRCLIB, Afterglow checks NetEase once. It never replaces a cached KPoe or AMLL result.
- AMLL files are keyed by NetEase, QQ, Spotify and Apple Music ids, which Windows does not give us, so Afterglow looks songs up by title and artist in the database's index (about 1.7 MB, downloaded once in the background; the first song after a fresh install skips AMLL), then fetches only the chosen file and checks its stated length against the player's (within 2 s). It uses open GitHub file URLs only: no Apple, NetEase, QQ, Spotify or Musixmatch API and no token. The database holds about 3,500 files, mostly Chinese, Japanese and mainstream pop, so expect little for hip-hop; LRCLIB covers most of the rest.
- `AFTERGLOW_LYRICS_SOURCES` (environment variable) orders AMLL and LRCLIB. Use `lrclib` to turn AMLL off or `lrclib,amll` to reverse their order. The `lyrics_kpoe` and `lyrics_netease` settings independently add KPoe first and NetEase second, ahead of AMLL and LRCLIB.

LRCLIB also checks for timing drift and large fixed offsets across matching synced records of comparable duration. It aligns lyric lines by normalized text and sets aside a record if two peers agree within 1 s and each differs from it by more than 2.5 s at the 80th percentile of absolute line offsets. The comparison must match at least 60% of the record's lyric lines. Previously cached lyrics are checked again on the next lookup, with the old entry available if the refresh fails.

Every synced file is also checked on its own, so a broken file is caught even when there is nothing to compare it with. It is skipped if a lyric line starts more than 5 s after the song ends (a file timed for a longer version), if at least half its lines (4 or more) sit in one bunch less than 0.2 s apart (broken timestamps; a translation stamped just after its original is not a bunch), or if, in a song of 90 s or more, 8 or more lines all start within 15% of the song and within 30 s. A skipped file falls back to the record's line timing, the next candidate, or its plain lyrics. LRCLIB often lists one upload under many albums; in every comparison between files, copies of the same upload count once, so many copies of a flawed file cannot outvote a single good one.

When the title or album marks a clean edit, Afterglow skips files with strong signs of explicit language, even if some words are masked. A marked explicit release skips masked lyrics. These checks can miss substitutions or an edit the player doesn't label. LRCLIB can check once more without a guest, edition or remaster tag for a better match. A last syllable that overlaps the next line by up to half a second can end at that boundary so the rest of the line keeps its word timing.

The [300-song lyrics audit](tools/lyrics_accuracy/README.md) covers recording and edition matches, timing, misses and how to replay the comparison offline.

To measure how often word timing is found, by genre (rap on its own line):

```powershell
.venv\Scripts\python -m tools.lyrics_coverage --from-cache                # every song the app has looked up so far
.venv\Scripts\python -m tools.lyrics_coverage --listen 60 --from-cache    # also watch what plays for the next hour (read only)
.venv\Scripts\python -m tools.lyrics_coverage --report-only               # show the last report again
```

Play a rap-heavy playlist in Apple Music while `--listen 60` runs; every track heard for 20 s or more is added. The track list, per-track results and `report.md` are saved in `%LOCALAPPDATA%\Afterglow\cache\coverage` (a rerun only measures new tracks; `--remeasure` redoes all). Genres come from the public iTunes Search API, which means each track's title and artist are sent to Apple (`--no-genre` skips that). Requests are limited to 2 per second per host, and the report holds track names only, no lyric text.

## Troubleshooting

### Glow doesn't react to music?

Afterglow listens to the Windows default output device. Music routed to another device, muted in the volume mixer, or played in exclusive mode is not heard.

On a Mac the desktop app captures the audio and macOS must allow it once ("System Audio Recording"); without the app (`./run.sh` alone) there is no audio. See [Mac](#mac).

## Message format v1

Everything (the test page, every view, and the glow overlay) reads one WebSocket feed:

```
ws://127.0.0.1:8765/ws
```

All messages are JSON objects with `"v": 1` and a `"type"`. Times are in milliseconds; timestamps are Unix epoch milliseconds.

**Compatibility rule:** later versions may add message types and fields. Existing types and fields are never renamed or removed. Clients must ignore types and fields they don't know.

When a client connects it immediately receives, in order: `track`, `lyrics`, `playback`, `settings`, `monitors`, `status` (`status` added later, so older clients may stop counting at `monitors`). After that, `audio` about 30 times a second (unless turned off), and the other types as things change.

### `track` (server → client)

Sent when the song changes, and again for the same song when its details are corrected (the duration changes, or the album art arrives or changes after the title).

```json
{
  "v": 1, "type": "track",
  "track": {
    "id": "a1b2c3d4e5f6",
    "title": "Song",
    "artist": "Artist",
    "album": "Album",
    "duration_ms": 215000,
    "art_url": "/art/0f1e2d3c4b5a.jpg",
    "color": "#e0457b",
    "palette": ["#e0457b", "#7b2cbf", "#c8a2e0"],
    "source_app": "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"
  }
}
```

- `track` is `null` when nothing is playing.
- `song_key` (added): this song's timing key, the one `song_offsets_ms` uses. It is formed from the normalized artist and the cleaned, normalized title separated by a newline, and deliberately leaves the album out, so a nudge comes along when the same song plays from another album or edition. It is not the lyrics cache key: that one also includes the album (`cache_key` in `afterglow/lyrics.py`). Use the key sent by the server to look up or update this song's timing.
- `id`: a 12-character hash of title + artist + album (case and surrounding spaces ignored). Duration is not part of it, because Apple Music can report a placeholder duration and correct it later. Same `id` = same song: update in place, don't restart animations.
- `duration_ms`: may be `null` if the player doesn't report one.
- `art_url`: a path on the same server, or `null` if there's no art yet. The file name is a hash of the image, so a new URL means a new image.
- `color`: the album's dominant, most saturated color, brightened if needed so it shows on black. `palette`: always 3 distinct colors, `color` first.
- `palette_sides` (added, optional): `{"top": [hex, ...], "right": [...], "bottom": [...], "left": [...]}`, colors sampled from each edge of the album cover (ordered clockwise around the screen) for the `ambient` glow style. Left out when there is no art.
- If Apple Music puts "Artist — Album" in the artist field and leaves the album empty, the backend splits it.
- `motion` (added, optional): `{"square": "/motion/<file>.mp4" | null, "tall": "/motion/<file>.mp4" | null}`, only when the unofficial `motion_artwork` setting is on and the album has motion artwork (see [Motion artwork (unofficial)](#motion-artwork-unofficial)). Left out otherwise. It is found in the background, so it arrives in a second `track` message for the same `id` (update in place); when the setting is turned off the track is sent again without it. `square` is 1:1, `tall` 3:4; muted, silent H.264 MP4 loops.

### `playback` (server → client)

Sent on play, pause, seek, song change and every change of the position's speed, plus a heartbeat every 2 s.

```json
{ "v": 1, "type": "playback", "track_id": "a1b2c3d4e5f6",
  "playing": true, "position_ms": 83412, "sampled_at_ms": 1764700000123,
  "controls": { "play_pause": true, "next": true, "previous": true,
                "seek": false, "shuffle": false, "repeat": false, "volume": true },
  "shuffle": null, "repeat": null, "volume": 0.42, "rate": 1.0, "reason": "" }
```

- `controls` (added): which `control` actions the player accepts right now, as the player reports them. All `false` when nothing is playing. Apple Music for Windows reports some as unsupported (seen: `seek`, `shuffle`, `repeat`), so hide or disable those buttons. Apple Music for Windows does not accept seeks from other apps: it reports `seek: false`, and a `seek` request is answered as accepted but playback does not move (tested on Windows 11), so never take that answer as proof a seek happened, and seek timing can only be tested by dragging Apple Music's own progress bar. Apple Music on the Mac does seek. `seek` is passed on exactly as reported; `.venv\Scripts\python -m tools.probe_controls` shows every flag the player reports, live (read only; `--seconds N`, `--json`). Update (added), and this overrides the Apple Music for Windows notes above: the backend no longer seeks Apple Music for Windows through the media controls. It seeks it through Apple Music's own progress slider (see "Seeking Apple Music (Windows)" under [Timing](#timing)), and reports `seek: true` while it can find that slider, `false` when it can't. Other players' `seek` is still passed on exactly as reported.
- `shuffle` (added): `true` / `false`, or `null` if the player doesn't say. `repeat` (added): `none`, `track`, `list`, or `null`. Both `null` when nothing is playing. A change of `controls`, `shuffle` or `repeat` is sent at once.
- `volume` (added) is the player's volume from 0 to 1, rounded to two decimal places, or `null` when unknown. `controls.volume` is true while the backend can control the current player's volume. Windows uses that app's audio sessions in the volume mixer. On macOS it uses Music.app's sound volume. The backend sends a fresh `playback` when the volume changes and checks for outside changes about once a second while a player is loaded.
- `rate` (added): how fast the position moves from `sampled_at_ms` on: `1.0` is real time; while the backend corrects its estimate it is between `0.9` and `1.1` (see [Timing](#timing)); `0` while paused or with nothing playing. **Clients must multiply the elapsed time by `rate`** (below). Missing (older backends) means `1.0`.
- `reason` (added): why this message was sent. `play` (resumed), `pause`, `seek` (the position moved by more than 400 ms: a real seek), `adjust` (a small correction, or the start or end of one: the speed changed), or `""` (heartbeat, song change, or a change of `controls` / `shuffle` / `repeat`). Big backward moves come with `seek` or a song change. An `adjust` can still move the position back a little (a correction, or the clock settling in the first seconds after a resume), so a view that never wants to replay a word may hold its position on a backward non-`seek` message until the real one catches up (`web/shared/client.js` does, for up to 2.5 s).

Live position:

```js
rate = typeof rate === "number" ? rate : 1          // older backends send no rate
pos = playing ? position_ms + (Date.now() - sampled_at_ms) * rate : position_ms
pos = Math.min(Math.max(pos, 0), duration_ms)   // when duration_ms is known
```

All windows run on the same PC with the same clock, so every screen computes the same position and changes on the same word. A client that applies `rate` follows the backend's position line exactly; the line only jumps where a message's `reason` says it moved. One that ignores `rate` sees small steps (about 10 ms) each time the line is re-sent during a correction.

`sampled_at_ms` is the PC's wall clock (`Date.now()` terms). If that clock jumps (time sync, a manual change), the backend notices within a poll and sends a fresh `playback` on the new clock (`reason` `seek` after a jump ahead). `web/shared/client.js` also reads `Date.now()` only when a `playback` message arrives and moves on with `performance.now()` in between, so a jump can't move its position even for that moment.

### `karaoke` (server → client)

This session state is shared across looks. A backend without Karaoke support can omit the message. A supported backend sends it in the connection snapshot and whenever the state changes.

```json
{ "v": 1, "type": "karaoke", "available": true, "enabled": true,
  "state": "on", "reason": null, "track_id": "a1b2c3d4e5f6", "delay_ms": 174,
  "singer_level": 0 }
```

- `available` means the Mac helper can host Apple voice isolation. Show the switch only when available. `enabled` is the user's current request, which always starts false.
- `state` is `off`, `waiting` for playable Apple Music audio, `starting`, `on` when the helper is rendering, or `error` with a user-facing `reason`. An error clears `enabled`.
- While `on`, `track_id` identifies the processed song and `delay_ms` estimates its extra playback delay. Use the raw `playback` position at `now - delay_ms` for lyrics on that song, with the usual lyric offsets. The player bar and seek requests keep the raw position. The audio feed analyzes the output, so beat events get no added shift. When the helper releases the tap, `track_id` is null and `delay_ms` is zero.
- `singer_level` (added): how loud the singer is, a whole number from 0 (removed as much as possible) to 100 (the normal song). Always sent, also while Karaoke is off. Every client gets the message when it changes. It does not change `delay_ms`.

### `lyrics` (server → client)

Sent once per song (and again when its status changes, e.g. `loading` → `synced`), and to every newly connected client.

```json
{
  "v": 1, "type": "lyrics", "track_id": "a1b2c3d4e5f6",
  "status": "synced",
  "word_synced": true,
  "source": "lrclib",
  "translation_lang": null,
  "roman_lang": null,
  "lines": [
    { "start_ms": 12340, "end_ms": 15800, "text": "First line", "sung_end_ms": 14900,
      "words": [ { "text": "First", "start_ms": 12380, "end_ms": 13100 },
                 { "text": "line",  "start_ms": 13100, "end_ms": 14900 } ] },
    { "start_ms": 15800, "end_ms": 21000, "text": "" }
  ],
  "plain": null
}
```

- `status`: `loading`, `synced`, `plain`, `instrumental`, or `not_found`. On a new song the backend sends `loading` at once, looks the lyrics up in the background (see [Lyrics sources and coverage](#lyrics-sources-and-coverage)), then sends the result. Nothing playing (`track` null) is `not_found` with `track_id` null.
- If Apple Music corrects a placeholder duration after the song starts and the first result was not `synced`, the backend looks again with the real duration and sends the new result only if it is better (e.g. `plain` → `synced`).
- A result that arrives after the song has changed is dropped. Always check `track_id` against the current track anyway.
- `lines`: only for `synced`. `end_ms` is when the next line starts (the song's end for the last line). Empty `text` is an instrumental gap; the bubbles view shows typing dots there.
- `plain`: the unsynced text when `status` is `plain`, otherwise `null`.
- `word_synced` (added): sent with `synced` only. `true` when lines carry real per-word timing (`words`), `false` for line timing only. Missing (older backends) means `false`.
- `source` (added): which lyric provider the result came from, `"kpoe"`, `"amll"`, `"netease"` or `"lrclib"` (the mock sends `"mock"`). Sent with `synced`, `plain` and `instrumental`; absent for `loading` and `not_found`.
- `words` (added, per line): real word timing, when known. `text` is trimmed; `end_ms` is the next word's start, and the last word's is the line's `sung_end_ms`. The words may be split differently from splitting `text` on spaces (punctuation, hyphens): index words by their position in `words`. Lines without word timing (and gap lines) have no `words` key; a song can mix both. Word entries may also carry an optional `roman` string when clean word-level romanisation is available.
- `sung_end_ms` (added, per line): when the line is actually finished being sung, which can be well before `end_ms`. Present on word-synced lyrics, even on a line whose words were unusable.
- `translation`, `roman` (added, optional, per line): translated or romanised text for the line when the source provides it (never on gap lines).
- `translation_lang`, `roman_lang` (added): BCP-47 language code for the chosen `translation` / `roman` layer (e.g. `"en"`, `"ja-Latn"`), or `null` when absent (and for non-`synced` statuses).
- `singer` (added, optional, per line) is `1` for the first solo singer heard, `2` for the second and `0` for a group or any later singer. Single-agent files, lines without an agent and gap lines omit it.
- `duet` (added, optional) accompanies synced lyrics with singer roles. It is `true` when at least two lines have `singer: 2`.
- `bg` (added, optional, per line) carries timed backing vocals as `{text, start_ms, end_ms, words}`. Each word has `text`, `start_ms` and `end_ms` on the song's timeline. The backing words have their own timing and do not contribute to the main line's text, word timing or instrumental gaps. LRC sources omit singer roles and backing vocals.
- Word timing: `web/shared/timing.js` uses `words` when present (exact times, plus a 40 ms visual lead). Otherwise it estimates: a line's time is split across its words, weighted by word length, over `[start_ms, sung_end_ms]` when `sung_end_ms` is present.
- For lyric timing use `pos + 80 + lyrics_offset_ms` while `status` is `synced`: 80 ms is the built-in lead (`LYRICS_LEAD_MS` in `web/shared/client.js`, which does this in `livePositionMs()`; see [Lyric timing end to end](#lyric-timing-end-to-end)).

Where lyrics come from: providers are tried in order (KPoe if enabled, NetEase if enabled, then AMLL TTML DB, then LRCLIB) and a word-synced result beats a line-synced one; the chain stops at the first word-synced result. From AMLL the words come from the TTML file's syllable timing (syllables with no space between them are joined into one word). TTML singer roles, backing vocals (`x-bg`), translations and romanisations (`x-translation` / `x-roman` or head `<translations>` / `<transliterations>`) are kept separately per line. Within LRCLIB the preference is: per-word timing (the record's `lyricsfile`) > enhanced LRC (`syncedLyrics` with `<mm:ss.xx>` word tags) > line timing (`syncedLyrics`) > plain text. Every candidate must match the song: title and artist close enough and, when the player reports a duration, within ±2 s of it. When multiple synced LRCLIB candidates match, an incomplete outlier (starting much later, ending much earlier, or leaving a much larger gap than the other matches of the same duration) is passed over in favour of a more complete candidate (even a complete line-synced one over an incomplete word-synced one). A word-synced file has no gap lines, so the backend adds one (text `""`) where the singing pauses for 4 s or more, starting 1 s after the sung end. Word data that fails checks (words out of order, outside the line, or not adding up to the line's text) is dropped for that line only.

### `settings` (server → client)

Sent on connect and whenever a setting changes (including hand edits of `config.json`, picked up within a few seconds).

```json
{ "v": 1, "type": "settings", "lyrics_offset_ms": 0, "reduced_motion": false,
  "glow_enabled": true, "glow_style": "orbit", "glow_border_px": 6,
  "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7, "motion_artwork": true,
  "motion_backgrounds": true, "bubbles_header": "song", "bubbles_background": "black", "bubbles_place_card": true,
  "lyrics_text_scale": 1.0, "accent_color": "album",
  "bubbles_clock_font": "rounded", "bubbles_song_font": "system",
  "kinetic_background": "black", "constellation_background": "black", "ribbon_background": "black",
  "neon_background": "black", "cascade_background": "black", "album_background": "color",
  "lyrics_font": "view", "lyrics_align": "view", "lyrics_extra": "off", "lens_background": "black",
  "bubbles_map_moments": true, "glass_background": "black",
  "controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal",
  "lyrics_text_scale_views": {}, "render_quality": "auto", "lyrics_kpoe": true, "lyrics_netease": true,
  "lyrics_full_line": false,
  "album_layout": "cover", "album_card_style": "glass", "...": "every view look option",
  "lights_enabled": false, "lights_source": "album", "lights_color": "#ff8a3d",
  "lights_brightness": 0.7, "lights_speed": "medium", "lights_dim_on_pause": true,
  "lights_targets": [], "lights_beat": "off" }
```

- `lyrics_offset_ms`: shared lyrics offset (see `config.json`), added on top of the built-in lead.
- `lyrics_kpoe` (added, boolean, default `true`): enables KPoe as the first lyrics provider for the next song. Accepted by `set_settings`.
- `lyrics_netease` (added, boolean, default `true`): enables NetEase Cloud Music after KPoe and before AMLL and LRCLIB for the next song. Accepted by `set_settings`.
- `song_offsets_ms` (added): the full map of saved song offsets. Add the current song's entry to the lyric position alongside the built-in lead and global offset. A missing entry means zero. Playback progress and seek positions use the original playback clock.
- `reduced_motion` (added): `true` when `config.json` asks for calmer motion. Views also honor Windows' "Animation effects" setting (`prefers-reduced-motion`) and a `?motion=reduced` URL parameter.
- `glow_enabled`, `glow_style` (`orbit` | `pulse` | `drift` | `ambient`), `glow_border_px` (4..8), `glow_brightness` (0..1), `glow_beat_sensitivity` (0..1) (added): the glow overlay's settings, same meaning as in `config.json`.
- `bubbles_header` (`song` | `clock` | `both` | `none`), `bubbles_background` (`black` | `art` | `color` | `cover`) (added; `cover` added later): the Bubbles view's options, same meaning as in `config.json`; set from the settings window.
- `bubbles_place_card` (added, `true` | `false`, default `true`): show the Bubbles view's place card when a lyric names a place. Used by the Bubbles view.
- `bubbles_map_moments` (added, `true` | `false`, default `true`): with the place card on, also show journey and mood maps for a few lines about leaving, towns, cities, roads, the sea or home, same meaning as in `config.json`. A missing value means `true`. Used by the Bubbles view.
- `lyrics_text_scale` (added, 0.75..1.5, default `1.0`): lyric text size as a factor. Used by the lyric views that have no size of their own.
- `lyrics_text_scale_views` (added, an object of view folder name to 0.75..1.5, default `{}`): lyric text size for single views, same meaning as in `config.json`. A view with an entry uses it instead of `lyrics_text_scale`. Sent after `controlbar_size`, before the views' own look options.
- `accent_color` (added, `"album"` | `"#rrggbb"`, default `"album"`): `"album"` follows the album's color (as before); a color is a fixed accent. Used by the lyric views.
- `bubbles_clock_font`, `bubbles_song_font` (added, `system` | `rounded` | `clean` | `thin` | `serif` | `condensed` | `heros`, defaults `rounded` and `system`): font style of the Bubbles view's clock and of its song header, same meaning as in `config.json`. A missing or unknown value means the default.
- `kinetic_background`, `constellation_background`, `ribbon_background`, `neon_background`, `cascade_background`, `lens_background`, `glass_background`, `liquid_background`, `album_background` (added, `black` | `art` | `color`, and `cover` (added later) for every key but `album_background`; defaults as in `config.json`: `black`, but `color` for `album_background`, `cover` for `ribbon_background` and `cascade_background`, `art` for `lens_background`): what each view shows behind its lyrics, same meaning as in `config.json`. A missing or unknown value means the default.
- `lyrics_font` (added, `view` | `system` | `rounded` | `clean` | `thin` | `serif` | `condensed` | `heros`, default `view`) and `lyrics_align` (added, `view` | `left` | `center`, default `view`): the lyric font and line alignment of every lyric view, same meaning as in `config.json`. A missing or unknown value means `view`.
- `lyrics_extra` (added, `off` | `translation` | `roman`, default `off`): travels with the value so a later version can use it. No view shows a translation or romanization yet, so it changes nothing on screen.
- `controlbar_hide` (added, `fast` | `normal` | `slow` | `never`, default `normal`), `controlbar_position` (added, `bottom` | `top`, default `bottom`) and `controlbar_size` (added, `normal` | `compact`, default `normal`): the hover player bar's hide delay, place and size, same meaning as in `config.json`. A missing or unknown value means the default. Sent after `glass_background`, before the views' own look options.
- `render_quality` (added, `auto` | `full` | `balanced`, default `auto`): how much the views draw, same meaning as in `config.json`. Sent after `controlbar_size`, before the views' own look options. A missing or unknown value means `auto`. The backend does not resolve `auto`: each view does, with `renderQuality(settings)` from `web/shared/quality.js` (in the desktop app: `full` while plugged in and cool, `balanced` on battery or while hot; with no power information, `balanced` when `devicePixelRatio >= 2` on macOS, else `full`).
- `lyrics_full_line` (added, default `false`): whether lyric views show the words still to come in gray, same meaning as in `config.json`. Sent after `lyrics_netease`, before the views' own look options. Only a real `true` turns it on.
- Each view's own look options (added): every key of [Each view's look options](#each-views-look-options) (`album_layout` ... `lens_text` / `lens_accent_words`, `liquid_background` / `liquid_highlight` / `liquid_melt`, `map_fills_display` / `map_tilted` / `map_background`, `eclipse_flow`, `notifications_background` / `notifications_top`, then the retired per-view `_karaoke` keys, 117 keys), after `glass_background` in that table's order, with the same values and defaults as in `config.json`. A missing or unknown value means the default. Used by that view.
- `motion_artwork` (added): `true` when the unofficial motion artwork lookup is on (the default). A view that plays `track.motion` should stop when this turns `false` (the backend also re-sends the track without `motion`).
- `motion_backgrounds` (added, default `true`): `true` when a view may play `track.motion` behind its lyrics (the "Album art" background); only a real `false` turns it off, and a missing one means `true`. Has no effect while `motion_artwork` is `false`.
- The seven `lights_*` settings use the values and defaults in [config.json](#configjson). The backend saves the Hue pairing separately under `hue`, the Govee lights it found under `govee` (`{"devices": [{"id", "ip", "sku"}]}`), and the Bluetooth strips it found under `bluetooth` (`{"devices": [{"id", "name"}]}`, plus a strip's options when they differ from the defaults: `label`, `order`, `on_stop`, `warmth`, `tint`), in the config file and keeps them out of the WebSocket settings.

### `status` (server → client)

(added) A summary for the settings and home windows. Sent on connect (after `monitors`) and whenever it changes, at most once a second (changes in between are folded into the next one).

```json
{ "v": 1, "type": "status", "source_app": "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App",
  "track_title": "Song", "track_artist": "Artist", "lyrics_status": "synced",
  "audio": "on", "version": "1.2.1", "connected": true,
  "playing": true, "apple_music_open": true, "apple_music_installed": true,
  "apple_music_permission": null, "audio_reason": null }
```

- `playing` (added): the followed track is playing (`false` when paused or nothing is playing).
- `apple_music_open` (added): Apple Music has a Windows media session right now (it is open with a song loaded, playing or paused). The backend always follows Apple Music's session when there is one, so `false` with a track means another player is being followed. `null` until the first read. On a Mac: the Music app is running (with or without a song); only Music is followed there.
- `apple_music_installed` (added): Apple Music for Windows is installed for this user, judged by its package data folder under `%LOCALAPPDATA%\Packages` (read-only, no admin rights or account; checked once a minute). `null` when it can't tell. Best effort: a leftover folder can make it say `true`. On a Mac: the Music app is present.
- `apple_music_permission` (added): `"denied"` when macOS refused Afterglow control of Music (the Automation prompt was answered no, or never answered), `null` otherwise and always on Windows, which has no such prompt. The reader keeps asking Music, so lyrics recover once it is allowed; the home window says so and where to allow it.
- `audio_reason` (added): why `audio` is `unavailable`, in words for the user (on a Mac usually "macOS hasn't allowed Afterglow to record system audio... allow it under System Settings > Privacy & Security > Screen & System Audio Recording"), `null` when audio works or is switched off. The home window shows it under the song.
- On a Mac `source_app` is the Music app's bundle id, `"com.apple.Music"`.

- `source_app`, `track_title`, `track_artist`: `null` when nothing is playing.
- `lyrics_status`: as in `lyrics`.
- `audio`: `on`, `off` (`audio_enabled` is `false`) or `unavailable` (capture failed or the audio library could not load; on a Mac also while the desktop app isn't sending audio or macOS refused it). A failure is retried after a growing wait, so it becomes `on` again by itself once the capture works.
- `version`: the backend's version.
- `connected` is always `true`. `web/shared/client.js` keeps the two apart: its own connection changes are a `status` event shaped `{connected}`, and this message arrives as a `backendStatus` event (and as `message`), never as `status`. The field is there so code that reads `connected` off any message stays correct.

### `monitors` (server → client)

Sent on connect and whenever monitors are plugged in or out, rearranged, or `config.json` changes.

```json
{
  "v": 1, "type": "monitors", "all_enabled": true,
  "monitors": [
    { "id": "AUS2489-401af5", "name": "VG249Q3A", "primary": false,
      "x": 2560, "y": 92, "width": 1080, "height": 1920,
      "rotation": 270, "orientation": "portrait", "scale": 1.0,
      "view": "bubbles", "enabled": true, "active": true }
  ]
}
```

- Positions and sizes are physical pixels on the Windows desktop; the main monitor's top-left corner is `0, 0`.
- `active` = `all_enabled && enabled && view != "off"`: whether this monitor should show Afterglow.

### `debug` (server → client, opt-in)

Raw timing data for the test page, sent on each new position report from the player. Only sent to clients that subscribe (see below). Not for views.

- `drift_ms`: how far our position is outside the window this report allows (0 = consistent).
- `seek_threshold_ms`: the tolerance from [Timing](#timing).
- `event`: `""`, `play`, `pause`, `seek` (the estimate moved more than 400 ms), or `adjust` (a smaller correction, pushed right away). In the first 10 s after a resume, a bigger re-center is also `adjust` when the report is within 1.5 s of our estimate: that is the clock settling on when audio really restarted, not a seek.
```json
{ "v": 1, "type": "debug", "source_app": "...", "playing": true,
  "reported_pos_ms": 83000, "reported_age_ms": 412, "reported_live_ms": 83412,
  "predicted_ms": 83390, "drift_ms": 0, "event": "", "seek_threshold_ms": 25,
  "at_ms": 1764700000123 }
```

### `lights` (server → client, opt-in)

```json
{ "v": 1, "type": "lights", "provider": "hue", "state": "connected",
  "bridges": [{ "id": "001788fffe123456", "name": "Hue Bridge", "host": "192.168.1.20" }],
  "bridge": { "id": "001788fffe123456", "name": "Hue Bridge" },
  "targets": [{ "id": "room:abc", "name": "Living room", "kind": "room", "lights": 4 },
              { "id": "light:def", "name": "Desk lamp", "kind": "light", "lights": 1 }],
  "error": null,
  "govee": { "state": "idle", "error": null,
             "devices": [{ "id": "govee:1F:80:C5:32:32:36:72:4E", "name": "Govee Floor Lamp",
                           "sku": "H6076", "ip": "192.168.1.23", "online": true }] },
  "bluetooth": { "state": "idle", "error": null,
                 "devices": [{ "id": "ble:BE:59:82:01:37:65", "name": "ELK-BLEDOM", "online": true,
                               "problem": null, "signal": "strong", "label": "Desk", "order": "rgb",
                               "on_stop": "keep", "warmth": 0.2, "tint": 0.0, "matching": false }] } }
```

Clients subscribed to `lights` get the current state on subscribe and subsequent changes. States are `off`, `searching`, `not_paired`, `press_button`, `connecting`, `connected`, `unreachable`, and `error`. An unreachable saved bridge is retried automatically. Revoked pairing moves to `not_paired` with `unauthorized`.

`govee` (added) is always present and reports the Govee lights independently of the Hue `state`. Its `state` is `idle` or `searching`; `error` is null or one of `not_found` (a scan found nothing: LAN Control is probably off), `port_busy` (another program holds UDP port 4002), or `failed`. Each device's `id` is the target ID to put in `lights_targets` to make it follow the music; `online` is `true`, `false` (not answering; retried automatically) or `null` (not checked yet).

`bluetooth` (added) is always present and reports the Bluetooth LED strips the same way. `error` is null or one of `not_found` (a scan found no strip), `no_bluetooth` (Bluetooth is off or missing) or `failed`. Each device's `id` (`ble:` and the Bluetooth address, or on a Mac its CoreBluetooth UUID) is its target ID; `online` is as for Govee; `problem` is null, `unsupported` (the strip speaks none of the known command sets) or `no_bluetooth`; `signal` is `strong`, `fair`, `weak` (how close it seemed at the last scan) or null. The strip's options (added): `label` is the user's name for it or null; `order` is `rgb`, `rbg` (green and blue swapped) or `grb` (red and green swapped); `on_stop` is `keep` or `off`; `warmth` and `tint` are numbers from -1 to 1 (Match colors; 0 is neutral); `matching` is true while it shows white for Match colors.

`bridges` and `targets` are always arrays. Targets are available while connected and sorted by kind (room, zone, single color light), then by name. `bridge` is null when unpaired. `error` is null or one of `button_timeout`, `not_found`, `unauthorized`, `bad_host`, or `failed`.

### Client → server

```json
{ "v": 1, "type": "set_offset", "lyrics_offset_ms": -250 }
```
Changes the shared lyrics offset for every screen and saves it to `config.json`. Clamped to ±10000.

```json
{ "v": 1, "type": "set_karaoke", "enabled": true }
```

```json
{ "v": 1, "type": "set_karaoke", "singer_level": 25 }
```

Changes the shared Karaoke switch for this app session, how loud the singer is, or both. Send `enabled`, `singer_level` (added), or both together; each is checked on its own, and a message without `enabled` never turns Karaoke on or off. `singer_level` is a whole number from 0 to 100: numbers outside that range are clamped to it, and anything else (a fraction, text, `true`) is ignored. It can be set while Karaoke is off, takes effect without restarting the audio, and is saved as `karaoke_singer_level` in `config.json`. On failure, the backend publishes the off switch and a reason in the `karaoke` message. The legacy per-look `*_karaoke` settings remain accepted and sent for v1 compatibility.

```json
{ "v": 1, "type": "subscribe", "topics": ["debug", "lights"] }
```
Opt-in streams. Each subscription replaces the previous topics for that client. Use an empty list to unsubscribe from both.

```json
{ "v": 1, "type": "lights_action", "action": "discover" }
{ "v": 1, "type": "lights_action", "action": "pair", "bridge_id": "001788fffe123456" }
{ "v": 1, "type": "lights_action", "action": "pair", "host": "192.168.1.20" }
{ "v": 1, "type": "lights_action", "action": "cancel" }
{ "v": 1, "type": "lights_action", "action": "identify", "target": "room:abc" }
{ "v": 1, "type": "lights_action", "action": "forget" }
{ "v": 1, "type": "lights_action", "action": "govee_scan" }
{ "v": 1, "type": "lights_action", "action": "bluetooth_scan" }
{ "v": 1, "type": "lights_action", "action": "bluetooth_identify", "target": "ble:BE:59:82:01:37:65" }
{ "v": 1, "type": "lights_action", "action": "bluetooth_set", "target": "ble:BE:59:82:01:37:65", "label": "Desk", "warmth": 0.2 }
{ "v": 1, "type": "lights_action", "action": "bluetooth_match", "target": "ble:BE:59:82:01:37:65", "on": true }
{ "v": 1, "type": "lights_action", "action": "bluetooth_forget", "target": "ble:BE:59:82:01:37:65" }
```

`discover` searches for bridges. Pair a discovered ID or provide a private LAN IP (RFC 1918 or link-local) or a `.local` name. Press the bridge button within 30 seconds. `cancel` (added) stops a pairing wait (`press_button`) without changing an existing pairing; it does nothing in other states. `identify` blinks the lights in the target, and `forget` restores synced lights before removing the pairing. `govee_scan` (added) looks for Govee lights for about two seconds; the result is in `lights.govee`. `bluetooth_scan` (added) looks for Bluetooth strips for about six seconds; the result is in `lights.bluetooth`. The other `bluetooth_*` actions (added) name a strip from `lights.bluetooth` as `target`: `bluetooth_identify` shows red, green and blue on it; `bluetooth_set` changes any of its options (`label`, an empty one clears it; `order`; `on_stop`; `warmth`; `tint`), and invalid ones are ignored; `bluetooth_match` with `on` true shows white on it until `on` false (or five minutes); `bluetooth_forget` takes it off the list. The state is reported through `lights`.

```json
{ "v": 1, "type": "control", "action": "seek", "position_ms": 61000 }
```
(added) Controls the player: `action` is `play_pause`, `next`, `previous`, `seek`, `shuffle` (turns shuffle on/off), `repeat` (cycles none → list → track → none), or `volume`. `position_ms` is only for `seek`; it is clamped to the song (0 to `duration_ms`). Unknown actions, a seek without a number, and anything the player refuses are ignored (no error is sent back). The resulting play/pause/seek arrives as a fresh `playback` message within a fraction of a second; check `playback.controls` to see which buttons to show. A `seek` is still sent to the player when `controls.seek` is `false` (the player decides), but views only offer seeking when it is `true`. To test whether Apple Music takes a seek anyway: pause it, then run `tools.probe_controls --try-seek`, which (only for Apple Music, only while paused) seeks about 5 s away and back to the exact original position and prints what each call returned and where the position ended up.

```json
{ "v": 1, "type": "control", "action": "volume", "level": 0.42 }
```

`volume` sets the player's own volume. The backend clamps a finite numeric `level` to 0–1 and ignores missing or invalid levels and requests made while `controls.volume` is false.

```json
{ "v": 1, "type": "set_settings",
  "settings": { "glow_style": "pulse", "glow_border_px": 5,
                "monitors": { "AUS2489-401af5": { "view": "neon", "enabled": true } } } }
```
(added) Changes any subset of `lyrics_offset_ms`, `lyrics_kpoe` (a bool), `reduced_motion`, `glow_enabled`, `glow_style`, `glow_border_px`, `glow_brightness`, `glow_beat_sensitivity`, `motion_artwork`, `motion_backgrounds`, `bubbles_header`, `bubbles_background`, `bubbles_place_card` (a bool), `bubbles_map_moments` (a bool), `lyrics_text_scale` (a number 0.75 to 1.5), `lyrics_text_scale_views` (an object of view folder name to a number 0.75 to 1.5, or `null` to remove that view's entry; the entries are merged into the saved ones, so `{"bubbles": 1.2}` leaves the other views alone; an unknown view or a bad value rejects the whole object), `accent_color` (`"album"` or a lower-case `"#rrggbb"`), `bubbles_clock_font`, `bubbles_song_font`, `kinetic_background`, `constellation_background`, `ribbon_background`, `neon_background`, `cascade_background`, `lens_background`, `glass_background`, `liquid_background`, `album_background`, `lyrics_font`, `lyrics_align`, `lyrics_extra`, `controlbar_hide`, `controlbar_position`, `controlbar_size`, `render_quality`, each view's look options (see [Each view's look options](#each-views-look-options); a color option takes a lower-case `"#rrggbb"`), `all_monitors_enabled`, and per-monitor `view` / `enabled` under `monitors` (keyed by monitor ID). Each value is checked on its own: a wrong type or an out-of-range value (e.g. `glow_border_px: 9`) is rejected and logged, and the rest still apply; `lyrics_offset_ms` is clamped to ±10000 like `set_offset`. Unknown keys and unknown monitor IDs are ignored. The result is saved to `config.json` (written to a temporary file and swapped in, keeping keys Afterglow doesn't know) and every client then gets the resulting `settings` and `monitors` messages, even when nothing changed, so a settings window can always resync from them. `set_offset` keeps working. The settings window's glow presets are one `set_settings` message with the three glow numbers (`glow_brightness`, `glow_beat_sensitivity`, `glow_border_px`): Calm 0.6 / 0.3 / 5, Normal 1.0 / 0.7 / 6 (the defaults), Lively 1.0 / 1.0 / 8. There is no preset key; the window shows "Custom" when the numbers match none of them.

The seven `lights_*` settings can also be changed with `set_settings`. Use `lights_action` to manage the backend-owned pairing.

Send a `song_offsets_ms` object in `set_settings` to update individual songs. For example, this shows the made-up song “Folded Sky” 0.5 s earlier on every lyric view.

```json
{ "v": 1, "type": "set_settings",
  "settings": { "song_offsets_ms": { "paper band\nfolded sky": 500 } } }
```

Use `0` or `null` for a song to remove its entry. Other saved songs keep their values. In the lyric view's settings, open **This song**, or use the timing controls beside playback in the Afterglow home window. **Earlier** and **Later** move lyrics by 0.1 s. In the desktop app, **Ctrl+Alt+,** (comma) moves lyrics earlier and **Ctrl+Alt+.** (period) moves them later (**Ctrl+Option** on Mac).

### `audio` (server → client)

```json
{ "v": 1, "type": "audio", "level": 0.42, "beat": true, "spectrum": [0.8, 0.6, "... 24 values"],
  "tempo": 121.5, "next_beat_ms": 494, "energy": 0.83 }
```

About 30 per second, from system audio loopback (whatever plays on the default output device), to drive the glow and audio-reactive views.

- `level`: 0..1, smoothed and normalized to recent loudness. 0 in silence or when there is no output device.
- `beat`: `true` on the frame of a beat; at most one every 250 ms. Before the beat clock (`afterglow/rhythm.py`) has locked on, that is the frame where a low-end (kick/bass) onset is detected. Once it has locked on (usually one to three seconds into a steady beat), it is the frame nearest each predicted beat: on time, steady, and not set off by a fill between beats. The clock follows the onsets of the whole mix (drums, bass, chords), not only the kicks. A few beats with nothing on them (a breakdown) let it go, and detected onsets take over again.
- `tempo` (added): the beat clock's tempo in beats per minute, 50 to 200, or `null` until it has locked on.
- Song tempo lookup: while the audio runs, the current song's tempo is looked up once on Deezer's public API (`afterglow/tempolookup.py`; only the title and artist are sent, as the search, then the matching track's id; no account or key; requests only to `https://api.deezer.com`). The listing must match the title, artist and length (within 2 s), as for lyrics. A listed tempo starts the beat clock at that tempo, so it locks on within a second or two and can't settle on twice or half of it; the music still decides where the beats fall. If for about six seconds the music names another tempo (not twice, half, 2:3 or 3:4 of the listed one) and hardly repeats at the listed one (a live take, a beat switch), the listing is dropped and the tempo is found by ear. Many songs, mostly new ones, have no listed tempo; then everything works as before. A song with none is asked again after 10 minutes, a failed request after 30 s.
- `next_beat_ms` (added): milliseconds from this message to the next predicted beat, or `null` until locked on. The lights use it to send each command early enough to land on the beat.
- `energy` (added): how loud this part of the song is next to its loudest part so far, 0 to 1, smoothed over about 1.5 s. Unlike `level`, a quiet verse stays low and the chorus reads high.
- `spectrum` (added): 24 levels from 0 to 1, lowest frequency first, on log-spaced bands from 40 Hz to 16 kHz, each smoothed with a fast rise and a slower fall. For meters that follow the music (the Eclipse cover's bars) instead of the overall loudness. All zeros in silence, with no output device, and in the level-0 message when capture pauses. A client without it (an older backend) uses `level`.
- Capture runs only while at least one client is connected (or the lights follow the beat: `lights_beat` on, with lights selected) **and** a song is loaded (`track` is not `null`); when nothing is loaded it is released and no `audio` messages are sent. It does not run at all when `audio_enabled` is `false` in `config.json`. If capture fails, the backend logs it once and carries on without audio.
- Frames are not queued: a client that can't keep up skips frames instead of falling behind.
- On a Mac the backend can't hear system audio itself: the desktop app captures it and sends it in on `/audio-in` (next section). The analysis and these messages are the same as on Windows.

### Audio from the desktop app: `/audio-in` (added)

A second WebSocket, `ws://127.0.0.1:<port>/audio-in`, for the desktop app on a Mac (`electron/audio/`, `electron/lib/audiofeed.js`). Views don't use it. Same origin rule as `/ws`. On the server side, `afterglow/audiofeed.py` turns it into the audio source that `afterglow/audio.py` analyses.

Server → app, on connecting and whenever it changes:
```json
{ "v": 1, "type": "audio_capture", "on": true }
```
`on: true` while the backend wants audio (a client is connected to `/ws`, a song is loaded and `audio_enabled` is on); the app captures only then.

App → server:
- **Binary frames**: system audio samples, 32-bit float, little-endian, mono, 48000 Hz, any length (the app sends 512 samples, about 11 ms, per frame). Samples that arrive while `on` is `false` are dropped.
- ```json
  { "v": 1, "type": "audio_capture_state", "state": "capturing" }
  ```
  `state`: `capturing` (samples are flowing), `stopped`, `denied` (macOS refused: the audio arrives already ended) or `failed`. While it is `denied` or `failed`, or while no app is connected, the backend treats audio as having no device (level 0) and `status.audio` is `unavailable`.

### HTTP

- `GET /health`: `{"app": "afterglow", "version": "1.4.0", "build": "…"}`; `version` is the release (`afterglow/__init__.py`) and `build` says which code is running (`source:…` from the repo, `frozen:…` in an installed copy, or whatever `AFTERGLOW_BUILD_ID` says), so a stale development backend is told apart instead of reused. Fields are only ever added. The mock feed answers `{"app": "afterglow", "mock": true}` instead. The desktop app reuses a server already on its port only if it answers this with its own build; any other program there is reported as "Port N is in use by another program".
- `GET /art/<hash>.jpg`: album art (content-addressed, cached forever)
- `GET /motion/<file>.mp4`: motion artwork videos (unofficial, only while `motion_artwork` is on; only files listed in the motion cache; Range requests supported; long cache lifetime)
- Everything served from `web/` (views, shared modules, the test page) carries `Cache-Control: no-cache`, so the browser revalidates each time (a cheap 304 when unchanged) and an updated view is picked up at once
- `GET /test/`: the test page
- `GET /views/<name>/`: the views (`album_art` is in `views/album/`)
- `GET /shared/...`: shared browser modules

### Security

The server listens on `127.0.0.1` only by default. WebSocket connections (`/ws` and `/audio-in`) from web pages are accepted only if the page was served by this backend itself: `http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>` or the configured host and port. Pages from the internet, `null` origins and pages on any other local port (another local web app or dev server) are refused, so neither a website you visit nor some other program's local page can read or control Afterglow. Clients that send no `Origin` header (the desktop app's main process, Python tools, tests) are accepted.

Development only: `AFTERGLOW_DEV_ORIGINS` (environment variable) adds exact origins, comma-separated, e.g. `AFTERGLOW_DEV_ORIGINS=http://127.0.0.1:5173` for a view served by a separate dev server. Leave it unset otherwise.

Views honour the `?ws=<url>` query parameter (point a page at another feed, e.g. a mock on another port) only for `ws://` or `wss://` URLs on `127.0.0.1`, `localhost` or `[::1]`; any other `?ws=` is ignored and the page uses its default feed.

## Timing

**What Apple Music reports.** Whole seconds, rounded down, on a timer of about 1025 ms. Each timer report carries the position at the *previous* report's time ("one report stale"); reports caused by an event (track start, resume, pause, seek) carry the position at their own time. A track's audio starts at its first "0 s" report; the next report still says 0 s about 1.25 s later because it is stale. Read at face value the reports put the position about 1 s behind the audio, and they disagree with each other by up to 90 ms. Read as stale, every stretch agrees to within a few ms and matches the PC's audio output to within ±40 ms (measured against the system audio at 4 track starts). At a track change the title can arrive with the old track's position, and its duration, for a moment.

**How the backend estimates the position.** Each report narrows the true position to a 1-second window; the clock keeps the recent windows that agree and aims at the middle of their overlap (at a track start: the start). One disagreeing report is ignored unless it is 200 ms or more off (a seek, followed at once). Two agreeing reports showing a small shift are slewed. The position sent to views is a continuous line, `position_ms` at `sampled_at_ms` moving at `rate`; corrections change `rate` by up to ±10% instead of jumping. There is no backward correction in a track's first 5 s, and none within the 25 ms noise band. For 3 s after a track change, reports on the old track's timeline are ignored, and a duration equal to the old track's is not used (nor the lyrics looked up with it) unless it is still reported after those 3 s. Apple Music is recognized by its app id, so its reports are read as stale from the first one; players that report exact positions are taken as they are.

**Limits.** After a seek, the new position is known only to within ±0.5 s until the reports slide across a second boundary (up to about 40 s), and a seek under about 0.5 s may not show for that long. The clock follows the music leaving the PC: Bluetooth headphones add their own delay (often 150-250 ms), which `lyrics_offset_ms` corrects (negative = later).

**Late track starts.** Sometimes Apple Music for Windows sends a track's first "0 s" report about 1 s before the audio starts. It then reports "0 s" a third time, about 2.2 s after the start instead of moving on at about 1.2 s. The clock then places song time 0 just before the first timer report and steps back once (labelled `adjust`, nothing is sung yet). Measured late starts were 0.96-1.25 s; one 0.3-0.8 s late would be read as about 1 s late.

**Seeking Apple Music (Windows).** Apple Music ignores seeks sent through Windows' media controls, but its progress slider (the main window's and the mini player's) is a UI Automation slider whose value is the position in whole seconds, and setting it moves the song like a drag does. So a `seek` for Apple Music on Windows sets that slider (afterglow/platform/windows/scrubber.py), rounded to whole seconds. It works with the window minimised, never focuses or raises Apple Music, never moves the mouse and never sends keys; the calls run on a worker thread of their own, only the newest of queued seeks is sent, a seek that waited more than 2 s for the worker is dropped, and a slider that went away (Apple Music closed, restarted or rebuilt its window) is looked for again (less often while it stays missing). While seeking this way, Apple Music reports a brief pause and resume and a short burst of mixed positions, like a drag (the clock handles it as below). Known risk, not yet understood: in a test with four seeks 2 s apart, Apple Music was left paused after the last one. Views send one seek per release of the bar. `tools.probe_controls --uia` shows the slider (read only); `--try-uia-seek` seeks 5 s away and back through it, only while Apple Music is paused.

**Scrubbing (Windows).** While Apple Music's progress bar is dragged, reports come every 15-20 ms, mixing the dragged and the old position; the last one carries the release position at its own time, and the audio restarts from it about 0.2 s later. A report under 300 ms after the previous one that is far off the clock (or the third such report in a row, after a track's first 5 s) is taken as a drag: the clock holds its line until the burst ends, then steps once to the release position (a `seek`).

**Seek re-reports.** Apple Music on the Mac (streamed songs) reports a seek's position at once, then 0.4-0.7 s later re-reports it 0.4-0.6 s earlier. A step back of at most 750 ms within 1.5 s of a seek is taken as part of it: the clock follows it but labels it `adjust`, so views hold the lyrics for that moment instead of jumping back.

**Clock jumps, sleep and gaps.** Everything above is on the PC's wall clock, the clock Apple Music stamps its reports with and views extrapolate with. Each poll the backend compares the wall clock with the monotonic clock; a jump of 100 ms or more (time sync, a manual change) moves the playback clock, the poll loop's own timers and any report made before the jump onto the new time, and views are re-anchored at once. No poll for 30 s or more while playing means the PC slept (or hung): the position is held where it was instead of having run on through the sleep, and the next report made after the gap places it again, as a `seek`. When Apple Music gives no timeline for over 2 s the backend says "nothing playing"; if the same song comes back within 20 s the clock carries on from its estimate instead of starting over.

**Joins and missed starts.** A first report seen mid-song is read as a timer report (one report stale). If the next one, a timer period later, carries the same whole second, the first was an event's (fresh, at its own time) and the clock steps back about a second. A first "0 s" seen is read as the song's start report; if the next one comes on the timer's cadence (not ~1.2 s later) and already says "1 s", the start report was missed and the song began about 1.2 s earlier: the clock steps forward.

**Drift suite.** `.venv\Scripts\python -m mock.drift` replays every tricky case (late starts, joins, drags, seeks, pauses, skips, missing or stale timelines, clock jumps, a busy machine, sleep) through the real engine and clock with a simulated Apple Music, and scores what `client.js` would show against the true position; `tests/test_drift.py` holds a bar per case. How Apple Music itself behaves on waking from sleep, after a clock jump or without a timeline for long was not measured: those cases check that the backend recovers whatever the first reports say. See mock/README.md.

### Lyric timing end to end

How late a lyric shows after it is heard, by part (positive = late), measured December 2026:

| Part | Delay | How it was measured |
|---|---|---|
| Backend clock vs the audio leaving the PC | about 0 to +35 ms (Windows); on the Mac the view runs 6-31 ms ahead of Music's own position | `tools.replay_samples --describe` on recordings with audio; the Mac session's live probe |
| Audio leaving the PC to the ear | about −10 to −30 ms with wired speakers or headphones (the music is heard after the clock's moment); Bluetooth −150 to −250 ms | not measured here (needs a microphone); typical figures |
| Screen | about +25 to +40 ms at 60 Hz, +8 to +12 ms at 240 Hz | typical figures for a browser frame to reach the screen |
| The view itself | words inside a line −26 to +19 ms; the start of a new line +44 to +76 ms (neon +8), the same for both lyric sources | `tests/latency` (`npm test` in that folder), mock feed |
| The lyric file | LRCLIB vs AMLL: −30 ms on average (LRCLIB slightly earlier), but ±100 ms from song to song | `tools.lyric_source_offsets` |

So without a correction a new line showed about 90 ms after it was heard on a typical 60 Hz screen with wired audio, and the words inside a line about 30 ms after. People notice lyrics that come late (from about 45 ms) much sooner than lyrics that come early (from about 125 ms), so the views add a built-in lead of **80 ms** to the lyric position (`LYRICS_LEAD_MS`, `web/shared/client.js`): line starts land near 0, words 40-75 ms ahead. One value for every view and both sources: the sources differ by less than the song-to-song spread, and the views' differences are their own entrance animations. `lyrics_offset_ms` stays a fine adjustment on top (Bluetooth: about −200).

**Tools.** `tools.record_smtc --audio` records reports plus the audio level (to `%LOCALAPPDATA%\Afterglow\recordings`; contains song titles, don't commit). `tools.replay_samples <files> --describe --seeks 10` replays them through the old and new clock and prints steps, stalls/bursts, error and seek-follow times. `tools.lyric_source_offsets --songs 400` compares LRCLIB's line times with AMLL's on a sample of the public AMLL database (numbers only, nothing saved, needs the network). `tests/latency` (in that folder: `npm install` once, then `npm test`) measures each view's own delay, for word-synced and line-synced lyrics.

## Project layout

```
afterglow/            Python backend
  __main__.py         entry point (python -m afterglow)
  smtc.py             reads Windows media controls; prefers the Apple Music session
  clock.py            position estimate from whole-second reports; seek/pause handling
  color.py            album color and palette (Pillow)
  monitors.py         monitor detection (no admin)
  config.py           config.json
  engine.py           polling, state, lyrics lookups, and pushing messages
  lyrics.py           provider chain, LRCLIB lookup, LRC parser, lyrics cache
  lyrics_amll.py      AMLL TTML DB provider (index lookup, TTML parser)
  lyrics_kpoe.py      Optional KPoe provider (LyricsPlus v2 lookup, line and syllable timing)
  lyrics_netease.py   Optional NetEase provider (yrc word-level and lrc line-level lookup)
  motion_art.py       unofficial Apple Music motion artwork lookup and cache (on by default)
  audio.py            system audio level and beat detection (WASAPI loopback)
  audiofeed.py        the macOS audio source: samples the desktop app sends to /audio-in
  trackinfo.py        track id, "Artist — Album" split
  protocol.py         message format v1 (source of truth)
  server.py           FastAPI HTTP + WebSocket server, audio broadcast
  platform/           the only code that talks to the operating system: windows/ (media session, monitors, audio, process), macos/ (Apple Music, monitors, the app-fed audio; see docs/mac-port.md)
  smtc.py, monitors.py  one-line shims for the old import paths
web/views/<name>/     the views: kinetic, bubbles, constellation, ribbon, neon, cascade, lens, aura, glass, notifications, liquid, map, eclipse, vinyl, album
web/shared/           browser modules shared by views (feed client, lyric timing, icons, places, framecap.js = 60 fps cap, prefs.js = text size / accent color settings, cursor)
web/test/             test page
electron/             desktop app (see electron/README.md)
  home/               the home window
  overlay/            the glow border (see electron/overlay/README.md)
  audio/              macOS system audio capture for the backend (hidden window, Electron loopback)
mock/                 mock feed with made-up songs (see mock/README.md)
packaging/            Windows installer build and test (see packaging/README.md)
tools/                measure_drift.py, replay_samples.py, build_places.py, lyrics_coverage.py, probe_controls.py, record_smtc.py, lyric_source_offsets.py
tests/                Python (pytest) and JavaScript (node --test) tests
  visual/             screenshot tests of every view (Playwright)
  latency/            lyric display delay tests
  perf/               performance measurements
docs/mac-port.md      what a Mac port needs and what is done
```

## Mac

Afterglow runs on macOS 13 or later with the Music app, from a disk image (`Afterglow-Mac.dmg` for Apple silicon, `Afterglow-Mac-Intel.dmg` for Intel); see [First run](#first-run). The backend reads and controls Music through AppleScript and detects monitors through CoreGraphics (`afterglow/platform/macos/`). System audio comes through the desktop app (Electron's loopback capture, a Core Audio tap, macOS 14.2 or later), which sends it to the backend on `/audio-in`; macOS asks once whether the app may record system audio: allow it (System Settings > Privacy & Security > Screen & System Audio Recording, "System Audio Recording Only", if you said no). A development copy started from a terminal runs the capture as a small separate Electron app, and that is what macOS names in the prompt ("Electron"); electron/README.md "Mac" explains. The backend alone (`./run.sh`) has no audio (`status.audio` is `unavailable`). The first time it reads Music, macOS asks whether the app running it (Terminal, or Electron) may control Music: allow it. What works, what doesn't and the plan are in [docs/mac-port.md](docs/mac-port.md).

## Roadmap

1. ✅ Backend + test page (final eye check against Apple Music pending)
2. ✅ LRCLIB synced lyrics, `[` / `]` offset keys
3. ✅ Kinetic type view (Electron, one window per monitor)
4. ✅ Album art view
5. ✅ Bubbles view
6. ✅ Constellation view, plus ribbon and neon views
7. ✅ Glow overlay (orbit and pulse, presets in the settings window)
8. ✅ Home window, Start/Stop full screen, settings window, text size, accent color and glow presets
9. ✅ Windows installer (`packaging\build.ps1`)
10. Mac port: backend, desktop app, system audio and a Mac installer done; more multi-display checks still to do (see [docs/mac-port.md](docs/mac-port.md))

## License

Afterglow is MIT licensed: see [LICENSE](LICENSE). You can use, change and share it, including in your own and in commercial projects, as long as the copyright notice and the permission notice stay with it; there is no warranty.

The third-party software Afterglow ships is listed with its license in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), and every one of those licenses is reproduced there in full: CPython and the C libraries it links, the Python and npm packages, PyInstaller's bootloader with its exception, and the icons and styles of the web views. The Windows installer and the two Mac builds do not carry the same code, and the file says so where it matters: the Mac builds freeze python.org's CPython rather than PCbuild's, and NumPy's and Pillow's macOS wheels bundle different libraries from their Windows ones (Pillow's macOS builds link the X11 libraries, its Windows ones do not). `tools/build_notices.py` writes the file from the pinned dependency lists and from the pinned wheels themselves, one per platform, so a text never describes a version or a platform it did not come from; the versions of CPython's C libraries and the few texts no wheel carries live in [licenses/](licenses), with their provenance. Chromium's notices are the `LICENSES.chromium.html` that ships with Electron, Electron's own license file ships as `LICENSE.electron.txt`, and the web views' license files (Lucide's, Feather's, Stanza's, and the LaTeX Project Public License TeX Gyre Heros is used under) are reproduced from the repository. The Map view's place data comes from [GeoNames](https://www.geonames.org) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
