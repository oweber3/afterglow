"""Replay raw samples from measure_drift --out through the real PositionClock.

    .venv\\Scripts\\python -m tools.replay_samples samples.jsonl

For each track it reports how far each new report landed outside our
estimate ("residual"), how wide the estimate's uncertainty got, and how many
seeks a given threshold would (wrongly) fire during normal playback.
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections import defaultdict

from afterglow.clock import PositionClock

LAG_MS = 40  # typical delay between a report and our poll seeing it


def replay(samples: list[dict], threshold: int) -> tuple[list[int], int, list[float]]:
    """Returns residuals, corrections (estimate moved > 60 ms), and widths."""
    clock = PositionClock(threshold)
    residuals: list[int] = []
    widths: list[float] = []
    seeks = 0
    first = samples[0]
    clock.reset(first["pos"], first["at"], True, first["now"])
    for s in samples[1:]:
        u = clock.update(s["pos"], s["at"], s["playing"], s["at"] + LAG_MS)
        if u.reason in ("seek", "adjust"):
            seeks += 1
        residuals.append(u.drift_ms)
        lo = max(a for a, _ in clock._windows)
        hi = min(b for _, b in clock._windows)
        widths.append(hi - lo)
    return residuals, seeks, widths


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--thresholds", default="0,25,50,100,150,250,500")
    a = ap.parse_args()
    by_track: dict[str, list[dict]] = defaultdict(list)
    titles: dict[str, str] = {}
    with open(a.file, encoding="utf-8") as f:
        for line in f:
            s = json.loads(line)
            by_track[s["tid"]].append(s)
            titles[s["tid"]] = s["title"]

    thresholds = [int(x) for x in a.thresholds.split(",")]
    print(f"{len(by_track)} tracks\n")
    all_res: list[int] = []
    for tid, samples in by_track.items():
        res, _, widths = replay(samples, 10**9)  # no seeks: pure residuals
        all_res += res
        absr = sorted(abs(r) for r in res)
        p95 = absr[int(len(absr) * 0.95)] if absr else 0
        whole = sum(1 for s in samples if s["pos"] % 1000 == 0)
        print(f"{titles[tid][:40]:40}  reports {len(samples):4d} ({whole} whole-second)  "
              f"residual max {absr[-1] if absr else 0:4d} ms  p95 {p95:4d} ms  "
              f"uncertainty after 10/30/60 reports: "
              f"{', '.join(str(round(widths[i])) if len(widths) > i else '-' for i in (9, 29, 59))} ms")
    absr = sorted(abs(r) for r in all_res)
    print(f"\nALL residual: max {absr[-1]} ms  p99 {absr[int(len(absr) * 0.99)]} ms  "
          f"p95 {absr[int(len(absr) * 0.95)]} ms  median {statistics.median(absr):.0f} ms")
    print("\nfalse corrections (estimate moved > 60 ms) during normal playback, by threshold:")
    for t in thresholds:
        n = sum(replay(s, t)[1] for s in by_track.values())
        print(f"  {t:5d} ms: {n}")


if __name__ == "__main__":
    main()
