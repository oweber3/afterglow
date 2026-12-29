# Brief: rebuild the beat finder the standard way

Branch `feat/beat-tracker` (worktree `C:\dev\afterglow-wt\afterglow-beat-tracker`), cut from
`feat/lights-beat-feel`. Neither is merged into `develop` yet. Don't merge or push; the lead reviews.

## Why

The beat clock drives the screens' glow and the lights' "Follow the beat". It hears only a
low-band (40-150 Hz) kick detector (`BeatDetector` in `afterglow/audio.py`) at 30 ticks a second,
turned into on/off onsets, then a comb fit over onset pairs plus a phase-locked grid with
lock/unlock rules (`afterglow/rhythm.py`). Basslines read as kicks, snares and hi-hats are ignored,
trap 808s don't sit on the beat, and timing is quantised to 33 ms. On `feat/lights-beat-feel` it
was patched with more rules (octave switching, a tempo prior, Deezer tempo hints, hint doubt);
it works better but it is a pile of special cases. Replace it with the established real-time
approach.

## What to build

The standard causal beat tracker (Ellis 2007 / BTrack, Stark, Davies & Plumbley 2009; the same
parts librosa uses offline), in numpy, no new dependencies (aubio, madmom, essentia, BeatNet and
librosa were checked: no usable wheels for Windows + Mac on Python 3.12, or far too heavy):

1. **Onset strength**: a continuous onset detection function from the whole spectrum (log
   magnitude, mel or log-spaced bands, half-wave rectified spectral flux, summed), at about
   100 frames a second (hop of about 10 ms), computed from all the samples in each tick, not one
   window per tick. Not thresholded into on/off.
2. **Tempo**: autocorrelation (or a comb-filter bank) of the last 6-8 s of that function, weighted
   by a log-Gaussian prior around 120 BPM, 50-200 BPM. A Deezer tempo (`set_hint`, see below)
   replaces or strongly weights this when present, and is still dropped when the audio
   consistently names another tempo that isn't a 2:3 / 3:4 / 2:1 relative.
3. **Beat phase**: BTrack's cumulative score (each frame's onset strength plus the best-weighted
   score about one beat back), predicting the next beat; a beat is emitted at the predicted time.
   A confidence value from how well the score agrees with the predictions gives "locked".

Keep what the rest of the app reads, unchanged (README "Message format v1" is the contract):
the `audio` message's `beat`, `tempo` (50-200 or null), `next_beat_ms` (null until locked) and
`energy`; `BeatClock.set_hint(bpm)` and the `tempo_hint` plumbing (`audio_stream`, `AudioPump`,
`afterglow/tempolookup.py`); `Analyzer.frame()`; the lights' fallback of flashing on detected
kicks while unlocked (`afterglow/lights/show.py` reads `beat` while `tempo` is null, so keep
`beat` meaning "a kick/onset" when unlocked). `level`, `spectrum` and `SectionEnergy` stay as
they are. CPU: the whole analysis must stay light (it runs 30 times a second all the time music
plays); measure it with `python -m afterglow.audio 20` and keep it within about twice today's.

## Files you own

`afterglow/rhythm.py`, `afterglow/audio.py` (the beat parts), `tests/test_rhythm.py`,
`tests/test_audio.py` (beat parts), README's `audio` section (what the fields mean, if that
changes) and this brief. Anything else: write it up under "Requested changes".

## How to judge it

Recordings of real songs are in `C:\dev\afterglow-beat-recordings` (outside the repo: never
commit them or copy them into the repo). `evaluate.py` there scores a tracker on them:

    PYTHONPATH=. .venv/Scripts/python C:/dev/afterglow-beat-recordings/evaluate.py
    PYTHONPATH=. .venv/Scripts/python C:/dev/afterglow-beat-recordings/evaluate.py --no-hints

Baseline (today's clock on `feat/lights-beat-feel`), with Deezer hints:

| Song | truth | first lock | locked | right tempo |
|---|---|---|---|---|
| Digits (trap) | 132.1 | 2.7 s | 41% | 90% |
| Get Lucky | 116.1 | 2.0 s | 95% | 100% |
| Dreams | 120.2 | 1.5 s | 97% | 100% |
| Blinding Lights | 170.8 | 9.3 s | 75% | 90% |
| Someone Like You (no hint) | 67.0 | 29.8 s | 38% | 100% |
| Otis | 94.6 | 12.0 s | 85% | 100% |

Without hints: Digits 4% locked at a wrong tempo, Get Lucky 66%, Dreams 71% (sometimes 60),
Blinding Lights 73%, Someone Like You 38%, Otis 38%.

The new tracker replaces the old one only if it is at least as good on every song and clearly
better overall, with hints and without (most songs have no Deezer tempo). Beat timing isn't
scored by the script (no hand-marked beats): also check that the beats it emits fall on the
kicks (onset strength peaks) in the recordings, for example by printing beat times next to the
strongest onsets, and say how you checked. If it doesn't win, say so and stop; don't force it.

Tests use synthetic audio or onsets only (click tracks, made-up rhythms with bass notes between
kicks, trap-like patterns, a ballad with sparse kicks, silence, a tempo change), never real songs.
Keep or rewrite today's rhythm tests so the behaviours they pin down still hold.

## Rules

Follow CLAUDE.md. Python tests: `.venv\Scripts\python -m pytest -q`; JS: `node --test "tests/*.mjs"`
and `npm test` in electron/ (`npm ci` first in this worktree). One known flaky test:
`tests/test_volume.py::test_stuck_volume_workers_are_bounded` (unrelated). Don't use port 8765 or
8766 (the owner's apps). No windows that take over the screen. Commit on this branch with
Conventional Commit messages written for users. Final message: what changed, the evaluate.py
table before and after (both modes), test results, CPU before and after, requested changes.
