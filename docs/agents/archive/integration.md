# Task: integration

Branch: `integration` (rename your worktree's branch if needed: `git branch -m integration`).

Owns: afterglow/ (all files), tests/ (Python and .mjs test files at the top level, not tests/visual/), web/test/, mock/, README.md, requirements*.txt, run.ps1, electron/lib/views.js and electron/test/views.test.js. Nothing else: not electron/main.js, not electron/overlay/, not web/views/, not web/shared/, not tests/visual/.

Read README.md fully first (message format v1 is the contract: add, never rename or remove), then afterglow/engine.py, server.py, protocol.py, config.py, clock.py, lyrics.py, audio.py and tests/test_core.py.

## 1. Lyrics
Wire `afterglow.lyrics.fetch_lyrics` into the engine. On a new track: send `lyrics` with status `loading` at once, fetch in the background (never block the polling loop), then send the result (`synced`/`plain`/`instrumental`/`not_found`) using the existing `lyrics` message shape. Cache under the engine's cache directory (`.../Afterglow/cache/lyrics`). A stale fetch (the track changed while it ran) must be dropped, not sent. When the same track's duration is corrected later (README: Apple Music can report a placeholder duration first), re-fetch only if the first result was not `synced`. New clients get the current lyrics state on connect. `track = null` sends `not_found` with no fetch. Tests with a fake fetcher (no network).

## 2. Audio
Wire `afterglow.audio.audio_stream` into the server: broadcast `{"v":1,"type":"audio","level":..,"beat":..}` to connected clients at about 30 Hz (README "Reserved for step 7"). Start capture only while at least one client is connected and stop it when the last disconnects. A config.json key `audio_enabled` (default true) turns it off. A capture failure must never take the server down: log once and carry on without audio. A slow client must not stall the others (drop audio frames for it rather than queueing). Tests with a fake source.

## 3. Views
Add `ribbon` and `neon` to `VIEWS` in protocol.py (keep order: kinetic, bubbles, constellation, ribbon, neon, album_art, off) and to `VIEWS` in electron/lib/views.js so the hotkey cycle includes them (folders are web/views/ribbon/ and web/views/neon/). Update tests and the README's config table.

## 4. Reduced motion
Add a config.json key `reduced_motion` (default false) and send it as a new field `reduced_motion` on the `settings` message (an added field; the views already read it). Hot-reloads like the other settings. Update README and the mock (`/mock/control` may accept `reduced_motion`).

## 5. Timing log label
In the test page's event log, about 3 s after a resume the clock re-centres by more than 400 ms and this is logged as a "seek". Label that case "adjust" instead (clock.py already has an "adjust" reason). This is a labelling change only: do not change when or how far the clock moves. Add a test that a post-resume re-centre is reported as "adjust" and a real seek is still "seek".

## 6. Flaky mock test
tests/test_mock.py::test_control_endpoint fails about one run in three (`assert got["playback"]["playing"] is False` sees True): the test reads a `playback` message that predates the control call (heartbeat or track-change message). Fix the test and/or the mock so it is deterministic (e.g. wait for the playback message that matches the requested state), then run it 20 times in a row to prove it.

## 7. Electron against the real backend
electron/ already starts the real backend by default (`.venv\Scripts\python -m afterglow`); read electron/README.md and electron/lib/backend.js and confirm nothing else is needed. Then check it live, briefly: `cd electron; npm install; npm start` (real backend, port 8765), confirm the backend starts, windows open with real views, lyrics and audio messages flow (connect a WebSocket and count message types for a few seconds), and Ctrl+Alt+Q leaves no process behind and port 8765 free. The PC's owner may be using it: keep each live run under about 15 seconds. If the fix needed is in a file you don't own (electron/main.js), list it under "Requested changes".

## 8. README
Bring README.md up to date: status, lyrics and audio now live, `settings.reduced_motion`, `audio_enabled`, the six views, a "Desktop app" section pointing at electron/README.md (`cd electron; npm install; npm start`), a "Running against the mock" pointer to mock/README.md, the layout and roadmap. Keep the existing documented message shapes exactly; only add.

Run everything before committing: `.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs`, and `npm test` in electron/. All must pass.
