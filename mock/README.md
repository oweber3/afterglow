## Running against the mock

No music app or backend needed. The mock plays the same v1 messages as the real backend, on the same address: `ws://127.0.0.1:8765/ws`. It has two made-up tracks with original lyrics and solid-color covers, and auto-advances when a track ends.

```powershell
.venv\Scripts\python.exe mock\feed.py
```

Options: `--paused`, `--track 0|1`, `--seek <ms>`, `--offset <lyrics_offset_ms>`, `--port <n>`.

Type a command and press Enter in the same terminal:

| Command | Does |
|---|---|
| `p` | pause / resume |
| `s 30` | seek to 30 s |
| `+` / `-` | seek ±10 s |
| `n` / `b` | next / previous track |
| `o 250` | set `lyrics_offset_ms` |
| `q` | quit |

Stop the real backend first (same port). Then in a page:

```js
import { AfterglowClient } from "./shared/client.js";
import { timingAt } from "./shared/timing.js";

const ag = new AfterglowClient();                    // reconnects on its own
const t = timingAt(ag.syncedLines, ag.lyricsPositionMs());
// t.line, t.lineIndex, t.words, t.wordIndex, t.wordProgress, ...
```

Serve the page over `http://localhost` (not `file://`) if you load ES modules, e.g. `python -m http.server` from `web/`.
