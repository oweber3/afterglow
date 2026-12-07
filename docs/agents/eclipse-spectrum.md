# Task: eclipse-spectrum

You work in your own checkout of branch `feat/eclipse-look` (already prepared for you). Make a branch `feat/eclipse-spectrum` from it and commit there. Never push. Port for anything you start: 8934; stop it by its port when done. Headless browsers only: never launch Electron or a headed/full-screen browser window (the owner is using this PC).

Python setup in your checkout: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`.

Read first: CLAUDE.md, README.md's `audio` message section, afterglow/audio.py, afterglow/protocol.py (audio_msg), mock/feed.py (how it fakes audio), web/views/eclipse/cover.js (the level meter) and docs/agents/eclipse-contract.md.

## Goal
The Eclipse cover screen has a level meter (a row of bars). Today every bar follows the one overall loudness `level`, so the bars rise and fall together in a fixed pattern and don't look like the music. Make each bar follow its own slice of the actual sound.

## Backend (afterglow/)
- Add a `spectrum` field to the `audio` message: a list of 24 numbers from 0 to 1, rounded to 2 decimals, lowest frequency first. Bands are log-spaced from 40 Hz to 16 kHz. This is an **added** field (message format v1: never rename or remove anything; `level` and `beat` stay exactly as they are).
- Compute it from an FFT of the most recent ~2048 samples (Hann window), per band the mean magnitude, converted to dB, mapped to 0..1 against an adaptive per-band reference so quiet and loud songs both fill the meter (similar in spirit to LevelMeter's adaptive peak), with a light tilt so treble bars aren't always near zero. Smooth each band over time: fast rise (~30 ms), slower fall (~200 ms), so the bars bounce rather than flicker. Silence / no device / paused: all zeros (and the existing final level-0 message gets a zero spectrum too).
- Keep it cheap: reuse arrays, no per-tick allocations beyond numpy's FFT output, nothing that blocks the event loop longer than today. It must also work for the Mac path (audio sent in on /audio-in goes through the same Analyzer).
- Add `spectrum` to the mock's fake audio messages (mock/feed.py) with plausible moving values, so views can be tested without real audio.
- Document `spectrum` in README.md's `audio` section (one line, like `level`).
- Tests in tests/test_audio.py (or a new tests/test_audio_spectrum.py): length 24 and range 0..1; a 80 Hz sine lights the low bars and not the high ones; a 6 kHz sine lights the high bars and not the low ones; silence gives zeros; rise is faster than fall; the message still has `level` and `beat` unchanged.

## View (web/views/eclipse/cover.js only)
- When a fresh `audio` message has a `spectrum`, draw the meter from it: resample the 24 values to the number of bars (keep the current bar count and look), with the existing per-bar smoothing so it stays smooth at the view's frame rate (30 fps on Balanced).
- Without `spectrum` (an older backend) or with no fresh audio, keep today's behaviour exactly (level-driven bars, calm idle motion). Reduced motion: keep today's behaviour.
- Put the resampling in a small pure function and test it in a new tests/test_eclipse_spectrum.mjs.
- Check it headless against the mock (port 8934) at 1080x1920 with a `suite` parameter that gives this window the `cover` role (see the contract); look at a few screenshots taken ~100 ms apart and confirm the bars differ from each other and change over time.

Do not touch any other file under web/views/eclipse/ or anything else not named here. If something else needs changing, put it under "Requested changes".

## Done means
- `.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs` and `npm test` in electron/ (run `npm ci` there first if needed) all pass.
- Commits on `feat/eclipse-spectrum`: `feat: Eclipse's level meter follows the music, bass to treble` (plus `test:` commits as needed).
- Final message: what you built, test results, CPU cost of the spectrum per tick (measure it), Requested changes.
