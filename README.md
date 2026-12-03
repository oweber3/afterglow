# Afterglow

A free Windows 11 app that shows the song playing in Apple Music as animated synced lyrics, a full-screen album art view, and a glowing border around your screens.

**Status:** step 1 of 7. The backend and a plain test page work. Lyrics, views and the glow overlay come later.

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

### Tests

```powershell
.venv\Scripts\python -m pytest
```

### Measuring timing drift

Let a song play in Apple Music without seeking, then run:

```powershell
.venv\Scripts\python -m tools.measure_drift --seconds 180
```

It prints how far Apple Music's reported position strays from a steady clock. The seek threshold is set from this number (see [Timing](#timing)).

## Test page

<http://127.0.0.1:8765/test/> shows:

- title, artist, album, album art and source app
- the album color and 3-color palette
- the live position, ticking, with a progress bar
- a timing debug panel: the raw reported position, how old it is, drift against our clock, and a log of play/pause/seek events
- detected monitors (ID, name, resolution, position, orientation, scale, assigned view) and a map of the desktop layout

## config.json

Created at the repo root on first run (it is not committed, since it is specific to your PC). You can edit it while Afterglow runs; changes are picked up within a few seconds.

```json
{
  "host": "127.0.0.1",
  "port": 8765,
  "lyrics_offset_ms": 0,
  "all_monitors_enabled": true,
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
| `lyrics_offset_ms` | Lyrics timing offset, from −10000 to 10000. Positive shows lyrics earlier. Set with `[` / `]` (from step 2) and saved here. |
| `all_monitors_enabled` | Master on/off for every monitor. |
| `monitors.<id>.view` | `kinetic`, `bubbles`, `constellation`, `album_art`, or `off` |
| `monitors.<id>.enabled` | Per-monitor on/off |

A monitor shows Afterglow only when `all_monitors_enabled` is true, its `enabled` is true, and its `view` is not `off`.

Monitors are detected automatically every 3 seconds. A monitor seen for the first time is added with a default view: the main monitor gets `kinetic`, a portrait monitor gets `bubbles`, and any other gets `album_art`. A monitor's ID comes from its EDID maker and product code plus its connection path, so it stays the same across reboots and when other monitors are plugged in or out. Entries for unplugged monitors are kept, so their settings come back when they are reconnected.

Album art is cached in `%LOCALAPPDATA%\Afterglow\cache\art` (outside the repo).

## Message format v1

Everything (the test page, every view, and the glow overlay) reads one WebSocket feed:

```
ws://127.0.0.1:8765/ws
```

All messages are JSON objects with `"v": 1` and a `"type"`. Times are in milliseconds; timestamps are Unix epoch milliseconds.

**Compatibility rule:** later versions may add message types and fields. Existing types and fields are never renamed or removed. Clients must ignore types and fields they don't know.

When a client connects it immediately receives, in order: `track`, `lyrics`, `playback`, `settings`, `monitors`.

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

- `status`: `loading`, `synced`, `plain`, `instrumental`, or `not_found`. In step 1 it is always `not_found`; lyrics arrive in step 2.
- `lines`: only for `synced`. `end_ms` is when the next line starts (the song's end for the last line). Empty `text` is an instrumental gap; the bubbles view shows typing dots there.
- `plain`: the unsynced text when `status` is `plain`, otherwise `null`.
- Word timing is computed by each view: a line's time is split across its words, weighted by word length.
- For lyric timing use `pos + lyrics_offset_ms` (see `settings`).

### `settings` (server → client)

Sent on connect and whenever a setting changes.

```json
{ "v": 1, "type": "settings", "lyrics_offset_ms": 0 }
```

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

```json
{ "v": 1, "type": "debug", "source_app": "...", "playing": true,
  "reported_pos_ms": 83000, "reported_age_ms": 412, "reported_live_ms": 83412,
  "predicted_ms": 83390, "drift_ms": 22, "event": "", "seek_threshold_ms": 750,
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

### Reserved for step 7: `audio`

```json
{ "v": 1, "type": "audio", "level": 0.42, "beat": true }
```
About 30 per second, from system audio loopback, to drive the glow. Not sent yet.

### HTTP

- `GET /art/<hash>.jpg`: album art (content-addressed, cached forever)
- `GET /test/`: the test page
- `GET /shared/...`: shared browser modules

### Security

The server listens on `127.0.0.1` only by default. WebSocket connections from web pages are accepted only if the page itself is served from this PC (`127.0.0.1`, `localhost` or `[::1]`, any port), so a website you visit can't read or control Afterglow.

## Timing

Windows' media controls report a position plus the time it was measured. Apple Music updates this irregularly, so the backend interpolates (`position + time since measured` while playing) and keeps its own steady clock. It moves that clock only when:

- the song changes,
- playback is paused or resumed,
- or the reported position disagrees with the prediction by more than the **seek threshold**. That's a seek; smaller differences are reporting noise and are ignored so the time doesn't jitter.

While paused, any change over 150 ms counts as a seek. The playing threshold is currently **750 ms (provisional)**. It will be set from measured Apple Music drift (`tools/measure_drift.py`), and the measurement will be recorded here.

## Project layout

```
afterglow/            Python backend
  __main__.py         entry point (python -m afterglow)
  smtc.py             reads Windows media controls; prefers the Apple Music session
  clock.py            position interpolation and seek/pause detection
  color.py            album color and palette (Pillow)
  monitors.py         monitor detection (no admin)
  config.py           config.json
  engine.py           polling, state, and pushing messages
  protocol.py         message format v1 (source of truth)
  server.py           FastAPI HTTP + WebSocket server
web/test/             step 1 test page
web/shared/           browser modules shared by views
tools/measure_drift.py
tests/
```

## Roadmap

1. ✅ Backend + test page (final timing check against Apple Music pending)
2. LRCLIB synced lyrics, `[` / `]` offset keys
3. Kinetic type view (Electron, one window per monitor)
4. Album art view
5. Bubbles view
6. Constellation view
7. Glow overlay
