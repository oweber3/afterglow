"""Simulate the Mac player reader (AppleScript, no timestamp of its own, slow
and jittery replies) through the backend clock and the views' lyric position,
and count what a viewer would see: freezes and jumps of the lyrics.

    .venv\\Scripts\\python -m tools.mac_clock_sim
    .venv\\Scripts\\python -m tools.mac_clock_sim --minutes 10 --seeds 5 --json out.json

The chain, as it runs on a Mac:

  reader   afterglow.platform.macos.media.MediaReader.read(), the real code,
           with a fake AppleScript runner: each read takes `ms` (drawn from a
           scenario's delay distribution) and Music reads `player position`
           at some moment inside the reply (see --sample-at). The true
           position is wall time since the song started (one long song,
           playing throughout).
  engine   the poll loop reduced to the clock: a read, then a 250 ms wait;
           clock.update() with the snapshot; a playback message on every
           change and a 2 s heartbeat (afterglow/engine.py).
  view     web/shared/client.js livePositionMs() with its position guard
           (the position never moves backward without a real seek: it holds
           still instead), sampled at 60 frames a second; the message reaches
           the view 2 ms after it is sent.

Per scenario it prints, over normal playback (the first 6 s are skipped):

  holds      times the view's position held still (the guard) for 50 ms or more
  hold max   the longest such hold (ms)
  jumps      frames where the position moved more than 80 ms beyond the frame time
  jump max   the largest such jump (ms)
  back       frames where the shown position moved backward (a guard reset)
  seeks      playback messages labelled "seek" (none are real here)
  err mean / p95 / max   |shown - true| in ms (shown includes no lyrics lead)
"""

from __future__ import annotations

import argparse
import asyncio
import inspect
import json
import random
import statistics
from dataclasses import dataclass, field
from typing import Callable

from afterglow.clock import PositionClock
from afterglow.engine import HEARTBEAT_MS, POLL_INTERVAL_S, SEEK_REPORT_MS, SEEK_THRESHOLD_MS
from afterglow.platform.macos import media

EVENT_MS = 16.7  # Music answers about one Apple event per screen frame
FRAME_MS = 1000 / 60
WS_LATENCY_MS = 2
SKIP_MS = 6000
SONG_MS = 3_600_000


@dataclass
class Scenario:
    name: str
    delay: Callable[[random.Random], float]  # one read's run time (ms)


def _nominal(r: random.Random) -> float:
    return r.uniform(42, 55)


def _jitter(r: random.Random) -> float:
    return r.uniform(50, 300)


def _spikes(r: random.Random) -> float:
    return 1000.0 if r.random() < 0.03 else r.uniform(50, 300)


SCENARIOS = [
    Scenario("nominal 42-55 ms", _nominal),
    Scenario("jitter 50-300 ms", _jitter),
    Scenario("jitter + 3% 1 s", _spikes),
]


@dataclass
class Msg:
    t: float  # when the view has it
    playing: bool
    pos: int
    sampled_at: int
    rate: float
    reason: str


class GuardedView:
    """web/shared/client.js positionMs() + livePositionMs() (guardPosition on),
    for one track, without the lyrics shift (a constant)."""

    def __init__(self) -> None:
        self.playback: Msg | None = None
        self.g: dict | None = None
        self.has_reason = True  # the backend sends playback.reason

    def receive(self, m: Msg) -> None:
        g = self.g
        if g is not None:
            if m.reason == "seek":
                self.g = None
            elif m.reason in ("play", "pause") or (self.playback and self.playback.playing != m.playing):
                g["hold_start"] = None
        self.playback = m

    def position(self, now: float) -> float:
        p = self.playback
        if p is None:
            return 0.0
        pos = p.pos + (now - p.sampled_at) * p.rate if p.playing else p.pos
        return max(pos, 0.0)

    def live(self, now: float) -> tuple[float, bool]:
        """(shown position, held by the guard)."""
        raw = self.position(now)
        g = self.g
        if g is None:
            self.g = {"high": raw, "hold_start": None, "now": now}
            return raw, False
        g["now"] = now
        if raw >= g["high"]:
            g["high"] = raw
            g["hold_start"] = None
            return raw, False
        behind = g["high"] - raw
        if not self.playback.playing:
            self.g = None
            return self.live(now)
        if self.position(now) <= 1500 and behind > 1500:
            self.g = None
            return self.live(now)
        if g["hold_start"] is None:
            g["hold_start"] = now
        if now - g["hold_start"] > 2500:
            self.g = None
            return self.live(now)
        return g["high"], True


def _sample_time(r: random.Random, t0: float, ms: float, mode: str) -> float:
    """When Music read `player position` inside a reply that started at t0
    and took ms. Its three events take EVENT_MS each once Music answers."""
    last = max(t0, t0 + ms - 3 * EVENT_MS)  # the position event's own start, at the latest
    if mode == "start":
        return t0 + min(ms, EVENT_MS / 2)
    if mode == "end":
        return last + EVENT_MS / 2
    return r.uniform(t0, last) + EVENT_MS / 2  # "random": anywhere the wait could have been


