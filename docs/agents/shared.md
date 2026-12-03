# Task: shared

Status: already running in its own session on branch `worktree-frontend-shared`. Do not start a second copy.

Owns: web/shared/client.js, web/shared/timing.js, mock/, and the README section "Running against the mock".

- client.js: ES module. WebSocket client (default ws://127.0.0.1:8765/ws, overridable with a ?ws= query param). Keeps the latest track/playback/lyrics/settings/audio messages. Reconnects automatically with backoff. livePositionMs() = playing ? position_ms + (Date.now() - sampled_at_ms) : position_ms, clamped to [0, duration], plus lyrics_offset_ms. setOffset(ms) sends set_offset. Events: onTrack, onLyrics, onPlayback, onAudio, onSettings.
- timing.js: pure functions. currentLine(lines, posMs) and currentWord(line, posMs): split each line's time across its words, weighted by word length (letters + 2). Return the index plus progress from 0 to 1 within the word. Handle gap lines (text "") and positions before the first line.
- mock/feed.py: a mock server speaking v1 exactly on the same host, port and path. 3 made-up tracks with original synced lyrics (include a gap line, an instrumental intro, a fast section, and a line naming a real city). Solid-color placeholder art at /art/<id>.jpg. Playback ticks in real time. Keys: space pause, left/right seek ±10 s, n next track. Fake {"v":1,"type":"audio","level":0..1,"beat":bool} at 30 Hz, with a beat about every 500 ms.
- Tests: node --test for timing.js, plus a smoke test that the mock sends every message type when a screen connects.
