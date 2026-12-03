# Afterglow

A free Windows 11 app that shows the song playing in Apple Music as animated synced lyrics, a full-screen album art view, and a glowing border around your screens.

**Status:** the backend sends live synced lyrics (LRCLIB) and system audio levels. Six views (kinetic, bubbles, constellation, ribbon, neon, album art) run in the desktop app, one full-screen window per monitor. The glow overlay is still to come (see [Roadmap](#roadmap)).

## Requirements

- Windows 11
- Python 3.12 or newer (`py -3.12` must work)
- Apple Music for Windows (other players that show up in Windows' media controls also work as a fallback)

No admin rights, accounts, API keys or paid services.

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

The Electron app starts the backend for you and opens a full-screen view on each monitor, with global hotkeys and a tray icon. Needs Node 24 and the Python environment above.

```powershell
cd electron
npm install
npm start
```

See [electron/README.md](electron/README.md) for hotkeys, the tray and options.

### Running against the mock

`mock/feed.py` speaks the same message format with made-up songs, so views can be developed without Apple Music. See [mock/README.md](mock/README.md).

### Tests

```powershell
.venv\Scripts\python -m pytest
node --test tests/test_*.mjs
cd electron; npm test
```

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
- the lyrics status, lyrics offset and reduced-motion setting
- the live audio level, frames per second and beats
- the live position, ticking, with a progress bar
- a timing debug panel: the raw reported position, how old it is, drift against our clock, and a log of play/pause/seek/adjust events
- detected monitors (ID, name, resolution, position, orientation, scale, assigned view) and a map of the desktop layout

## config.json

Created at the repo root on first run (it is not committed, since it is specific to your PC). You can edit it while Afterglow runs; changes are picked up within a few seconds.

```json
{
  "host": "127.0.0.1",
  "port": 8765,
  "lyrics_offset_ms": 0,
  "all_monitors_enabled": true,
  "reduced_motion": false,
  "audio_enabled": true,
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
| `lyrics_offset_ms` | Lyrics timing offset, from −10000 to 10000. Positive shows lyrics earlier. Set with `[` / `]` (50 ms steps) in a view that has keyboard focus, and saved here. |
| `all_monitors_enabled` | Master on/off for every monitor. |
| `reduced_motion` | `true` asks every view for calmer motion (sent as `settings.reduced_motion`). Default `false`. |
| `audio_enabled` | `false` turns off system audio capture and the `audio` messages. Default `true`. |
| `monitors.<id>.view` | `kinetic`, `bubbles`, `constellation`, `ribbon`, `neon`, `album_art`, or `off` (the hotkey cycle uses this order) |
| `monitors.<id>.enabled` | Per-monitor on/off |

A monitor shows Afterglow only when `all_monitors_enabled` is true, its `enabled` is true, and its `view` is not `off`.

Monitors are detected automatically every 3 seconds. A monitor seen for the first time is added with a default view: the main monitor gets `kinetic`, a portrait monitor gets `bubbles`, and any other gets `album_art`. A monitor's ID comes from its EDID maker and product code plus its connection path, so it stays the same across reboots and when other monitors are plugged in or out. Entries for unplugged monitors are kept, so their settings come back when they are reconnected.

Album art is cached in `%LOCALAPPDATA%\Afterglow\cache\art` and lyrics in `%LOCALAPPDATA%\Afterglow\cache\lyrics` (outside the repo). A "not found" answer is remembered for 24 hours; a failed lookup (no network) is not remembered.

## Message format v1

Everything (the test page, every view, and the glow overlay) reads one WebSocket feed:

```
ws://127.0.0.1:8765/ws
```

All messages are JSON objects with `"v": 1` and a `"type"`. Times are in milliseconds; timestamps are Unix epoch milliseconds.

**Compatibility rule:** later versions may add message types and fields. Existing types and fields are never renamed or removed. Clients must ignore types and fields they don't know.

When a client connects it immediately receives, in order: `track`, `lyrics`, `playback`, `settings`, `monitors`. After that, `audio` about 30 times a second (unless turned off), and the other types as things change.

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
- `id`: a 12-character hash of title + artist + album (case and surrounding spaces ignored). Duration is not part of it, because Apple Music can report a placeholder duration and correct it later. Same `id` = same song: update in place, don't restart animations.
- `duration_ms`: may be `null` if the player doesn't report one.
- `art_url`: a path on the same server, or `null` if there's no art yet. The file name is a hash of the image, so a new URL means a new image.
- `color`: the album's dominant, most saturated color, brightened if needed so it shows on black. `palette`: always 3 distinct colors, `color` first.
- If Apple Music puts "Artist — Album" in the artist field and leaves the album empty, the backend splits it.

### `playback` (server → client)

Sent on play, pause, seek and song change, plus a heartbeat every 2 s.

```json
{ "v": 1, "type": "playback", "track_id": "a1b2c3d4e5f6",
  "playing": true, "position_ms": 83412, "sampled_at_ms": 1764700000123 }
```

Live position:

```js
pos = playing ? position_ms + (Date.now() - sampled_at_ms) : position_ms
pos = Math.min(Math.max(pos, 0), duration_ms)   // when duration_ms is known
```

All windows run on the same PC with the same clock, so every screen computes the same position and changes on the same word.

### `lyrics` (server → client)

Sent once per song (and again when its status changes, e.g. `loading` → `synced`), and to every newly connected client.

```json
{
  "v": 1, "type": "lyrics", "track_id": "a1b2c3d4e5f6",
  "status": "synced",
  "lines": [
    { "start_ms": 12340, "end_ms": 15800, "text": "First line" },
    { "start_ms": 15800, "end_ms": 21000, "text": "" }
  ],
  "plain": null
}
```

- `status`: `loading`, `synced`, `plain`, `instrumental`, or `not_found`. On a new song the backend sends `loading` at once, looks the lyrics up on [LRCLIB](https://lrclib.net) in the background, then sends the result. Nothing playing (`track` null) is `not_found` with `track_id` null.
- If Apple Music corrects a placeholder duration after the song starts and the first result was not `synced`, the backend looks again with the real duration and sends the new result only if it is better (e.g. `plain` → `synced`).
- A result that arrives after the song has changed is dropped. Always check `track_id` against the current track anyway.
- `lines`: only for `synced`. `end_ms` is when the next line starts (the song's end for the last line). Empty `text` is an instrumental gap; the bubbles view shows typing dots there.
- `plain`: the unsynced text when `status` is `plain`, otherwise `null`.
- Word timing is computed by each view: a line's time is split across its words, weighted by word length.
- For lyric timing use `pos + lyrics_offset_ms` (see `settings`).

### `settings` (server → client)

Sent on connect and whenever a setting changes (including hand edits of `config.json`, picked up within a few seconds).

```json
{ "v": 1, "type": "settings", "lyrics_offset_ms": 0, "reduced_motion": false }
```

- `lyrics_offset_ms`: shared lyrics offset (see `config.json`).
- `reduced_motion` (added): `true` when `config.json` asks for calmer motion. Views also honour Windows' "Animation effects" setting (`prefers-reduced-motion`) and a `?motion=reduced` URL parameter.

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
- `event`: `""`, `play`, `pause`, `seek` (the estimate moved more than 400 ms), or `adjust` (a smaller correction, pushed right away). In the first 10 s after a resume, a bigger re-centre is also `adjust` when the report is within 1.5 s of our estimate: that is the clock settling on when audio really restarted, not a seek.

```json
{ "v": 1, "type": "debug", "source_app": "...", "playing": true,
  "reported_pos_ms": 83000, "reported_age_ms": 412, "reported_live_ms": 83412,
  "predicted_ms": 83390, "drift_ms": 0, "event": "", "seek_threshold_ms": 25,
  "at_ms": 1764700000123 }
```

### Client → server

```json
{ "v": 1, "type": "set_offset", "lyrics_offset_ms": -250 }
```
Changes the shared lyrics offset for every screen and saves it to `config.json`. Clamped to ±10000.

```json
{ "v": 1, "type": "subscribe", "topics": ["debug"] }
```
Opt-in streams. The only topic is `debug`.

### `audio` (server → client)

```json
{ "v": 1, "type": "audio", "level": 0.42, "beat": true }
```

About 30 per second, from system audio loopback (whatever plays on the default output device), to drive the glow and audio-reactive views.

- `level`: 0..1, smoothed and normalized to recent loudness. 0 in silence or when there is no output device.
- `beat`: `true` on the frame where a low-end (kick/bass) onset is detected; at most one every 250 ms.
- Capture runs only while at least one client is connected, and not at all when `audio_enabled` is `false` in `config.json`. If capture fails, the backend logs it once and carries on without audio.
- Frames are not queued: a client that can't keep up skips frames instead of falling behind.
- Known issue: when the desktop app starts the backend, audio is currently off (logged as "audio unavailable"). The app's process guard keeps a blocking read on the backend's stdin, which makes loading the audio library hang on Windows, so the backend skips it. `.\run.ps1` is not affected.

### HTTP

- `GET /art/<hash>.jpg`: album art (content-addressed, cached forever)
- `GET /test/`: the test page
- `GET /views/<name>/`: the views (`album_art` is in `views/album/`)
- `GET /shared/...`: shared browser modules

### Security

The server listens on `127.0.0.1` only by default. WebSocket connections from web pages are accepted only if the page itself is served from this PC (`127.0.0.1`, `localhost` or `[::1]`, any port), so a website you visit can't read or control Afterglow.

## Timing

### What Apple Music reports

Windows' media controls give a position plus the time it was measured. Apple Music for Windows reports:

- **whole seconds only** (rounded down), about every 1026 ms, with roughly ±9 ms of timestamp jitter;
- so, taken at face value, the position runs in a sawtooth against a steady clock: about 26 ms slower per report, then a 1-second jump every ~39 reports. **Raw drift: up to 1000 ms** during steady playback, and about 2 s across two tracks once you include real events (below).

Real events seen in the measurement (2 tracks, 670 reports):

- At a track change Apple Music reports "0 s" about 1.2 s before playback actually starts.
- Occasional shifts of 0.25–1.1 s mid-song (stalls or Apple Music correcting itself), and a single stray report off by 0.54 s that immediately went back.

### How the backend estimates the position

Each report says "at time *t*, the true position was between *pos* and *pos* + 1 s". While playing, the backend keeps the last 60 reports, takes the overlap of their windows, and uses the middle. Because Apple Music's report timer slowly slides against the second boundary, that overlap shrinks to about 25 ms within roughly 30 reports.

If a new report doesn't fit the overlap within the **tolerance**, the position really changed. The history is then thrown away and the estimate restarts from the new report. Pauses and resumes use the player's own pause/resume report when it arrives, even if the status change was noticed a poll earlier. Players that report exact positions (not whole seconds) are detected and their reports are used as-is.

**Tolerance (the seek threshold): 25 ms.** That is about 2.5× the measured timestamp jitter. Replaying the recorded reports through the clock at different tolerances (error against the position reconstructed afterwards from all of a segment's reports):

| tolerance | worst error | reports over 0.5 s | reports over 0.25 s |
|---|---|---|---|
| 10 ms | 479 ms | 0 of 670 | 9 |
| **25 ms** | **484 ms** | **0 of 670** | **9** |
| 50–150 ms | 514 ms | 1 | 9 |
| 250 ms | 854 ms | 4 | 11 |
| 400 ms | 905 ms | 21 | 41 |

At 25 ms: typical (median) error 5 ms, 90% of reports within 32 ms, 95% within 117 ms. The larger errors all come in the first seconds after a track start or a shift, while the overlap is still wide.

While paused, a reported position more than 150 ms away from ours counts as a seek.

### Known limitations (accepted)

- **Right after a track start or a seek**, the error can be up to 0.5 s (half of Apple Music's 1-second report window). It shrinks as reports arrive and is usually under 50 ms within about 30 s.
- **A jump of 0.5–1 s** (a tiny scrub, or a stall) can be indistinguishable from normal reports for a while, because it still fits inside a 1-second window. The position can then be off by up to the size of the jump for up to about 25 s before the reports reveal it. Normal seeks (1.2 s or more) are caught on the next report.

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
  lyrics.py           LRCLIB lookup, LRC parser, lyrics cache
  audio.py            system audio level and beat detection (WASAPI loopback)
  trackinfo.py        track id, "Artist — Album" split
  protocol.py         message format v1 (source of truth)
  server.py           FastAPI HTTP + WebSocket server, audio broadcast
web/views/<name>/     the views: kinetic, bubbles, constellation, ribbon, neon, album
web/shared/           browser modules shared by views (feed client, lyric timing, icons, places)
web/test/             test page
electron/             desktop app (see electron/README.md)
mock/                 mock feed with made-up songs (see mock/README.md)
tools/                measure_drift.py, replay_samples.py, build_places.py
tests/                Python (pytest) and JavaScript (node --test) tests
```

## Roadmap

1. ✅ Backend + test page (final eye check against Apple Music pending)
2. ✅ LRCLIB synced lyrics, `[` / `]` offset keys
3. ✅ Kinetic type view (Electron, one window per monitor)
4. ✅ Album art view
5. ✅ Bubbles view
6. ✅ Constellation view, plus ribbon and neon views
7. Glow overlay (system audio levels are already sent as `audio`)
