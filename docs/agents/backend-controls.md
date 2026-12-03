# Task: backend-controls

Branch: `backend-controls` (rename your worktree's branch if needed: `git branch -m backend-controls`).

Owns: afterglow/ (all files), tests/test_*.py, web/test/, mock/, README.md. Nothing else.

Read README.md (message format v1 is the contract: add, never rename or remove), afterglow/smtc.py, engine.py, server.py, protocol.py, config.py first.

## 1. Playback control (new client → server message, additive to v1)
`{"v":1,"type":"control","action":"play_pause|next|previous|seek|shuffle|repeat","position_ms": <int, seek only>}`
- Implement on the current SMTC session: TryTogglePlayPauseAsync, TrySkipNextAsync, TrySkipPreviousAsync, TryChangePlaybackPositionAsync (position in 100 ns ticks), TryChangeShuffleActiveAsync (toggle), TryChangeAutoRepeatModeAsync (cycle none → list → track → none). Look the winrt Windows.Media.Control API up rather than guessing names.
- Never block the polling loop; ignore unknown actions; clamp seek to [0, duration]; a failed or unsupported call is logged at debug and otherwise ignored. After a successful seek/play/pause push a fresh `playback` message promptly (do not wait for the 2 s heartbeat).
- Report what the session supports. Add to `playback` a new field `"controls": {"play_pause": bool, "next": bool, "previous": bool, "seek": bool, "shuffle": bool, "repeat": bool}` from the session's playback info controls (is_play_pause_toggle_enabled / is_next_enabled / is_previous_enabled / is_playback_position_enabled / is_shuffle_enabled / is_repeat_enabled), plus `"shuffle": bool|null` and `"repeat": "none"|"track"|"list"|null` for the current state. All false/null when there is no session.
- Same WebSocket origin rule as today applies (local pages only).

## 2. Settings (config.json keys and `settings` message fields, all additive)
Add, with validation, defaults, hot reload and README docs: `glow_enabled` (true), `glow_style` ("orbit" | "pulse", default "orbit"), `glow_border_px` (4..8, default 6), `glow_brightness` (0..1, default 1), `glow_beat_sensitivity` (0..1, default 0.6). Keep `reduced_motion` and `lyrics_offset_ms` as they are. All of these go out on the `settings` message.
Add a client → server message `{"v":1,"type":"set_settings","settings":{...}}` that validates and applies any subset of: lyrics_offset_ms, reduced_motion, glow_*, all_monitors_enabled, and `monitors: {"<id>": {"view": ..., "enabled": ...}}`; saves config.json atomically, preserving unknown keys; and broadcasts the resulting `settings` and `monitors` messages. Unknown keys are ignored; invalid values are rejected per key without failing the rest. `set_offset` keeps working.

## 3. Status for the settings window
Add a new server → client message `status` (sent on connect and on change, at most once a second): `{"v":1,"type":"status","source_app": str|null, "track_title": str|null, "track_artist": str|null, "lyrics_status": str, "audio": "on"|"off"|"unavailable", "version": str}`.

## 4. Mock
Bring mock/feed.py in line: accept `control` (play_pause/seek/next/previous act on the mock's own playback; shuffle/repeat toggle fake state), send `controls`/`shuffle`/`repeat` in playback, send the new settings fields, accept `set_settings`, send `status`. `/mock/control` may take `controls` to simulate unsupported buttons. Update mock/README.md and tests/test_mock.py.

## 5. Tests and docs
Unit tests with a fake SMTC session (no real media session needed) for every action, unsupported controls, seek clamping, set_settings validation and persistence, status throttling. README: document every addition in the message format section.

Live check (short): with any media playing on this PC, start the backend on port 8767 (`--port 8767`), connect a WebSocket, print the `controls` object, send play_pause twice (so playback ends in the state it started in) and confirm two playback messages reflect it. If nothing is playing, say so. Do not skip tracks or seek in the owner's music. Stop the backend by its port.

Run `.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs`, and `npm test` in electron/ before committing.
