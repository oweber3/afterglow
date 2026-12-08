## Running against the mock

No music app or backend needed. The mock speaks message format v1 on the same address as the real backend (`ws://127.0.0.1:8765/ws`), serves the repo's `web/` folder at `/` the same way, and has made-up tracks (the last, "Metronome Heart", is a fast song for judging smooth word-by-word motion) with original synced lyrics. Each track has an instrumental intro, a gap line, a fast section and a line naming a real city (Lisbon, Tokyo, Chicago). Album art is a solid-color JPEG at `/art/<id>.jpg`. When a track ends, the next one starts.

Word timing, so both paths of `web/shared/timing.js` get exercised:

| Track | Lyrics |
|---|---|
| 0 Paper Lanterns | line-synced only (`word_synced: false`, no `words`): views estimate word times |
| 1 Neon Weather | word-synced (`word_synced: true`): every sung line has `words` and `sung_end_ms` (hand-written; on slow lines the singing ends well before the next line) |
| 2 Slow Cartography | word-synced, like track 1 |

The `lyrics` message carries `source: "mock"` whenever something is "found". `GET /mock/state` lists `word_synced` per track.

Stop the real backend first (same port), then:

```powershell
.venv\Scripts\python.exe mock\feed.py
```

On connect a client gets `track`, `lyrics`, `playback`, `settings`, `monitors` (a fake 3-monitor desk: 2560x1440 primary `kinetic`, 2560x1440 `album_art`, 1080x1920 portrait rotated 270 `bubbles`), `status`. After that: `audio` at 30 Hz with a beat every 500 ms and a made-up 24-band `spectrum` (silent while paused), `playback` on every change plus a heartbeat every 2 s (`rate` is always 1.0 while playing, 0 while paused; `reason` is `seek` for a `control` seek, a seek key or a `/mock/control` `position_ms`, `play` / `pause` when the playing state changes, and `""` for heartbeats and track changes), and `status` when it changes (at most once a second; `source_app` "Mock Feed" unless set with `/mock/control`, `audio` "on", `version` "mock", `playing`, and `apple_music_open` / `apple_music_installed` `null` unless set). Unknown messages are ignored.

Client messages, as in the real backend (nothing is saved to disk):

- `set_offset`: applied and broadcast as `settings`.
- `set_settings`: each key validated like the backend (wrong or out-of-range values rejected, the rest applied); `settings` and `monitors` are broadcast. `monitors` changes the fake desk's `view` / `enabled`; `all_monitors_enabled` sets `all_enabled`.
- `control`: `play_pause`, `seek` (clamped to the track), `next` and `previous` act on the mock's own playback; `shuffle` and `repeat` (none → list → track → none) toggle fake state sent in `playback`. `volume` (`{"action": "volume", "level": 0.42}`, clamped to 0 to 1) is echoed back as `playback.volume` (starts at 0.6; `controls.volume` is `true` like the others). Every control starts out supported (`playback.controls` all `true`, `shuffle` false, `repeat` "none"); a control turned off with `/mock/control` is ignored. With nothing playing, every control is `false` and `shuffle` / `repeat` are `null`.
- `subscribe`: accepted (the mock sends no `debug`).

### Opening a view

Start the mock, then open the view in a browser. Pages are served by the mock itself, so the client finds the feed on its own:

- `http://127.0.0.1:8765/views/<name>/` (for example `views/kinetic`)
- `http://127.0.0.1:8765/test/` (the test page)
- the client's `?ws=ws://127.0.0.1:8766/ws` query parameter points a page at a different feed (loopback `ws://`/`wss://` addresses only; the real backend also refuses pages served from another port unless `AFTERGLOW_DEV_ORIGINS` allows them, README "Security")

### Flags

