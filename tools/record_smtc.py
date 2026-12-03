"""Record raw media-session reports (and, optionally, the audio envelope) for
offline study of the playback clock. Read only: it never controls the player.

    .venv\\Scripts\\python -m tools.record_smtc --tracks 4 --seconds 1200 --audio

Writes a JSONL file (default: %LOCALAPPDATA%\\Afterglow\\recordings\\smtc-<time>.jsonl,
outside the repo because it contains song titles). One line per distinct
report, plus `audio` lines when --audio is on:

  {"k": "smtc", "seen": wall ms (float) of the first poll that returned it,
   "poll": wall ms of the poll before it (so the report appeared in (poll, seen]),
   "pos", "at", "playing", "tid", "title", "duration", "app"}
  {"k": "audio", "t": wall ms at the end of a 10 ms block, "rms": block RMS}

Every poll is cheap (~20 ms apart), so `seen` is within ~20 ms of when the
session's values changed. tools.replay_samples reads these files.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import threading
import time
from pathlib import Path

import numpy as np

from afterglow.smtc import MediaReader
from afterglow.trackinfo import split_artist_album, track_id

_T0_WALL = time.time() * 1000
_T0_PERF = time.perf_counter()


def wall_ms() -> float:
    """Epoch ms with perf_counter resolution."""
    return _T0_WALL + (time.perf_counter() - _T0_PERF) * 1000


def default_out() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    d = Path(base) / "Afterglow" / "recordings"
    d.mkdir(parents=True, exist_ok=True)
    return d / time.strftime("smtc-%Y%m%d-%H%M%S.jsonl")


class AudioEnvelope(threading.Thread):
    """Loopback capture of the default output device; RMS per 10 ms block.
    A block read at wall time T is taken to end at T (loopback is what the
    device is being fed; the speaker itself may add a few ms)."""

    BLOCK = 480  # 10 ms at 48 kHz

    def __init__(self, sink) -> None:
        super().__init__(daemon=True, name="record-audio")
        self.sink = sink
        self.stop_evt = threading.Event()

    def run(self) -> None:
        import warnings

        import soundcard as sc

        warnings.filterwarnings("ignore", category=sc.SoundcardRuntimeWarning)
        while not self.stop_evt.is_set():
            try:
                self._capture(sc)
            except Exception as e:  # device changed or vanished: reopen the default
                print(f"audio capture restarted ({e})", flush=True)
                self.stop_evt.wait(1.0)

    def _capture(self, sc) -> None:
        speaker = sc.default_speaker()
        mic = sc.get_microphone(speaker.id, include_loopback=True)
        carry = np.zeros(0, dtype=np.float32)
        next_check = time.monotonic() + 2.0
        with mic.recorder(samplerate=48_000, channels=1, blocksize=4800) as rec:
            pending = getattr(rec, "_capture_available_frames", None)
            while not self.stop_evt.is_set():
                if time.monotonic() >= next_check:
                    next_check = time.monotonic() + 2.0
                    if sc.default_speaker().id != speaker.id:
                        return
                time.sleep(0.005)
                chunks = []
                if pending is None:
                    chunks.append(rec.record(numframes=None))
                else:
                    while pending() > 0:
                        chunks.append(rec.record(numframes=None))
                t_end = wall_ms()
                if not chunks:
                    continue
                x = np.concatenate([np.asarray(c, dtype=np.float32).reshape(-1) for c in chunks])
                x = np.concatenate([carry, x])
                n = len(x) // self.BLOCK
                carry = x[n * self.BLOCK:]
                for i in range(n):
                    blk = x[i * self.BLOCK:(i + 1) * self.BLOCK]
                    # block i ends this many samples before the newest one
                    t = t_end - (len(x) - (i + 1) * self.BLOCK) / 48.0
                    self.sink({"k": "audio", "t": round(t, 1),
                               "rms": round(float(np.sqrt(np.mean(blk * blk))), 5)})


async def record(out: Path, seconds: float, want_tracks: int, poll_s: float, audio: bool) -> None:
    lock = threading.Lock()
    out.parent.mkdir(parents=True, exist_ok=True)
    f = open(out, "w", encoding="utf-8")

    def write(obj: dict) -> None:
        with lock:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    env = None
    if audio:
        env = AudioEnvelope(write)
        env.start()
    reader = MediaReader()
    await reader.start()
    end = time.time() + seconds
    last = None
    prev_poll = wall_ms()
    tracks: list[str] = []
    n = 0
    try:
        while time.time() < end:
            snap = await reader.read()
            seen = wall_ms()
            if snap is not None:
                tid = track_id(snap.title, *split_artist_album(snap.artist, snap.album))
                key = (snap.position_ms, snap.updated_at_ms, snap.playing, tid, snap.duration_ms)
                if key != last:
                    if tid not in tracks:
                        if len(tracks) >= want_tracks:
                            break
                        tracks.append(tid)
                        print(f"track {len(tracks)}: {snap.title}", flush=True)
                    last = key
                    n += 1
                    write({"k": "smtc", "seen": round(seen, 1), "poll": round(prev_poll, 1),
                           "pos": snap.position_ms, "at": snap.updated_at_ms, "playing": snap.playing,
                           "tid": tid, "title": snap.title, "duration": snap.duration_ms,
                           "app": snap.source_app})
            prev_poll = seen
            await asyncio.sleep(poll_s)
    finally:
        if env is not None:
            env.stop_evt.set()
            env.join(timeout=2)
        f.close()
    print(f"{n} reports, {len(tracks)} tracks -> {out}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=1200)
    ap.add_argument("--tracks", type=int, default=5, help="stop when a track beyond this many starts")
    ap.add_argument("--poll", type=float, default=0.015)
    ap.add_argument("--audio", action="store_true", help="also record the output's loudness envelope")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    asyncio.run(record(a.out or default_out(), a.seconds, a.tracks, a.poll, a.audio))


if __name__ == "__main__":
    main()