async def simulate(scen: Scenario, seed: int, minutes: float, sample_at: str) -> dict:
    r = random.Random(seed)
    clock_now = [0.0]
    truth_start = 1_000_000.0  # wall ms when the song was at 0
    pending: list[tuple[float, float, float]] = []  # (t0, ms, sample time) for the next read

    async def fake_run(source: str, cache: bool = True, timed: bool = False):
        if source == media.MODES_SCRIPT:
            return [False, "off"]
        t0, ms, ts = pending.pop()
        pos_s = (ts - truth_start) / 1000
        values = ["playing", pos_s, "Song", "Artist", "Album", SONG_MS / 1000, "ABCDEF0123456789"]
        return (values, t0, ms) if timed else values

    reader = media.MediaReader(run=fake_run, is_running=lambda: True, clock=lambda: clock_now[0])
    clock = PositionClock(SEEK_THRESHOLD_MS, SEEK_REPORT_MS)
    clock.duration_ms = SONG_MS
    clock.forget_player(media.SOURCE_APP)
    takes_slack = "slack_ms" in inspect.signature(clock.update).parameters

    view = GuardedView()
    msgs: list[Msg] = []
    t = truth_start + 3000.0
    end = t + minutes * 60_000
    started = False
    last_sent = -1e18
    seeks = 0

    def send(now: int, reason: str) -> None:
        nonlocal last_sent
        msgs.append(Msg(now + WS_LATENCY_MS, clock.playing, clock.position(now),
                        now, clock.rate(now), reason))
        last_sent = now

    while t < end:
        ms = scen.delay(r)
        pending.append((t, ms, _sample_time(r, t, ms, sample_at)))
        clock_now[0] = t
        snap = await reader.read()
        now = int(t + ms)
        if snap is not None:
            if not started:
                started = True
                clock.reset(snap.position_ms, snap.updated_at_ms, snap.playing, now)
                send(now, "track")
            else:
                kw = {}
                if takes_slack:
                    kw["slack_ms"] = getattr(snap, "position_slack_ms", None)
                upd = clock.update(snap.position_ms, snap.updated_at_ms, snap.playing, now, **kw)
                if upd.changed and upd.reason == "seek":
                    seeks += 1
                if upd.changed or now - last_sent >= HEARTBEAT_MS:
                    send(now, upd.reason if upd.changed else "")
        t = t + ms + POLL_INTERVAL_S * 1000

    # The view, frame by frame.
    holds: list[float] = []
    jumps: list[float] = []
    back = 0
    errs: list[float] = []
    hold_from: float | None = None
    i = 0
    prev: float | None = None
    f = msgs[0].t
    while f < end:
        while i < len(msgs) and msgs[i].t <= f:
            view.receive(msgs[i])
            i += 1
        shown, held = view.live(f)
        counted = f - truth_start >= SKIP_MS + 3000
        if held and hold_from is None:
            hold_from = f
        elif not held and hold_from is not None:
            if counted and f - hold_from >= 50:
                holds.append(f - hold_from)
            hold_from = None
        if counted and prev is not None:
            step = shown - prev
            if step < -1:
                back += 1
            elif step - FRAME_MS > 80:
                jumps.append(step - FRAME_MS)
            errs.append(abs(shown - (f - truth_start)))
        prev = shown
        f += FRAME_MS
    errs.sort()
    return {
        "scenario": scen.name, "seed": seed, "sample_at": sample_at,
        "holds": len(holds), "hold_max": max(holds, default=0.0),
        "jumps": len(jumps), "jump_max": max(jumps, default=0.0),
        "back": back, "seeks": seeks,
        "err_mean": statistics.fmean(errs), "err_p95": errs[int(0.95 * (len(errs) - 1))], "err_max": errs[-1],
        "minutes": minutes,
    }


def combine(rows: list[dict]) -> dict:
    out = dict(rows[0])
    for k in ("holds", "jumps", "back", "seeks"):
        out[k] = sum(x[k] for x in rows)
    for k in ("hold_max", "jump_max", "err_max", "err_p95"):
        out[k] = max(x[k] for x in rows)
    out["err_mean"] = statistics.fmean(x["err_mean"] for x in rows)
    out["minutes"] = sum(x["minutes"] for x in rows)
    out.pop("seed", None)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--minutes", type=float, default=10, help="simulated playing time per seed")
    ap.add_argument("--seeds", type=int, default=3)
    ap.add_argument("--sample-at", default="random,end", help="where in a reply Music reads the position: "
                    "start, random, end (comma-separated for several)")
    ap.add_argument("--json", help="write the rows to this file")
    a = ap.parse_args()
    rows = []
    for mode in a.sample_at.split(","):
        for scen in SCENARIOS:
            runs = [asyncio.run(simulate(scen, s, a.minutes, mode)) for s in range(a.seeds)]
            rows.append(combine(runs))
    cols = ["scenario", "sample_at", "minutes", "holds", "hold_max", "jumps", "jump_max", "back", "seeks",
            "err_mean", "err_p95", "err_max"]
    fmt = lambda v: f"{v:.0f}" if isinstance(v, float) else str(v)  # noqa: E731
    cells = [[fmt(r[c]) for c in cols] for r in rows]
    w = [max(len(c), *(len(x[i]) for x in cells)) for i, c in enumerate(cols)]
    print("  ".join(c.ljust(w[i]) if i < 2 else c.rjust(w[i]) for i, c in enumerate(cols)))
    for x in cells:
        print("  ".join(v.ljust(w[i]) if i < 2 else v.rjust(w[i]) for i, v in enumerate(x)))
    if a.json:
        with open(a.json, "w", encoding="utf-8") as fh:
            json.dump(rows, fh, indent=1)


if __name__ == "__main__":
    main()
