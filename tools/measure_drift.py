"""Measure how far the media session's reported position wanders from a
steady wall clock during normal playback. Used to choose the seek threshold.

    .venv\\Scripts\\python -m tools.measure_drift --seconds 180

Just let music play (no seeking). Pauses, track changes and jumps over 3 s
start a new segment and are excluded from the stats.
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import time

from afterglow.smtc import MediaReader
from afterglow.trackinfo import split_artist_album, track_id

JUMP_MS = 3000


async def measure(seconds: float, poll_s: float) -> None:
    reader = MediaReader()
    await reader.start()
    end = time.time() + seconds
    anchor = None  # (track id, position, wall ms)
    last_sample = None
    drifts: list[int] = []
    gaps: list[int] = []
    last_update_wall = None
    resets = 0
    source = ""
    while time.time() < end:
        snap = await reader.read()
        now = int(time.time() * 1000)
        if snap is None or not snap.playing:
            anchor = None
            await asyncio.sleep(poll_s)
            continue
        source = snap.source_app
        sample = (snap.position_ms, snap.updated_at_ms)
        tid = track_id(snap.title, *split_artist_album(snap.artist, snap.album))
        live = snap.position_ms + max(0, now - snap.updated_at_ms)
        if anchor is None or anchor[0] != tid:
            anchor = (tid, live, now)
            last_sample = sample
            resets += 1
            await asyncio.sleep(poll_s)
            continue
        if sample != last_sample:
            if last_update_wall is not None:
                gaps.append(now - last_update_wall)
            last_update_wall = now
            last_sample = sample
            predicted = anchor[1] + (now - anchor[2])
            drift = live - predicted
            if abs(drift) > JUMP_MS:
                anchor = (tid, live, now)
                resets += 1
            else:
                drifts.append(drift)
                print(f"{time.strftime('%H:%M:%S')}  pos {snap.position_ms/1000:7.2f}s  "
                      f"age {now - snap.updated_at_ms:5d} ms  drift {drift:+5d} ms", flush=True)
        await asyncio.sleep(poll_s)

    print()
    print(f"source: {source or '-'}   segments: {resets}   samples: {len(drifts)}")
    if drifts:
        absd = sorted(abs(d) for d in drifts)
        p95 = absd[min(len(absd) - 1, int(len(absd) * 0.95))]
        print(f"drift ms: mean {statistics.mean(drifts):+.0f}  median |d| {statistics.median(absd):.0f}  "
              f"p95 |d| {p95}  max |d| {absd[-1]}")
    if gaps:
        print(f"update interval ms: median {statistics.median(gaps):.0f}  max {max(gaps)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=180)
    ap.add_argument("--poll", type=float, default=0.1)
    a = ap.parse_args()
    asyncio.run(measure(a.seconds, a.poll))


if __name__ == "__main__":
    main()
