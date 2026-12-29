# Task: code-review (read-only)

This brief is written for any coding agent (Claude, Codex, Gemini). You are a fresh pair of eyes on a codebase that many agents built quickly. Your job is to find real bugs. You change nothing.

## Hard rules
- Read-only. Do not edit, create, delete, move or format any file in this repository. Do not commit, merge, switch branches, stash or push. Do not run installers or change dependencies in the repo.
- Review the `main` branch as it is in this folder. Other agents are working in separate worktrees under `.claude/worktrees/` and in a sibling folder `..\afterglow-motion-cover`; ignore those folders completely.
- You may run the existing tests, because they do not change the repo: `.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs`, and `npm test` inside `electron/`. Do not run `tests/visual/` (slow, opens windows). Do not start the desktop app, and never start or stop anything on port 8765 (the owner's running app). If you want to try something against the mock feed, use port 8881 (`.venv\Scripts\python mock\feed.py --port 8881`) and stop it afterwards by killing only the process listening on that port.
- Write your report to a file OUTSIDE the repository: `..\afterglow-review\REVIEW.md` (create that folder). Also give a short summary in your final message.
- Never paste real song lyrics into the report.

## What the project is
Afterglow is a free Windows 11 app that shows the song playing in Apple Music as animated, synced lyrics on several monitors, plus an album view and a glowing border around each screen. Read `README.md` first (it documents "Message format v1", the WebSocket contract between the backend and every screen: fields and message types may be added, never renamed or removed) and `CLAUDE.md`.

Layout:
- `afterglow/`: Python backend. `smtc.py` (reads Windows media sessions, playback control), `clock.py` (playback position estimate), `engine.py` (polling, state, pushing messages), `server.py` (FastAPI HTTP + WebSocket), `protocol.py` (message shapes), `config.py` (config.json), `lyrics.py` (lyric providers, LRCLIB, parsing, cache), `audio.py` (loopback capture, level and beat), `monitors.py`, `color.py`.
- `web/shared/`: `client.js` (WebSocket client used by every view, including a guard that stops the lyric position moving backward), `timing.js` (which line and word is current), `cursor.js`, `places.js`, `icons.js`.
- `web/views/<name>/`: six views: kinetic, bubbles, constellation, album, ribbon, neon. `web/test/`: a debug page.
- `electron/`: desktop shell: `main.js`, `lib/`, `settings/` (settings window), `overlay/` (glow border windows), `backend_guard.py` (starts and stops the Python backend), `viewpreload.js`.
- `mock/feed.py`: a fake backend for development.
- `tests/`: Python and JavaScript unit tests.

Known to be mid-rework right now, so review them but mark findings there as "may already be changing": `afterglow/clock.py` (position jumps on noisy Apple Music reports are a known problem being fixed) and `afterglow/lyrics.py` (a second lyric source is being added). The album view (`web/views/album/`) is also being extended elsewhere.

## What to look for, most important first
1. Correctness bugs that a user would hit: wrong state after a track change, pause, seek or reconnect; race conditions between async tasks in the backend (lyrics fetch vs track change, audio start/stop vs client connect/disconnect, config reload vs set_settings writes); message ordering on connect; stale data shown after `track = null`; division by zero or NaN with a missing duration, empty lyrics, a one-word line, a zero-length line; timing edge cases in `timing.js` with real per-word data (`words`, `sung_end_ms`) versus estimated timing; the position guard in `client.js` holding when it should not, or never releasing.
2. Resource and lifecycle problems: leaked tasks, sockets, timers, event listeners, animation loops that never stop, WebGL or canvas resources never released, windows that are not closed, the backend process surviving the app, anything that grows without bound over hours of playback (caches, arrays, DOM nodes).
3. Security: the backend must only serve local pages (check the WebSocket origin check and anything that could let a website the user visits read or control the app); path handling in static file and art serving; what the Electron windows are allowed to do (contextIsolation, nodeIntegration, sandbox, preload surface, navigation to remote pages, IPC handlers that trust their caller); config.json writes; anything that executes or loads content from the network (YAML and TTML parsing must be safe).
4. Contract breaks: anything that renames or removes a documented v1 field or message type, or where `README.md`, `afterglow/protocol.py`, `mock/feed.py` and the clients disagree about a message shape.
5. Robustness on Windows: file locking and atomic writes (the repo lives in a OneDrive folder), paths with spaces and non-ASCII characters, DPI scaling and mixed-DPI monitors in window placement, monitors being plugged and unplugged, the default audio device changing or disappearing, the app being started twice.
6. Performance that matters at 60 fps: per-frame layout thrash, per-frame allocations or DOM queries in the views' animation loops, forced synchronous layouts, expensive filters animated every frame.
7. Tests that cannot fail or do not test what they claim.

Not wanted: style, naming, formatting, "could be refactored", missing comments, or speculative issues you cannot tie to a concrete failure.

## How to work
- Read the code itself, not just the tests or docs. For each suspected bug, trace it far enough to state concrete inputs or a sequence of events and the wrong result. If you can confirm it with an existing test command, a tiny throwaway script outside the repo, or the mock on port 8881, do so and say how. Label each finding CONFIRMED (you reproduced it or the code path is unambiguous) or PLAUSIBLE (you believe it but could not confirm).
- Spend your effort where a bug hurts most: `engine.py`, `server.py`, `smtc.py`, `lyrics.py`, `client.js`, `timing.js`, `electron/main.js`, `electron/lib/`, `electron/settings/`, `electron/overlay/`, then the views.

## Report format (`..\afterglow-review\REVIEW.md`)
Start with a five-line summary: how many findings by severity, and the three you would fix first. Then one entry per finding, most severe first:

```
### <short title>
Severity: critical | high | medium | low
Status: CONFIRMED | PLAUSIBLE
Where: path/to/file.ext:line (and other places involved)
What happens: the concrete sequence of events or inputs, and the wrong result the user would see.
Why: the cause in the code, in two or three sentences.
Suggested fix: one or two sentences; no code required.
How you checked: what you read or ran.
```

End with a short list of areas you did not get to, so nothing is assumed reviewed that was not.
