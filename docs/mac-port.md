# Afterglow on a Mac: what works, what doesn't, what to do

> **Status (2026-12-03, on the Mac): the Mac backend is written and checked against Music playing.** `afterglow/platform/macos/` has the Apple Music reader (AppleScript, option A of 2.1), monitors through CoreGraphics (2.4, points x each display's own scale, so `electron/lib/match.js`'s non-Windows rule matches), `cache_dir` = `~/Library/Caches/Afterglow`, `stdin_read_pending` = `False`. System audio: 2.3 option C, done and checked live the same day (see the audio note below). `requirements.txt` has the `pyobjc` lines, `run.sh` exists, the Electron home/settings windows recognise `com.apple.Music` as Apple Music, and the Windows-only tests skip on a Mac. Tests: `tests/test_platform_macos.py`.
>
> What the live check found (a streamed Apple Music song, macOS 27.2):
> - **Music answers about one Apple event per screen frame (16.7 ms)**, the same from `osascript`. So a read is three events (position, state, the track's whole property record): about 47 ms. Shuffle/repeat are read every 2 s and after their controls.
> - **NSAppleScript on a background thread lost about 1 reply in 60** (the call waited out its 2 s timeout); on a main thread none in 334, through `osascript` none in 140. So the scripts run on the main thread of a helper process (`script_host.py`, started by the backend, exits with it). A frozen build starts it as `<backend> --macos-script-host` (`afterglow/__main__.py`): the packaging work must keep that working.
> - **Position:** `player position` is exact to the millisecond; successive reads move 1:1 with the wall clock within +-5 ms. Through the backend, the clock's drift over 63 samples: median 0 ms, one outlier of 139 ms.
> - **Artwork works for a streamed (non-library) track** (1200x1200 JPEG, 81 ms), so decision 3 below isn't needed.
> - **Permission:** the first reads wait for the Automation prompt (they time out after 2 s each until it is answered), then work.
> - **Lyrics** came through (LRCLIB, synced), art served, status correct.
>
> - **Controls, sent to Music live:** play/pause, next, previous, seek, shuffle and repeat all work (each 16-34 ms). "Previous" is Music's "back track": within the first seconds of a song it goes to the previous song, later it restarts the song. Through the backend's websocket, pause/resume/seek show up as a playback change 130-260 ms after the request.
> - **Seeking a streamed song:** Music reports the new position at once, then about 0.7 s later reports it about 0.63 s earlier (seen on both a forward and a backward seek), presumably while the stream buffers. The clock follows that as a second small "seek", so the lyrics step back once by about 0.6 s. Music's own behaviour, not the reader's; worth a look in the clock (e.g. treat a small backward re-report within a second of our own seek as part of it) if it shows in the views.
>
> **Electron (2.7), done the same day:** lyric windows use simple full screen (no Spaces), the glow is allowed over the menu bar, a menu bar template icon, a Mac app menu (⌘, ⌘Q), Dock click opens the home window, a notification instead of the tray balloon, Mac wording and ⌃⌥ key symbols in the home and settings windows, "Open at login" for a packaged app only. Checked live on one built-in display with the real backend: home window, start full screen, kinetic view with live lyrics, glow at the right place, settings, Esc and the View menu out of full screen. Details: electron/README.md "Mac".
>
> **Audio (2.3 option C), done the same day:** the Electron app captures system audio (a hidden window, `getDisplayMedia` answered with Electron's `audio: 'loopback'`, a Core Audio tap on macOS 14.2+) and sends float32 mono 48 kHz samples to the backend's new `/audio-in` WebSocket; `afterglow/audiofeed.py` is the macOS audio `Source`, so `afterglow/audio.py`'s analysis and the `audio` messages are unchanged and the views and glow needed no changes. Capture runs only while the backend wants audio (song loaded, view connected). Measured live: 30 messages/s, level following the song, about 2 beats/s on hip-hop, the Pulse glow moving (brightness 0.53-1.00, 46 flares in 22 s); about 25 ms from speaker to analysis on average, no empty ticks. What it needs and what was found:
> - **Permission ("System Audio Recording")** belongs to the *responsible* app and needs `NSAudioCaptureUsageDescription` in its Info.plist. Without it nothing fails: the audio track arrives already ended (the app reports `denied`, `status.audio` = `unavailable`).
> - **Responsible-app conflict in a development copy:** Terminal has the Apple-events key but not the audio key; the development Electron.app has the audio key but not `NSAppleEventsUsageDescription`, so started on its own (`open`) it can never control Music (-1743, no prompt). Fix: `npm start` keeps the app under the terminal (Music works as before) and runs only the capture as a second, windowless Electron app through `open -n -g -a Electron.app` (`electron/lib/audiohelper.js`, `electron/audio/helper.js`). macOS asked once for "Electron" (the first request waited about 5 s for the answer; after that it is remembered, 120 ms).
> - **Packaged app:** captures in-process; Afterglow.app needs both `NSAudioCaptureUsageDescription` and `NSAppleEventsUsageDescription`. Not checked in a packaged build yet.
> - getDisplayMedia needs a video source too: the capture window's own frame (`video: request.frame`), so no Screen Recording permission is involved. Chromium's voice processing is turned off in the constraints (it was on by default: echo cancellation, noise suppression, auto gain, mono).
>
> **Still open:** more than one display (2.4/2.7, mixed Retina setups); the developer tools (2.10); packaging, signing (4.3).
>
> **Earlier (2026-12-03, on the PC): the platform boundary is in place.** The backend now reaches the operating system only through `afterglow/platform/` (section 3's layout; `afterglow/smtc.py` and `afterglow/monitors.py` are one-line shims for the old import paths). The Windows code moved unchanged; checked on the PC with identical monitor IDs, the real reader and the real backend before and after. `import afterglow.engine` no longer needs winrt, and on a non-Windows system the backend starts with nothing playing, no audio and no monitors.
>
> **Left for the Mac** (fill in `afterglow/platform/macos/__init__.py`, whose functions are stubs that raise `NotImplementedError` pointing here): the Apple Music reader and `apple_music_installed` (2.1/2.2), monitors (2.4), `cache_dir` (`~/Library/Caches/Afterglow`; until then it falls back to the old `~/AppData/Local` path, 2.5), audio capture (2.3, or leave it off), and `stdin_read_pending` (just `return False`). Not done at all: the Electron changes (2.7), `run.sh` (2.8), `pyobjc` lines in `requirements.txt` (the Windows-only packages already carry `sys_platform == "win32"` markers, 2.9), the developer tools that still import `afterglow.smtc` (2.10), and `test_controls.py`, which tests the Windows reader and should be skipped on a Mac.

Status: investigation only (read from the code on the PC, nothing run on a Mac). Where a claim is a guess about macOS rather than something I checked in this repo, it says **unsure**. Nothing here is built yet.

## The short answer

"It all has to be run on a Mac" is only partly true.

- Most of Afterglow (the seven views, the lyric lookup, the timing clock, the server, the mock feed, most tests) is plain Python and plain web code and runs on any computer. You can see all of it working on a Mac, against the mock, on day one.
- Four things are Windows-only and need a Mac equivalent: **reading what Apple Music is playing**, **listening to system audio** (for the beat), **detecting monitors**, and a handful of **Electron window/hotkey/startup details**.
- Today the real backend does not even start on a Mac: it imports Windows-only code at start-up (`afterglow/engine.py` imports `afterglow/smtc.py`, which imports `winrt`; `afterglow/__main__.py` imports `afterglow/monitors.py`, which raises an error on anything but Windows). The mock feed does not import the backend, so it starts fine.
- Roughly 60% of the porting work can be done now on this PC (a clean "platform boundary", about a day, no behaviour change). The Mac-specific parts (Apple Music reader, monitors, audio, window behaviour, signing) can only be written and tested on a Mac.

---

## 1. What already works on any computer

Evidence is "no Windows-only imports or APIs in the file". I searched every file for `winrt`, `ctypes`, `windll`, `msvcrt`, `win32`, `LOCALAPPDATA`, `os.name`, `sys.platform`.

| Piece | Files | Why it is portable |
|---|---|---|
| The seven views and the test page | `web/views/*`, `web/test/` | Plain HTML/CSS/JS. Only soft spots: fonts name "Segoe UI" first, then fall back to `system-ui` (San Francisco on a Mac), so text looks slightly different, not broken (`web/views/*/*.css`). |
| Shared browser modules | `web/shared/*.js`, `web/shared/data/` | Pure JS (client, timing, cursor, icons, places). |
| Lyric lookup (AMLL + LRCLIB) | `afterglow/lyrics.py`, `lyrics_amll.py` | Only `httpx`, `yaml`. One Windows habit: the cache folder (see section 2.5). |
| Motion artwork lookup | `afterglow/motion_art.py` | `httpx` only; same cache-folder habit. |
| Position clock | `afterglow/clock.py` | Pure maths, no imports beyond `collections`/`dataclasses`. |
| Protocol, colour, track IDs | `afterglow/protocol.py`, `color.py`, `trackinfo.py` | Pure Python (+ Pillow). |
| Config file | `afterglow/config.py` | Plain JSON next to the repo; `os.replace` works everywhere. |
| Server | `afterglow/server.py` | FastAPI/uvicorn. Its one Windows function, `stdin_read_pending`, returns `False` immediately when `os.name != "nt"`, which is harmless. |
| The mock feed | `mock/feed.py` | Does not import the backend. Already has a non-Windows keyboard path (`termios`) beside the Windows one (`msvcrt`). Needs `ffmpeg` only for `--motion`. |
| Electron app core | `electron/main.js`, `lib/*`, `settings/*`, `overlay/*` | `lib/backend.js` already picks `.venv/bin/python` on non-Windows. Windows-specific bits are listed in section 2. |
| Tests | see below | |

Tests that run on a Mac as they are:
- All JavaScript tests, `tests/test_*.mjs` (`node --test`): pure JS.
- Python: `test_clock.py`, `test_config.py`, `test_audio.py` (the signal analysis; `soundcard` is imported lazily inside the capture thread, `afterglow/audio.py`), `test_lyrics_amll.py`, `test_motion_art.py`, `test_mock.py`, `test_lyrics_coverage.py` (probably; it only imports `afterglow.smtc` lazily at `tools/lyrics_coverage.py:202`). Most of `test_core.py` too.
- Electron unit tests (`cd electron; npm test`): they pass explicit `platform: 'win32'` arguments, so they run anywhere.

Tests that fail on a Mac today, only because of the import problem above: `test_engine.py` (imports `afterglow.smtc`), `test_server.py` (imports `afterglow.engine`), `test_controls.py` (uses the real WinRT reader class with fake sessions), and the two or three functions in `test_core.py` / `test_lyrics.py` that import `afterglow.engine` inside the test. After the refactor in section 3 these all run on a Mac, except `test_controls.py`, which tests the Windows reader and should be skipped there.

Also Windows-flavoured but not part of the app: `tests/perf/lib/procsampler.ps1` (PowerShell process sampler), the `taskkill` branch in `tests/latency/lib/harness.mjs`, `run.ps1`, and the screenshot baselines in `tests/visual/baselines/` (rendered with Windows fonts, so they would differ on a Mac; regenerate there).

---

## 2. Every Windows-only piece

Difficulty: easy (an hour), medium (a day), hard (several days, or needs decisions).

### 2.1 Reading the now-playing track and position: `afterglow/smtc.py` (hard, the big one)

What it does on Windows: `MediaReader` (class) uses Windows' System Media Transport Controls through `winrt` packages (`requirements.txt`: `winrt-Windows.Media.Control` etc.).
- `start()` / `pick_session()`: gets the session list, prefers the one whose app id contains "applemusic", else the current one.
- `read()`: title, artist, album, duration, position, `last_updated_time` (a timestamp saying how fresh the position is), playing/paused, which controls the player allows, shuffle, repeat.
- `control()`: play/pause, next, previous, seek, shuffle, repeat.
- `read_thumbnail()`: the album art bytes (`engine.py` `_refresh_art` turns them into a cached JPEG and picks colours).
- The engine only touches the reader through `read()`, `control()`, `read_thumbnail()` and the `MediaSnapshot` fields (`engine.py` lines about 247, 354, 636), so a Mac reader needs to provide exactly those.

Mac options for Apple Music (the Music app):

| Option | How | Good | Bad |
|---|---|---|---|
| **A. AppleScript to the Music app** (recommended start) | `tell application "Music"`: `player state`, `player position`, `current track` (`name`, `artist`, `album`, `duration`), `shuffle enabled`, `song repeat`; commands `playpause`, `next track`, `previous track`, `set player position to`. Run via `osascript`, or in-process with PyObjC's `NSAppleScript` / ScriptingBridge. | Public, documented, stable for years. Does everything the reader needs including controls and seek. | The first call shows a permission prompt ("wants to control Music"); the user must allow it. Position has no "last updated" timestamp, so the reader would stamp it "now minus the call's latency"; `clock.py` already has a path for players that do not timestamp (`smtc.py` `_pos_seen`), but accuracy has to be **measured on a Mac** with `tools/measure_drift` equivalents. A spawned `osascript` costs tens of ms; in-process scripting is cheaper (**unsure** of exact numbers). |
| **A+. Same, plus the Music app's notification** | Music posts a system "playerInfo" notification (`com.apple.Music.playerInfo`) on every track/state change with title, artist, album, total time, player state (**unsure** of the exact keys). | Instant track-change detection without polling. | Carries no live position, so it only supplements A. Needs PyObjC. |
| **B. MediaRemote (private framework)** | The system's "Now Playing" database, what the menu-bar widget reads. Works for any player, and has timestamps like Windows. | Closest to how Windows works today. | Private, unsupported by Apple. Reports say macOS 15.4 and later stopped letting normal apps read it; the open-source `mediaremote-adapter` project works around it by routing calls through `/usr/bin/perl`, which has the entitlement ([project](https://github.com/ungive/mediaremote-adapter), [forum report](https://forum.keyboardmaestro.com/t/beware-upgrading-to-macos-15-4-if-you-need-now-playing-data/40285)). I found no official Apple statement. Could break in any macOS update. |

Recommendation: **A (with A+ later)**. It is the only one that is documented, and Afterglow only needs Apple Music, not every player (the Windows version's "any player" fallback would be lost, an acceptable trade).

Album art on a Mac: AppleScript exposes `artwork 1 of current track` as raw image data for library tracks. **Unsure** whether it works for streamed (non-library) tracks; if not, the fallback is the iTunes Search API artwork URL, which is a new data source at runtime (the repo already uses it only in `tools/lyrics_coverage.py`), so that is **your call** per the project's no-new-unofficial-source rule. Test early on a Mac.

Needs: Automation permission (macOS asks once); in a packaged app, `NSAppleEventsUsageDescription` in Info.plist and the Apple-events entitlement. No signing needed for a local dev run.

### 2.2 Album art thumbnails

Same file: `MediaReader.read_thumbnail` (WinRT `Buffer`, `InputStreamOptions`). Replaced as part of 2.1. Easy once 2.1 exists. The rest (`engine._store_art`, `color.py`) is portable.

### 2.3 System audio level and beat: `afterglow/audio.py` (medium to hard)

What it does: `LoopbackCapture._run` / `_capture_default` use the `soundcard` library to record the default output device's WASAPI loopback ("what the speakers play"), following device changes. `_com_init` calls `ctypes.windll.ole32.CoInitializeEx` (Windows COM). The analysis (`LevelMeter`, `BeatDetector`, `Analyzer`, `audio_stream`) is pure numpy and portable and already takes a pluggable `Source`.

macOS has **no built-in loopback** that `soundcard` can use (it can record microphones/inputs on a Mac, not "what is playing"). Options:

| Option | Good | Bad |
|---|---|---|
| **A. Skip audio in the first Mac version** | Zero work. The code already handles "audio unavailable" (`status` message `audio: "unavailable"`); the glow just doesn't react to the beat. | No beat-reactive glow. |
| **B. BlackHole virtual device** (free, third party) | Python side is tiny: open the BlackHole input with `soundcard`. | The user must install BlackHole and build a "Multi-Output Device" in Audio MIDI Setup so they still hear the music; the system volume keys stop working on a multi-output device. Fine for you, awkward for anyone else. |
| **C. Capture inside Electron** | Electron's `desktopCapturer` / `setDisplayMediaRequestHandler` with `audio: 'loopback'` can capture system audio on macOS 14.2+ via the CoreAudio tap API, with `NSAudioCaptureUsageDescription` in Info.plist ([Electron docs](https://www.electronjs.org/docs/latest/api/desktop-capturer)). Electron here is v45, which includes that. | The level/beat would be computed in the app (JS), not in Python, so the audio messages would have to travel app -> backend -> views, a new path. A real but contained change. |
| **D. Small Swift helper** using ScreenCaptureKit or a Core Audio tap, piping audio to Python | Best user experience, no extra installs. | Needs Swift and Xcode, a signed helper, and a permission prompt (Screen Recording or "System Audio Recording"; **unsure** which wording and which macOS versions). Hardest. |

Recommendation: A first, then C (or B for yourself only). **Done: C works** (see the status note at the top). B and D were not needed.

### 2.4 Monitor detection: `afterglow/monitors.py` (medium)

What it does: `detect_monitors()` uses Win32 `QueryDisplayConfig`, `GetMonitorInfoW`, `GetDpiForMonitor` through `ctypes` to produce, per active monitor: a stable ID (EDID maker + product code + hash of the device path), name, position and size in **physical pixels**, rotation, orientation, scale. `enable_dpi_awareness()` (called in `__main__.py`) is a Windows DPI setting. The module raises `ImportError` on non-Windows at import (line 18), which is what stops `python -m afterglow` on a Mac today. The engine calls it every 3 s (`engine.py` `_monitor_loop`).

Mac equivalent: CoreGraphics via PyObjC (`CGGetActiveDisplayList`, `CGDisplayVendorNumber`, `CGDisplayModelNumber`, `CGDisplaySerialNumber`, `CGDisplayBounds`, `CGDisplayRotation`) and `NSScreen.localizedName` for the name. That gives a stable ID without parsing EDID. Alternatively, let Electron's `screen` API be the source of truth (it already lists displays with bounds and scale), which avoids PyObjC but means the backend gets the list from the app, a protocol detour. Recommendation: PyObjC in Python, keep one source.

Catch, in the Electron side: `electron/lib/match.js` matches backend monitors to Electron displays by position and size. On Windows it uses `screen.dipToScreenRect` (`electron/main.js` `refreshDisplays`, Windows only); elsewhere it falls back to "DIP x scale factor", which the code comment says is only exact when all displays have the same scale. On a Mac the simplest consistent rule is that the Mac monitor provider reports the same numbers (points x scale) so the existing fallback matches; mixed Retina/non-Retina setups need testing. Needs: no permission. **Unsure** about `NSScreen.localizedName` behaviour on external monitors (usually fine).

### 2.5 Config and cache paths (easy)

`%LOCALAPPDATA%\Afterglow\...` is hard-coded, with a `~/AppData/Local` fallback, in five places: `afterglow/engine.py` `default_cache_dir` (art cache), `lyrics.py` `default_cache_dir`, `lyrics_amll.py` (line 83), `motion_art.py` (line 709; also holds `token.json`), and the tools (`tools/record_smtc.py`). On a Mac this does not crash: the fallback creates `~/AppData/Local/Afterglow`, which is ugly but works. Proper fix: one function, `~/Library/Caches/Afterglow` for caches and `~/Library/Application Support/Afterglow` for config.

`config.json` sits at the repo root (`config.py` `DEFAULT_PATH`) and `electron/lib/config.js` edits it; that works as-is on a Mac for a development setup. Note the **`installer` task** (`docs/agents/installer.md`) is about to change where `config.json` lives for a packaged Windows app (`%APPDATA%\Afterglow`); do the path function after that lands so the two do not collide.

### 2.6 Process handling for the Electron-started backend (easy to medium)

- `electron/backend_guard.py` (stops the backend when the app dies): the Windows branch (`_is_pipe_windows`, `_poll_pipe_windows`, `PeekNamedPipe`) is guarded by `os.name == "nt"`; elsewhere it does a plain blocking `os.read` on stdin, which is correct on a Mac (the numpy/OpenBLAS hang it avoids is a Windows loader-lock problem). Probably works unchanged.
- `afterglow/server.py` `stdin_read_pending`: same, returns `False` off Windows.
- `electron/lib/backend.js` `killNow`: `taskkill` on Windows, `child.kill()` elsewhere. Fine. The "Python not found" message mentions `run.ps1` (cosmetic).

### 2.7 Electron specifics (medium; needs a Mac to get right)

| Where | Windows behaviour | Mac issue / fix |
|---|---|---|
| `electron/lib/windows.js` `open`/`place` | Borderless window, `setBounds` then `setFullScreen(true)`, `skipTaskbar`. Comment says it must stay `resizable` with the thick frame for Windows quirks. | `skipTaskbar` does nothing on a Mac. `setFullScreen(true)` on a Mac uses native full-screen: each window gets its own Space with a slide animation, and the menu bar/Dock behaviour differs. Likely better: `simpleFullscreen` or a high window level, plus hiding the Dock icon with `app.dock.hide()`. Needs trial on real monitors. **Unsure** how native full-screen behaves with 3 screens when "Displays have separate Spaces" is on (default). |
| `electron/overlay/manager.js` (glow) | Transparent, click-through, `alwaysOnTop` at `'screen-saver'` level, `focusable: false`, `thickFrame: false`. | Transparent click-through windows work on a Mac. To appear above full-screen apps it needs `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` (**unsure** if enough). `thickFrame` is Windows-only (ignored). |
| `electron/main.js` `registerHotkeys` | Ctrl+Alt+S/A/1/2/3/Q via `globalShortcut`. | Works in principle (**unsure** whether Ctrl+Option combos clash with typing characters; Option+letter types symbols in text fields, but global shortcuts intercept first). Mac convention is Cmd+Option. The tray menu shows these as accelerators text only (`registerAccelerator: false`). Suggested: `CommandOrControl+Alt+...` or Cmd+Option. |
| `electron/main.js` tray + `lib/trayicon.js` | Tray icon drawn in code; click opens the menu. | Mac menu-bar icons should be small "template" images (monochrome, 16x16/22x22 pt); the drawn colour icon would look out of place but works. |
| `electron/main.js` `refreshDisplays` | `screen.dipToScreenRect` (Windows only). | Falls back automatically; see 2.4. |
| `electron/lib/settingsbridge.js` `loginItemSpec` and settings page text | "Launch at Windows startup"; returns `supported: false` unless `platform === 'win32'`. | Electron's `app.setLoginItemSettings` also works on a Mac (`openAtLogin`). Change the platform check and the label ("Launch at login"). Easy. |
| `app.on('window-all-closed')` | Keeps running in the tray. | Fine. A Mac also needs `activate`/Cmd+Q handling (small). |
| `electron/package.json` | Electron 45, no `build` section yet. | The installer task adds electron-builder config for Windows; a `mac` target is an addition later. |

### 2.8 `run.ps1` (easy)

PowerShell script that creates `.venv` with `py -3.12` and runs `.venv\Scripts\python`. Mac equivalent is a `run.sh` using `python3.12 -m venv .venv` and `.venv/bin/python`. README commands in `README.md` and `electron/README.md` are PowerShell syntax; the Mac steps are in section 4.

### 2.9 Dependencies: `requirements.txt` (easy, but it blocks installing)

`winrt-runtime`, `winrt-Windows.Media.Control`, `winrt-Windows.Storage.Streams`, `winrt-Windows.Foundation`, `winrt-Windows.Foundation.Collections` are Windows-only packages (**unsure** if pip fails or just finds nothing to install on a Mac; either way it should be marked `; sys_platform == "win32"`). `soundcard` and `numpy` install on a Mac. A Mac would add `pyobjc-framework-Quartz` / `pyobjc-framework-Cocoa` (marked `sys_platform == "darwin"`).

### 2.10 Windows-only developer tools

`tools/record_smtc.py`, `tools/measure_drift.py`, `tools/probe_controls.py` (imports `winrt` directly), `tools/lyrics_coverage.py --listen`: all need a media reader. They become portable once they use the platform reader instead of importing `afterglow.smtc`. `tools/replay_samples.py` and `tools/build_places.py` have no Windows dependence that I found.

### 2.11 Installer / `packaging/`

Does not exist yet (the `installer` task has only been specified, `docs/agents/installer.md`). That task is Windows-only (PyInstaller + electron-builder NSIS). A Mac build is separate: see section 4.

---

## 3. What can be prepared on this PC now, and what needs a Mac

### Can be done on the PC (no behaviour change, fully testable here)

A "platform boundary": the rest of the backend imports only an interface; Windows code moves behind it unchanged.

Proposed layout:

```
afterglow/platform/__init__.py      picks the implementation by sys.platform
                                    exposes: create_media_reader(), detect_monitors(),
                                    enable_dpi_awareness(), create_audio_source(),
                                    cache_dir(name), stdin_read_pending()
afterglow/platform/base.py          MediaSnapshot (moved, no winrt), MediaReader Protocol,
                                    NoAudio source, helpers shared by both
afterglow/platform/windows/media.py     <- afterglow/smtc.py (moved, unchanged logic)
afterglow/platform/windows/monitors.py  <- afterglow/monitors.py (moved, unchanged)
afterglow/platform/windows/audio.py     <- LoopbackCapture + _com_init out of afterglow/audio.py
afterglow/platform/windows/process.py   <- stdin_read_pending out of afterglow/server.py
afterglow/platform/macos/               (empty stubs now; filled on the Mac)
```

Stays where it is: `Analyzer`, `LevelMeter`, `BeatDetector`, `audio_stream` in `afterglow/audio.py` (pure numpy); `engine.py` keeps its logic but calls `platform.create_media_reader()` instead of `MediaReader()` and imports `MediaSnapshot` from `platform.base`; `__main__.py` calls `platform.enable_dpi_awareness()`. The four `%LOCALAPPDATA%` functions become one `platform.cache_dir("lyrics")` style call (Windows result identical to today's). `requirements.txt` gets the `sys_platform` markers.

Safety net so nothing in the Windows app changes:
1. Leave one-line shim modules at the old paths (`afterglow/smtc.py`, `afterglow/monitors.py` that re-export from the new location). Then every existing test and tool keeps working with **zero edits**; the full suite passing unchanged is the main proof.
2. Add a small test that the Windows `cache_dir` results equal the current hard-coded paths (art, lyrics, amll, motion) for a given `LOCALAPPDATA`.
3. Add an interface test: a fake reader implementing the `MediaReader` Protocol runs through the Engine (the existing `FakeReader` in `tests/test_engine.py` already does).
4. One-time before/after check on this PC: save `python -m afterglow.monitors` output before the move and compare it byte for byte after (monitor IDs must be identical or every saved monitor setting in `config.json` is lost).
5. One-time before/after check of the real reader: `tools.record_smtc` for a track before and after, compare the fields.
6. Test that `import afterglow.engine` works with `winrt` blocked (simulate non-Windows by faking `sys.platform` and a stub reader), which is what lets the engine tests run on a Mac.

Size estimate: about 700 lines move without changes (`smtc.py` 219, `monitors.py` 310, loopback part of `audio.py` roughly 110, `stdin_read_pending` about 40); about 150 new lines (`platform/__init__.py`, `base.py`, shims, path helper, tests). Roughly 1 day including review, low risk because it is mostly moving code. Electron side prep (also doable now, small): make `loginItemSpec` and the settings label platform-aware, make hotkey accelerators a table, add `run.sh`. About half a day.

### Can only be done and tested on a Mac

- The Apple Music reader (permissions, real timing accuracy, artwork for streamed tracks).
- Monitor detection and its matching to Electron displays on Retina/mixed setups.
- System audio capture, whichever option.
- Window behaviour: full-screen Spaces, Dock/menu bar, glow overlay above full-screen apps, hotkeys, tray icon.
- Building, signing, notarizing the app. Fonts and screenshot baselines.

Rough Mac-side effort once the boundary exists (guesses): reader 2 to 3 days, monitors 1 day, window/hotkey/tray polish 2 to 3 days, audio 0 (skip) to 3+ days, packaging and signing 2 days.

---

## 4. Step by step on the Mac

### 4.1 Run what already works (about 30 minutes, no code changes)

1. Install Python 3.12 (python.org installer, or `brew install python@3.12`) and Node 24 (nodejs.org, or `brew install node@24`). Optional: `brew install ffmpeg` (only for the mock's `--motion`).
2. Clone the repo and open Terminal in it.
3. Create the environment. Do **not** install `requirements.txt` as it stands (the winrt packages are Windows-only). Install the portable ones:
   ```
   python3.12 -m venv .venv
   .venv/bin/python -m pip install fastapi "uvicorn[standard]" pillow httpx numpy soundcard pyyaml pytest
   ```
4. Run the mock on a spare port: `.venv/bin/python mock/feed.py --port 8805`, then open <http://127.0.0.1:8805/> in Safari or Chrome and look at each view (the mock README lists the URLs and keys; the mock reads keys from the terminal using `termios`).
5. Run the portable tests: `node --test tests/test_*.mjs`, and `.venv/bin/python -m pytest tests/test_clock.py tests/test_config.py tests/test_audio.py tests/test_lyrics_amll.py tests/test_motion_art.py tests/test_mock.py`. Expect `test_engine`, `test_server`, `test_controls` to fail until the section 3 refactor is done.
6. Optional, Electron against the mock: `cd electron; npm install; AFTERGLOW_MOCK=1 AFTERGLOW_PORT=8805 npm start`. Expect it to start (`backend.js` already uses `.venv/bin/python`). Window placement and hotkeys may misbehave; that is the Mac work in 2.7. Quit with the tray (Ctrl+Alt+Q may not register).

If steps 4 and 5 work, the shared parts are confirmed.

### 4.2 The Mac-specific work, in order

1. Do the platform refactor (section 3) on the PC first; pull it on the Mac.
2. Write `platform/macos/media.py` (AppleScript reader). Check, in this order: permission prompt appears and is accepted; title/artist/album/duration; position while playing and after a seek (measure drift); play/pause/next/previous/seek/shuffle/repeat; artwork for a library track and for a streamed track.
3. Write `platform/macos/monitors.py`; check IDs are stable across reboots and replugging, and match Electron displays.
4. Electron: window behaviour, hotkeys, tray, login item.
5. Audio (decide A/B/C/D from 2.3).
6. Add `run.sh`, README Mac section.

### 4.3 Building an app, signing and notarizing

- **Local build for yourself (free).** Build on the Mac (a Mac app cannot be built on Windows; cross-building is not supported for signing). The Python backend would be bundled with PyInstaller (builds are per CPU type: Apple Silicon or Intel; a universal build is harder, **unsure**). A build you made yourself carries no "downloaded from the internet" flag, so macOS normally runs it; on Apple Silicon the app must at least be ad-hoc signed, which electron-builder does by default (**unsure**, verify). Permission prompts (Automation, audio) still appear and are remembered per app identity, so an unsigned, rebuilt app may be asked again after each rebuild.
- **Releases build both CPU types (done).** `packaging/build.sh` builds for the Mac it runs on, so `.github/workflows/release.yml` builds twice on GitHub's free runners: `macos-latest` (Apple Silicon) for `Afterglow-Mac.dmg` and `macos-15-intel` (x86_64, the image that replaced `macos-13`; GitHub's last Intel image, supported until about August 2027) for `Afterglow-Mac-Intel.dmg`. No universal build. If the Intel build fails, the release still publishes without it. The Intel build has not been run on a real Intel Mac; try it first with the manual "Mac build" workflow (packaging/README.md, "Publishing a release").
- **Updates and permissions (done, free).** Releases are signed with a self-signed certificate kept in GitHub secrets (`packaging/make-mac-cert.ps1`), so the app's designated requirement stays the same from version to version and macOS keeps its permissions (Automation, audio capture). The app installs updates itself (`electron/lib/updates.js`, `macUpdateEngine`: `latest-mac.json` + `Afterglow-Mac.zip`, SHA-512 and signature checked, swapped in by a small script after it quits); copies that can't replace themselves (disk image, App Translocation, a read-only folder) offer the download page. Details: electron/README.md "Updates", packaging/README.md "Mac signing certificate". Not yet tried on a real Mac (**unsure**: whether macOS's App Management protection lets the app rename its own bundle; the script then puts the old copy back and the app offers the download page).
- **Giving it to anyone else.** Gatekeeper blocks unsigned/un-notarized apps that were downloaded (the file gets a quarantine flag). The user must go to System Settings > Privacy & Security > "Open Anyway" (on current macOS the old right-click > Open shortcut no longer works, **unsure** of exact version). This is the equivalent of Windows SmartScreen.
- **Proper distribution** needs an Apple Developer Program membership (USD 99 per year), a "Developer ID Application" certificate, the hardened runtime with the entitlements the app needs (Apple events for controlling Music; audio capture if used; the bundled Python needs the "allow unsigned executable memory"/library-validation exceptions, **unsure** exactly which), then notarization with `notarytool` and stapling the ticket. electron-builder can do all of this once the account and certificate exist. The Mac App Store is not realistic (sandbox forbids controlling other apps this way).

---

## Decisions that are yours

1. Apple Music reader: AppleScript (recommended) or the private MediaRemote route (works across players, may break with macOS updates).
2. Mac version without the beat-reactive glow first (recommended), or invest in system audio capture early.
3. If streamed-track artwork is not available from Apple Music, allow the public iTunes Search artwork lookup at runtime (a new outside lookup) or accept a missing cover for those tracks.
4. Whether to do the section 3 refactor now (recommended; it is the one piece that unblocks everything and is safe to verify here).
