# Task: clock

Branch: `clock` (rename your worktree's branch if needed: `git branch -m clock`).

Owns: afterglow/clock.py, tools/ (measure_drift.py, replay_samples.py, new tools), tests/test_clock.py (new; move or copy clock tests there rather than editing tests/test_core.py, which another agent may be editing), and a section "Timing" you hand back as text for the README (README.md itself is not yours). If the fix needs a change in afterglow/engine.py or smtc.py (another agent is working in those right now), keep it as small as possible, describe it exactly under "Requested changes", and make clock.py work with both the old and the new call shape.

## The problem (reported by the owner on real Apple Music, tonight)
"The words are delayed", and "sometimes it glitches: sometimes it plays the same thing over and over, sometimes it skips forward in a line. It's all over the place."

The backend log from those sessions shows the playback clock being moved over and over while the music played normally (the owner was not seeking in most of these):
```
track: She (feat. …)                 duration update: None -> 253000
seek at 0.6s (drift -785ms)
seek at 0.5s (drift -527ms)
seek at 5.2s (drift +432ms)
...
track: Cudi Montage                  seek at 0.6s (drift -1964ms)
track: FIELD TRIP                    seek at 0.6s (drift -358ms)
                                     seek at 2.7s (drift +504ms)
                                     seek at 2.7s (drift -527ms)
track: Space Cadet                   seek at 0.7s (drift -890ms)
                                     seek at 9.5s (drift +578ms)
                                     seek at 11.7s (drift -283ms)
track: CARNIVAL                      seek at 0.6s (drift -383ms) / 1.3s (+326) / 2.6s (+142) / 3.1s (-511) / 3.6s (-34)
```
Every one of these steps the position the views use, so words replay (backward step) or skip (forward step). Almost every track start has a backward step of 0.4 to 2 s within the first two seconds. Lyrics also read as late overall, which suggests the position we settle on is behind what is heard.

## What is wanted
A playback clock the views can trust: smooth and monotonic while music plays, never visibly stepping because of reporting noise, quick to follow a real seek/pause/resume/track change, and as close as possible to what is actually heard (not biased late).

## How to work
1. Measure before designing. Music is likely playing on this PC now (Apple Music; do not control it, do not seek or skip; read only). Record raw SMTC samples for several minutes across at least 3 track changes: wall time, reported position, the timeline's last-updated time, playback status, track id (extend tools/measure_drift.py or write a recorder; save recordings outside the repo). Characterise: how often Apple Music reports, how position and last-updated relate, the size and sign of the noise, what happens in the first 3 s of a track (does the reported position restart late? does the track metadata change before or after the audio?), and whether late reports explain a behind-the-music bias (if a report is produced late, position minus elapsed time is too small, so the true offset is nearer the upper envelope of recent samples than their mean). Use tools/replay_samples.py and any existing recordings too.
2. Then design the estimator from what the data shows. Likely ingredients, to be confirmed or rejected by the data: estimate the offset (position − wall time) robustly over a window of reports rather than chasing each one; treat a disagreement as a real seek only when several consecutive reports agree on a new offset (or it is far larger than the noise); apply small corrections by slewing (run a few percent fast or slow for a moment) instead of stepping; at a track start, do not step backward on the first noisy reports; never move backward at all for a correction smaller than the noise band.
3. Keep the outward behaviour: ClockUpdate reasons ("play", "pause", "seek", "adjust", ""), the seek threshold meaning, and what engine.py calls today. A real seek by the user must still land within about 300 ms; pause/resume must still be immediate.
4. Prove it: replay your recordings through the old and the new clock and report, for each: number of visible steps (position discontinuities over 80 ms) while playing with no user action, largest step, mean and worst error against your best estimate of true position, and time to follow a real seek (simulate seeks in the recording). Unit tests with synthetic noisy report streams, including late/stale reports, a track start, pause/resume, real seeks forward and back, and a duration correction.
5. If your data shows a constant residual lateness that the clock cannot remove (e.g. Apple Music's reports are uniformly behind the audio), say how big, and how sure you are, and recommend a default for `lyrics_offset_ms`; do not hard-code it.

Live runs of the backend, if needed, use port 8768 (`.venv\Scripts\python -m afterglow --port 8768`), never 8765 (the owner may be running the app there). Stop by port only.

Run `.venv\Scripts\python -m pytest` before committing; everything must pass. Report in plain language what the data showed, what you changed, the before/after numbers, and anything the owner should check by eye.
