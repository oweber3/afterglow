"""Measure how far the media session's reported position wanders from a
steady wall clock during normal playback. Used to choose the seek threshold.

    .venv\\Scripts\\python -m tools.measure_drift --tracks 4 --seconds 1800

Just let music play (no seeking). Each track gets its own anchor; pauses and
jumps over 3 s start a new segment and are excluded from the stats. Stops
after --tracks distinct tracks have been seen (the first is usually partial,
so --tracks 4 gives 3 full tracks) or after --seconds.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
from dataclasses import dataclass, field

from afterglow.smtc import MediaReader
from afterglow.trackinfo import split_artist_album, track_id

JUMP_MS = 3000


@dataclass
class TrackStats:
    title: str
    drifts: list[int] = field(default_factory=list)
    gaps: list[int] = field(default_factory=list)
    first_reports: list[str] = field(default_factory=list)


def summarize(label: str, drifts: list[int], gaps: list[int]) -> str:
    if not drifts:
        return f"{label}: no samples"
    absd = sorted(abs(d) for d in drifts)
    p95 = absd[min(len(absd) - 1, int(len(absd) * 0.95))]
    gap = f"  update every {statistics.median(gaps):.0f} ms (max {max(gaps)})" if gaps else ""
    return (f"{label}: n={len(drifts)}  mean {statistics.mean(drifts):+.0f}  "
            f"min {min(drifts):+d}  max {max(drifts):+d}  p95|d| {p95}  max|d| {absd[-1]}{gap}")


async def measure(seconds: float, poll_s: float, want_tracks: int, out: str | None) -> None:
    raw = open(out, "w", encoding="utf-8") if out else None
    reader = MediaReader()
    await reader.start()
    end = time.time() + seconds
    tracks: dict[str, TrackStats] = {}
    order: list[str] = []
    anchor = None  # (track id, live position, wall ms)
    last_sample = None
    last_update_wall = None
    big_jumps = 0
    source = ""
    while time.time() < end:
        snap = await reader.read()
        now = int(time.time() * 1000)
        if snap is None or not snap.playing:
            anchor = None
            last_update_wall = None
            await asyncio.sleep(poll_s)
            continue
        source = snap.source_app
        sample = (snap.position_ms, snap.updated_at_ms)
        tid = track_id(snap.title, *split_artist_album(snap.artist, snap.album))
        if raw and sample != last_sample:
            raw.write(json.dumps({"tid": tid, "title": snap.title, "pos": snap.position_ms,
                                  "at": snap.updated_at_ms, "now": now, "playing": snap.playing,
                                  "duration": snap.duration_ms}) + "\n")
            raw.flush()
        live = snap.position_ms + max(0, now - snap.updated_at_ms)
        if tid not in tracks:
            if len(order) >= want_tracks:
                break
            tracks[tid] = TrackStats(snap.title)
            order.append(tid)
            print(f"\n== track {len(order)}: {snap.title}  (reported {snap.position_ms} ms, "
                  f"age {now - snap.updated_at_ms} ms, duration {snap.duration_ms})", flush=True)
        st = tracks[tid]
        if len(st.first_reports) < 6 and sample != last_sample:
            st.first_reports.append(f"{snap.position_ms}@{now - snap.updated_at_ms}")
        if anchor is None or anchor[0] != tid:
            anchor = (tid, live, now)
            last_sample = sample
            last_update_wall = None
            await asyncio.sleep(poll_s)
            continue
        if sample != last_sample:
            if last_update_wall is not None:
                st.gaps.append(now - last_update_wall)
            last_update_wall = now
            last_sample = sample
            drift = live - (anchor[1] + (now - anchor[2]))
            if abs(drift) > JUMP_MS:
                big_jumps += 1
                print(f"   jump {drift:+d} ms (excluded, re-anchored)", flush=True)
                anchor = (tid, live, now)
            else:
                st.drifts.append(drift)
                print(f"   pos {snap.position_ms/1000:7.2f}s  age {now - snap.updated_at_ms:5d} ms  "
                      f"drift {drift:+5d} ms", flush=True)
        await asyncio.sleep(poll_s)

    print(f"\n==== source: {source or '-'}   tracks: {len(order)}   excluded jumps: {big_jumps}")
    all_d: list[int] = []
    all_g: list[int] = []
    for i, tid in enumerate(order, 1):
        st = tracks[tid]
        all_d += st.drifts
        all_g += st.gaps
        print(summarize(f"track {i} ({st.title[:30]})", st.drifts, st.gaps))
        print(f"   first reports (pos@age ms): {', '.join(st.first_reports)}")
    print(summarize("ALL", all_d, all_g))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=1800)
    ap.add_argument("--tracks", type=int, default=4)
    ap.add_argument("--poll", type=float, default=0.1)
    ap.add_argument("--out", help="also write every raw sample to this JSONL file")
    a = ap.parse_args()
    asyncio.run(measure(a.seconds, a.poll, a.tracks, a.out))


if __name__ == "__main__":
    main()
