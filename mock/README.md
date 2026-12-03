## Running against the mock

No music app or backend needed. The mock speaks message format v1 on the same address as the real backend (`ws://127.0.0.1:8765/ws`), serves the repo's `web/` folder at `/` the same way, and has three made-up tracks with original synced lyrics. Each track has an instrumental intro, a gap line, a fast section and a line naming a real city (Lisbon, Tokyo, Chicago). Album art is a solid-color JPEG at `/art/<id>.jpg`. When a track ends, the next one starts.

Stop the real backend first (same port), then:

```powershell
.venv\Scripts\python.exe mock\feed.py
```

On connect a client gets `track`, `lyrics`, `playback`, `settings`, `monitors` (a fake 3-monitor desk: 2560x1440 primary `kinetic`, 2560x1440 `album_art`, 1080x1920 portrait rotated 270 `bubbles`). After that: `audio` at 30 Hz with a beat every 500 ms (silent while paused), and `playback` on every change plus a heartbeat every 2 s. `set_offset` is applied and broadcast as `settings` (not saved to disk). `subscribe` is accepted (the mock sends no `debug`). Unknown messages are ignored.

### Opening a view

Start the mock, then open the view in a browser. Pages are served by the mock itself, so the client finds the feed on its own:

- `http://127.0.0.1:8765/views/<name>/` (for example `views/kinetic`)
- `http://127.0.0.1:8765/test/` (the test page)
- the client's `?ws=ws://127.0.0.1:8766/ws` query parameter points a page at a different feed

### Flags

| Flag | Meaning |
|---|---|
| `--port N` | listen port (default 8765); `--host` (default 127.0.0.1) |
| `--track N` | starting track 0, 1 or 2, or `none` for nothing playing |
| `--position MS` | starting position (`--seek` also works) |
| `--paused` | start paused |
| `--lyrics-status S` | force `loading`, `synced`, `plain`, `instrumental` or `not_found` |
| `--offset MS` | starting `lyrics_offset_ms` |
| `--reduced-motion` | send `settings.reduced_motion: true` |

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

Bad input returns HTTP 400 with `{"error": "..."}`. `GET /mock/state` returns the current state, including the track list:

```json
{ "track": 0, "position_ms": 12345, "playing": true, "lyrics_status": "auto",
  "lyrics_offset_ms": 0, "reduced_motion": false, "tracks": [{ "index": 0, "id": "...", "title": "...", "duration_ms": 64000 }] }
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
  const word = currentWord(line, pos);          // {index, word, progress}
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

### Tests

`.venv\Scripts\python -m pytest tests/test_mock.py` starts the mock on a free port and checks every message type, the order on connect, audio, `set_offset`, art and the control endpoint.