| Flag | Meaning |
|---|---|
| `--port N` | listen port (default 8765); `--host` (default 127.0.0.1) |
| `--track N` | starting track 0 to 4, or `none` for nothing playing |
| `--position MS` | starting position (`--seek` also works) |
| `--paused` | start paused |
| `--lyrics-status S` | force `loading`, `synced`, `plain`, `instrumental` or `not_found` |
| `--offset MS` | starting `lyrics_offset_ms` |
| `--reduced-motion` | send `settings.reduced_motion: true` |
| `--motion` | every track carries `motion` (the backend's optional, unofficial motion artwork) pointing at a made-up test video: a 4 s colour-cycling gradient, `/motion/mock-square.mp4` (320x320) and `/motion/mock-tall.mp4` (240x320). Made once with ffmpeg into `%TEMP%\afterglow-mock-motion`; without ffmpeg on PATH the flag is ignored with a message. Never a real Apple video. |

### Keys

Work when the mock runs in a terminal; ignored (no error) when stdin is not a terminal.

| Key | Does |
|---|---|
| space | pause / resume |
| left / right | seek -10 s / +10 s |
| n / b | next / previous track |
| q | quit |

### Control endpoint (for scripts and automated visual tests)

`POST http://127.0.0.1:8765/mock/control` with a JSON object. Every field is optional; connected clients get the resulting messages before the reply returns.

```json
{ "track": 1, "position_ms": 20000, "playing": false,
  "lyrics_status": "plain", "lyrics_offset_ms": 0, "reduced_motion": false }
```

| Field | Values |
|---|---|
| `track` | 0, 1, 2, or `null` (nothing playing: `track` is null, lyrics `not_found`, playback paused). Changing track resets position to 0 and the lyrics status to `auto`. |
| `position_ms` | jump to this position (clamped to the track) |
| `playing` | `true` / `false` |
| `lyrics_status` | `loading`, `synced`, `plain`, `instrumental`, `not_found`, or `auto` (= `synced`). Stays until changed or the track changes. `plain` sends the lyrics as plain text. |
| `lyrics_offset_ms` | shared lyrics offset, clamped to +-10000 |
| `reduced_motion` | `true` / `false`: sent as `settings.reduced_motion` |
| `bubbles_header`, `bubbles_background` | the Bubbles view's options (`song` / `clock` / `both` / `none`; `black` / `art` / `color`), sent in `settings`; also accepted in `set_settings` |
| `bubbles_clock_font`, `bubbles_song_font` | font styles of the Bubbles clock and song header (`system` / `rounded` / `clean` / `thin` / `serif` / `condensed` / `heros`), sent in `settings`; also accepted in `set_settings` |
| `kinetic_background`, `constellation_background`, `ribbon_background`, `neon_background`, `cascade_background`, `lens_background`, `glass_background`, `liquid_background`, `album_background` | each view's background: `black`, `art` (blurred album art) or `color` (soft album colours); default `black`, except `album_background`: `color`. Sent in `settings`, accepted in `set_settings`. |
| `lyrics_font`, `lyrics_align` | the lyric font (`view` = each view's own, or `system`, `rounded`, `clean`, `thin`, `serif`, `condensed`, `heros`) and alignment (`view`, `left`, `center`); default `view` for both. Sent in `settings`, accepted in `set_settings`. |
| `album_layout`, `kinetic_card`, `lens_highlight`, ... | each view's own look options: the same keys, values and defaults as the backend (web/shared/data/viewoptions.json; README "Each view's look options"). Sent in `settings`, accepted in `set_settings`; an invalid value gives a 400. |
| `bubbles_place_card`, `lyrics_text_scale`, `accent_color` | look options, sent in `settings` and accepted in `set_settings`: `true` / `false` (default `true`); a number 0.75 to 1.5 (default 1.0); `"album"` (default) or a lower-case `"#rrggbb"`. Bad values: 400 here, rejected in `set_settings`. |
| `map_fills_display`, `map_tilted` | Map's two toggles, `true` or `false`, defaulting to `false` and `true` respectively. Sent in `settings` and accepted in `set_settings`. |
| `eclipse_flow` | Eclipse's one look option: `auto` (the default), `on` or `off`, whether the eclipse may cross between screens that sit side by side. Sent in `settings` and accepted in `set_settings`. |
| `lyrics_text_scale_views` | the lyric size per view, e.g. `{"bubbles": 1.15}` (each 0.75 to 1.5; a view without one uses `lyrics_text_scale`), sent in `settings`. A body here or a `set_settings` patch merges into it; `null` removes a view's size. A bad entry: 400 here, rejected in `set_settings`. |
| `bubbles_map_moments` | Bubbles journey and mood maps, sent in `settings` and accepted in `set_settings` and here: `true` / `false` (default `true`). Bad values: 400 here, rejected in `set_settings`. |
| `motion_artwork`, `motion_backgrounds`, `lyrics_kpoe`, `lyrics_netease` | the backend's four switches for its optional sources (unofficial motion artwork; the extra lyric providers), all `true` by default. The mock has no such source: they are carried in `settings` (and accepted here and in `set_settings`) so a view or the settings window sees the same fields it gets from the backend (tests/test_settings_parity.mjs keeps the three lists equal). |
| `motion` | `true` / `false`: tracks carry `motion` (as `--motion`); the current track is sent again. `true` without ffmpeg returns 400. |
| `source_app` | the player's app id, as Windows reports it (default `"Mock Feed"`), e.g. `"Spotify.exe"` or `"AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"`. Sent in `track.source_app` (the track is re-sent) and `status.source_app`. |
| `apple_music_open`, `apple_music_installed` | `true` / `false` / `null` (default `null`): the `status` fields of the same name. With `source_app`, `playing` and `track` they produce every state of the desktop app's home window: Apple Music playing or paused, another player, nothing playing, Apple Music open with nothing loaded, not installed. |
| `disconnect_ms` | 0 to 120000: drop every WebSocket client now and refuse new ones for that long, like a backend that stopped (the desktop app shows "reconnecting"). |
| `controls` | which player buttons work, e.g. `{"seek": false, "shuffle": false}` (keys: `play_pause`, `next`, `previous`, `seek`, `shuffle`, `repeat`, `volume`; unnamed keys keep their value). Sent as `playback.controls`; a disabled control sent by a client is ignored. |

Bad input returns HTTP 400 with `{"error": "..."}`. `GET /mock/state` returns the current state, including the track list:

```json
{ "track": 0, "position_ms": 12345, "playing": true, "lyrics_status": "auto",
  "lyrics_offset_ms": 0, "reduced_motion": false,
  "controls": { "play_pause": true, "next": true, "previous": true, "seek": true, "shuffle": true, "repeat": true },
  "shuffle": false, "repeat": "none", "motion": false, "bubbles_header": "song", "bubbles_background": "black", "bubbles_place_card": true, "bubbles_map_moments": true, "lyrics_text_scale": 1.0, "accent_color": "album", "glow_enabled": true, "glow_style": "orbit", "glow_border_px": 6,
  "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7,
  "tracks": [{ "index": 0, "id": "...", "title": "...", "duration_ms": 64000, "word_synced": false }] }
```

Example, frozen at 40 s on track 2 with loading lyrics:

```powershell
Invoke-RestMethod -Method Post http://127.0.0.1:8765/mock/control -ContentType application/json `
  -Body '{"track":2,"position_ms":40000,"playing":false,"lyrics_status":"loading"}'
```

### In a page

```js
import { AfterglowClient } from "../../shared/client.js";
import { currentLine, currentWord } from "../../shared/timing.js";

const ag = new AfterglowClient();               // reconnects on its own
function frame() {
  const pos = ag.livePositionMs();
  const { index, line, progress } = currentLine(ag.syncedLines, pos);
  const word = currentWord(line, pos);          // {index, word, progress}; uses line.words when present
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

### Tests

`.venv\Scripts\python -m pytest tests/test_mock.py` starts the mock on a free port and checks every message type, the order on connect, audio, `set_offset`, `set_settings`, `control`, `status`, art and the control endpoint.

## Lyric drift suite (the playback clock against a simulated Apple Music)

The mock feed above sends exact positions, so it never exercises the backend's playback clock. `mock/smtc_sim.py` does: a simulated Apple Music media session that reports the way Apple Music for Windows was measured to (whole seconds, one report stale, event reports fresh, title before position at a song change, late audio starts, drag bursts), plus the things that make lyrics drift: no timeline for a while, a position that stops updating, the PC's clock jumping, a machine too busy to poll, sleep. It drives the real `Engine` and `PositionClock` on virtual time (no ports, no windows, repeatable to the millisecond) and replays the playback messages through a copy of `web/shared/client.js`'s position logic, guard included.

```powershell
.venv\Scripts\python -m mock.drift                  # table of every case
.venv\Scripts\python -m mock.drift --only sleep     # cases whose name contains "sleep"
.venv\Scripts\python -m mock.drift --json out.json  # plus every message and what a view showed
```

Columns: `wrong word` (seconds the shown word was not the sung one, made-up word grid of 250-650 ms words), `(song)` (of which another song or none was shown), `p95` / `max` (|shown - true| in ms while on the right song), `settle` (worst seconds from a tricky moment until the view stays within 100 ms). `tests/test_drift.py` holds a bar per case; `tests/test_drift_view.mjs` replays every case through the real `web/shared/client.js` and checks it shows exactly the scored positions. To add a case, add a `@_case` function to `mock/drift.py` and its bar to `BARS` in `tests/test_drift.py`.

What the simulation cannot know: how Apple Music behaves on waking from sleep, after a clock jump, or when its timeline goes missing for long. Those cases use plausible behaviour (the timer carries on; reports keep their usual staleness) and check that the backend recovers whatever the first reports say.
