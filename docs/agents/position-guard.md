# Task: position-guard

Branch: `position-guard` (rename your worktree's branch if needed: `git branch -m position-guard`).

Owns: web/shared/client.js and tests/test_client.mjs. Nothing else (web/shared/timing.js belongs to another agent right now).

Defence in depth for the views: the lyric position a view reads must never move backward unless a real seek or a track change happened, so a glitch in the backend clock can never replay a word.

In client.js, guard `livePositionMs()` (and `lyricsPositionMs()`; `positionMs()` stays raw for progress bars):
- Keep the highest position returned so far for the current track. If the freshly computed position is lower than that, decide whether it is a real backward seek or noise:
  - Real, so follow it immediately and reset the guard: the track id changed; or the latest `playback` message carries `reason: "seek"` (an optional field the backend will add; also treat "play"/"pause" transitions as resets of the guard's timer, not as permission to go backward); or, when no `reason` field is present at all, the position is behind the guard by more than 1500 ms; or playback restarted from near 0 (repeat).
  - Noise: return the held (highest) position instead, i.e. the position freezes until the real clock catches up. Never hold for more than 2500 ms: if the real position is still behind after that, accept it (the guard must not hide a genuine change forever).
- A change in lyrics offset (`setOffset` / settings.lyrics_offset_ms) is a deliberate move: reset the guard.
- While paused the position is fixed; a paused backward change of any size is a seek.
- Expose `ag.guardStats` ({ holds, lastHoldMs }) for debugging, and an option `new AfterglowClient({ guardPosition: true })` defaulting to true, so tests and the test page can turn it off.
- Pure additions: no existing behaviour changes when the position only moves forward.
Tests with a fake clock: small backward jitter (−300 ms) is held and released when caught up; −5 s is followed at once; `reason: "seek"` with −300 ms is followed at once; track change resets; offset change resets; hold never exceeds 2500 ms; paused seek followed; guard off returns raw positions.

Run `node --test tests/test_*.mjs`; all must pass. Report the public additions.
