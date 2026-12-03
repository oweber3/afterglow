# Task: audio

Branch: `audio` (if your worktree's branch has another name, rename it first: `git branch -m audio`).

Owns: afterglow/audio.py, tests/test_audio.py, and adding its dependency line(s) to requirements.txt (append only; change no existing line). Nothing else.

Build a standalone module. Do not wire it into the server or engine; that happens later.

- WASAPI loopback capture of the default output device (pyaudiowpatch or soundcard; justify the choice in the module docstring). No microphone.
- An async generator yielding `{"v":1,"type":"audio","level":0..1,"beat":bool}` at about 30 Hz (see "Reserved for step 7: audio" in README.md).
- level: RMS with attack/release smoothing and adaptive peak normalization.
- beat: low-end (about 40–150 Hz) onset detection by spectral flux or energy ratio, with an adaptive threshold and a minimum gap of 250 ms.
- Follow the default output device when it changes, and survive it disappearing (keep yielding level 0, retry quietly). CPU under 3%.
- Keep the signal analysis (level, beat) in pure functions/classes that take sample arrays, separate from capture, so the tests need no audio device. Importing afterglow.audio must not fail on a machine with no audio device.
- A demo: `python -m afterglow.audio` prints a level bar and BEAT markers.
- Tests on synthetic signals: silence, a sine tone, and a 120 BPM click track (beats about 500 ms apart). No new test dependencies beyond what you add to requirements.txt; drive async code with `asyncio.run`.

Run: `.venv\Scripts\python -m pytest` (the whole suite must pass). Also run the demo briefly on this PC and report what you saw; if nothing is playing, say so.
