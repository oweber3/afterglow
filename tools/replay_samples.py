"""Replay recorded media-session reports through the playback clock, the way
the engine and the views use it, and score what a viewer would see.

    .venv\\Scripts\\python -m tools.replay_samples rec.jsonl [more.jsonl ...]
    .venv\\Scripts\\python -m tools.replay_samples rec*.jsonl --seeks 20 --describe

Recordings come from tools.record_smtc (or the older tools.measure_drift --out).
Each recording is run through:

  old           tools.clock_v1 (the clock before the Dec 2026 rework), engine as it was
  new           afterglow.clock with the engine as it is (forget_player() without the app)
  new+engine    afterglow.clock with the requested engine change (forget_player(app))

and, for the new clock, two kinds of view: ones that use the playback
message's `rate` (requested protocol/client change) and ones that extrapolate
at 1x like today's client.js. Per run it prints:

  back      backward steps (the view's position jumps back > 5 ms) during
            normal playback (no seek, pause or track change)
  fwd       forward jumps over 80 ms during normal playback
  largest   the largest step of either sign during normal playback
  start<5s  backward steps in the first 5 s of a track
  error     mean / 95th percentile / worst |view - true position|, and the
            mean signed error (negative = behind the music)
  follow    (with --seeks N) time from a simulated user seek until the view
            is within 500 ms of the new position and stays there for 3 s

"True position" is reconstructed offline from a steady stretch's reports
(past and future), reading each Apple Music timer report as the position at
the previous report's time (README "Timing"); that is what lines the reports
up with the audio. The engine is simulated as it runs: a poll every 250 ms,
a playback message on every clock change and a 2 s heartbeat.
"""

from __future__ import annotations

import argparse
import importlib
import json
import random
import statistics
from dataclasses import dataclass, field, replace
from typing import Callable

POLL_MS = 250
HEARTBEAT_MS = 2000
VISIBLE_STEP_MS = 80
BACK_STEP_MS = 5
# A seek is "followed" once the view is this close and stays there. Whole-second
# reports can't place a new position closer than +-500 ms until the reports
# slide across a second boundary, for any clock.
FOLLOW_MS = 500
CONSISTENT_MS = 20  # offline: windows this close count as agreeing
MAX_TRUTH_WIDTH = 150  # offline truth with more doubt than this is not scored
APP = "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"
SHOW_STEPS = False


@dataclass
class Report:
    seen: float  # wall ms when it first showed up in a poll
    at: int  # the session's last-updated time
    pos: int
    playing: bool
    tid: str
    title: str = ""
    duration: int | None = None
    synthetic: bool = False


def load(path: str) -> tuple[list[Report], list[tuple[float, float]]]:
    reports: list[Report] = []
    audio: list[tuple[float, float]] = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = json.loads(line)
            if s.get("k") == "audio":
                audio.append((s["t"], s["rms"]))
                continue
            reports.append(Report(float(s.get("seen", s.get("now"))), s["at"], s["pos"], s["playing"],
                                  s["tid"], s.get("title", ""), s.get("duration")))
    reports.sort(key=lambda r: r.seen)
    audio.sort()
    return reports, audio


# -- offline truth -------------------------------------------------------------
@dataclass
class Segment:
    tid: str
    lo: float  # feasible offsets (true position - wall clock)
    hi: float
    first_at: int  # wall time the stretch is known from / to
    last_at: int
    n: int

    @property
    def offset(self) -> float:
        return (self.lo + self.hi) / 2

    @property
    def width(self) -> float:
        return self.hi - self.lo


def timer_windows(reports: list[Report]) -> list[tuple[int, Report, float, float]]:
    """(index, report, lo, hi) for each playing timer report, read as the
    position at the previous report's time. The first report after a start,
    resume or gap has no usable previous report and is skipped."""
    out = []
    for i in range(1, len(reports)):
        p, r = reports[i - 1], reports[i]
        if not (r.playing and p.playing and p.tid == r.tid):
            continue
        if not 400 <= r.at - p.at <= 2500:
            continue
        out.append((i, r, r.pos - p.at, r.pos - p.at + 1000))
    return out


def segments(reports: list[Report]) -> tuple[list[Segment], set[int]]:
    """Split each track's timer reports into steady stretches (constant
    offset). A report that disagrees with its stretch while the next one agrees
    again is a stray (returned by index) and ignored."""
    segs: list[Segment] = []
    strays: set[int] = set()
    cur: Segment | None = None
    wins = timer_windows(reports)
    for k, (i, r, lo, hi) in enumerate(wins):
        prev_i = wins[k - 1][0] if k else -1
        contiguous = cur is not None and cur.tid == r.tid and prev_i == i - 1
        if contiguous:
            if lo <= cur.hi + CONSISTENT_MS and hi >= cur.lo - CONSISTENT_MS:
                cur.lo, cur.hi = max(cur.lo, lo), min(cur.hi, hi)
                if cur.lo > cur.hi:
                    cur.lo = cur.hi = (cur.lo + cur.hi) / 2
                cur.last_at, cur.n = r.at, cur.n + 1
                continue
            nxt = wins[k + 1] if k + 1 < len(wins) else None
            if nxt is not None and nxt[0] == i + 1 and nxt[2] <= cur.hi + CONSISTENT_MS \
                    and nxt[3] >= cur.lo - CONSISTENT_MS:
                strays.add(i)
                continue
        # The stretch is known from the previous report's time (what r describes).
        cur = Segment(r.tid, lo, hi, reports[i - 1].at, r.at, 1)
        segs.append(cur)
    return segs, strays


def started_tracks(reports: list[Report]) -> set[str]:
    """Tracks whose start is in the recording (a playing 0 s report among their first few)."""
    first: dict[str, list[Report]] = {}
    for r in reports:
        first.setdefault(r.tid, [])
        if len(first[r.tid]) < 4:
            first[r.tid].append(r)
    return {tid for tid, rs in first.items() if any(r.pos == 0 and r.playing for r in rs)}


class Truth:
    """True position at any wall time, where the recording pins it down."""

    def __init__(self, reports: list[Report]) -> None:
        self.segs, self.strays = segments(reports)
        self.reports = reports

    def segment_at(self, t: float, tid: str) -> Segment | None:
        for s in self.segs:
            if s.tid == tid and s.first_at <= t <= s.last_at:
                return s
        return None

    def offset_at(self, t: float, tid: str) -> float | None:
        s = self.segment_at(t, tid)
        if s is not None and s.n >= 5 and s.width <= MAX_TRUTH_WIDTH:
            return s.offset
        return None


# -- simulated seeks -------------------------------------------------------------
@dataclass
class Seek:
    t: float  # wall time of the user's action
    jump: int
    tid: str
    seg: Segment


def splice_seeks(reports: list[Report], truth: Truth, n: int, seed: int,
                 immediate: bool) -> tuple[list[Report], list[Seek]]:
    """Insert up to n user seeks (at most one per track, inside a long steady
    stretch): from wall time T the true position jumps by X for the rest of the
    track. Later reports are regenerated like Apple Music's: a timer report
    carries the (whole-second) position at the previous report's time. With
    `immediate` the player also reports at once (+30 ms), carrying the new
    position at that moment."""
    rng = random.Random(seed)
    # Only a track's last stretch: nothing the user did later in that track
    # (pauses, scrubs) gets tangled with the simulated seek.
    last = {s.tid: s for s in truth.segs}
    long = [s for s in last.values() if s.n >= 40 and s.width <= MAX_TRUTH_WIDTH]
    rng.shuffle(long)
    one_per_track: dict[str, Segment] = {}
    for s in long:
        one_per_track.setdefault(s.tid, s)
    seeks = []
    for s in list(one_per_track.values())[:n]:
        t = rng.uniform(s.first_at + 10_000, s.last_at - 12_000)
        if t <= s.first_at:
            continue
        # Keep the user's action clear of the player's own timer reports.
        while any(abs(r.at - t) < 200 for r in reports if r.tid == s.tid):
            t += 150
        x = rng.choice([-1, 1]) * rng.choice([500, 1500, 3000, 10_000, 10_000, 30_000, rng.randint(400, 60_000)])
        if t + s.offset + x < 3000:  # can't seek before the start
            x = -x
        if x > 0:  # nor so far that the (simulated) track ends before the recording does
            x = min(x, max(1000, int(s.last_at - t - 15_000)))
        seeks.append(Seek(t, x, s.tid, s))
    out = list(reports)
    for sk in sorted(seeks, key=lambda s: s.t):
        s = sk.seg

        def true_pos(at: float) -> float | None:
            seg = truth.segment_at(at, s.tid) or (s if at <= s.last_at else None)
            if seg is None:
                return None
            return at + seg.offset + (sk.jump if at > sk.t else 0)

        new: list[Report] = []
        prev: Report | None = None
        for r in out:
            if r.tid == s.tid and r.at > sk.t:
                tp = None
                if r.playing and prev is not None and prev.playing and 400 <= r.at - prev.at <= 2500:
                    anchor = prev.at
                    if immediate and prev.at <= sk.t:
                        anchor = sk.t + 30  # the timer report after the seek report
                    tp = true_pos(anchor)
                if tp is None:  # an event or paused report: just shifted
                    tp = r.pos + sk.jump
                r = replace(r, pos=max(0, int(tp // 1000 * 1000)), synthetic=True)
            if r.tid == s.tid:
                prev = r
            new.append(r)
        if immediate:
            at = int(sk.t + 30)
            new.append(Report(sk.t + 45, at, max(0, int(true_pos(at) // 1000 * 1000)), True, s.tid, synthetic=True))
        out = sorted(new, key=lambda r: r.seen)
    return out, seeks


# -- engine + view simulation ------------------------------------------------------
@dataclass
class Message:
    t: float
    tid: str
    playing: bool
    pos: int
    rate: float = 1.0
    reason: str = ""
    duration: int | None = None


def run_engine(reports: list[Report], make_clock: Callable[[], object], phase: float = 0.0,
               name_player: bool = False) -> list[Message]:
    """The engine's poll loop, reduced to what drives the clock."""
    clock = make_clock()
    msgs: list[Message] = []
    track = None
    last_sent = -1e18
    i = 0
    t = reports[0].seen + phase
    end = reports[-1].seen + 3000
    cur: Report | None = None
    first = True

    def send(now: int, reason: str = "") -> None:
        rate = clock.rate(now) if hasattr(clock, "rate") else 1.0
        msgs.append(Message(now, track, clock.playing, clock.position(now), rate, reason, clock.duration_ms))

    while t <= end:
        while i < len(reports) and reports[i].seen <= t:
            cur = reports[i]
            i += 1
        if cur is not None:
            now = int(t)
            if first:
                first = False
                clock.forget_player(APP) if name_player else clock.forget_player()
            if cur.tid != track:
                track = cur.tid
                clock.duration_ms = cur.duration
                clock.reset(cur.pos, cur.at, cur.playing, now)
                send(now, "track")
                last_sent = t
            else:
                if cur.duration != clock.duration_ms:
                    clock.duration_ms = cur.duration
                upd = clock.update(cur.pos, cur.at, cur.playing, now)
                if upd.changed or t - last_sent >= HEARTBEAT_MS:
                    send(now, upd.reason)
                    last_sent = t
        t += POLL_MS
    return msgs


def view_position(m: Message, t: float, use_rate: bool) -> float:
    if not m.playing:
        return m.pos
    pos = m.pos + (t - m.t) * (m.rate if use_rate else 1.0)
    return min(pos, m.duration) if m.duration else pos  # client.js clamps to the duration


@dataclass
class Score:
    steps: list[float] = field(default_factory=list)
    start_back: int = 0  # backward steps in a track's first 5 s
    start_jump: int = 0  # steps over 80 ms (either way) in a track's first 5 s
    starts: int = 0  # track starts scored
    errors: list[float] = field(default_factory=list)
    follow: list[float] = field(default_factory=list)
    stalls: int = 0
    bursts: int = 0

    def add(self, other: "Score") -> None:
        self.steps += other.steps
        self.start_back += other.start_back
        self.start_jump += other.start_jump
        self.starts += other.starts
        self.errors += other.errors
        self.follow += other.follow
        self.stalls += other.stalls
        self.bursts += other.bursts

    def cols(self) -> list[str]:
        back = sum(1 for s in self.steps if s < -BACK_STEP_MS)
        fwd = sum(1 for s in self.steps if s > VISIBLE_STEP_MS)
        largest = max(self.steps, key=abs, default=0)
        e = sorted(abs(x) for x in self.errors) or [0]
        bias = statistics.mean(self.errors) if self.errors else 0
        out = [f"{back:4d}", f"{fwd:4d}", f"{largest:+6.0f}", f"{self.starts:4d}", f"{self.start_back:4d}", f"{self.start_jump:4d}",
               f"{self.stalls:4d}", f"{self.bursts:4d}",
               f"{statistics.mean(e):5.0f}", f"{e[int(len(e) * .95)]:5.0f}", f"{e[-1]:6.0f}", f"{bias:+6.0f}"]
        if self.follow:
            f = sorted(self.follow)
            out += [f"{statistics.median(f):6.0f}", f"{f[-1]:6.0f}"]
        return out


HEADER = ["back", "fwd", "largest", "starts", "<5s back", "<5s jump", "stalls", "bursts", "err mean", "p95", "worst", "bias"]
GUARD_MS = 1500  # the view-side guard freezes on a backward move smaller than this
SPEED_SPAN_MS = 150


def guarded_speed_events(msgs: list[Message], use_rate: bool, skip: Callable[[float], bool]) -> tuple[int, int]:
    """What a guarded view shows (it freezes on a backward move under 1.5 s
    until the clock catches up): count stalls and catch-up bursts, i.e.
    stretches of more than 150 ms where its position advances at under 0.5x
    or over 1.5x, during normal playback."""
    stalls = bursts = 0
    k = 0
    shown = None
    track = None
    hist: list[tuple[float, float]] = []
    state = ""  # "", "stall", "burst"
    t = msgs[0].t
    while t < msgs[-1].t:
        while k + 1 < len(msgs) and msgs[k + 1].t <= t:
            k += 1
        m = msgs[k]
        if not m.playing or m.tid != track or skip(t):
            shown, track, hist, state = None, m.tid, [], ""
            t += 25
            continue
        p = view_position(m, t, use_rate)
        if shown is not None and p < shown and shown - p < GUARD_MS:
            p = shown
        shown = p
        hist.append((t, p))
        while hist and hist[0][0] < t - SPEED_SPAN_MS:
            hist.pop(0)
        if t - hist[0][0] >= SPEED_SPAN_MS - 25:
            speed = (p - hist[0][1]) / (t - hist[0][0])
            now_state = "stall" if speed < 0.5 else "burst" if speed > 1.5 else ""
            if now_state and now_state != state:
                if now_state == "stall":
                    stalls += 1
                else:
                    bursts += 1
            state = now_state
        t += 25
    return stalls, bursts


def score(msgs: list[Message], truth: Truth, use_rate: bool, seeks: list[Seek] = ()) -> Score:
    sc = Score()

    def true_pos(t: float, tid: str) -> float | None:
        off = truth.offset_at(t, tid)
        if off is None:
            return None
        for sk in seeks:
            if sk.tid == tid and t > sk.t:
                off += sk.jump
        return t + off

    # Tracks that started during the recording (not joined mid-way).
    started = started_tracks(truth.reports)
    starts: dict[str, float] = {}
    for m in msgs:
        if m.reason == "track" and m.tid in started:
            starts.setdefault(m.tid, m.t)
    sc.starts = len(starts)
    for a, b in zip(msgs, msgs[1:]):
        if not (a.tid == b.tid and a.playing and b.playing) or b.reason in ("play", "track"):
            continue
        if any(sk.t - 100 <= b.t <= sk.t + 4000 for sk in seeks if sk.tid == b.tid):
            continue  # the user's seek (and the report that shows it) is not noise
        step = b.pos - view_position(a, b.t, use_rate)
        if abs(step) < 2:  # whole-ms rounding
            continue
        sc.steps.append(step)
        if b.tid in starts and b.t - starts[b.tid] < 5000:
            sc.start_back += step < -BACK_STEP_MS
            sc.start_jump += abs(step) > VISIBLE_STEP_MS
        if SHOW_STEPS and (step < -BACK_STEP_MS or step > VISIBLE_STEP_MS):
            print(f"      step {step:+6.0f} ms at {b.pos / 1000:7.2f} s into {b.tid} ({b.reason})")
    # Errors on a 20 ms grid, skipping 1.5 s around play/pause/track changes
    # (250 ms polling is inherently behind there) and 6 s after a user seek.
    events = [b.t for a, b in zip(msgs, msgs[1:]) if a.playing != b.playing or a.tid != b.tid]

    def skip(t: float) -> bool:
        return (any(abs(e - t) < 1500 for e in events)
                or any(sk.tid and -100 <= t - sk.t < 4000 for sk in seeks))

    sc.stalls, sc.bursts = guarded_speed_events(msgs, use_rate, skip)
    k = 0
    t = msgs[0].t
    ev = 0
    while t < msgs[-1].t:
        while k + 1 < len(msgs) and msgs[k + 1].t <= t:
            k += 1
        while ev < len(events) and events[ev] < t - 1500:
            ev += 1
        m = msgs[k]
        near_event = ev < len(events) and abs(events[ev] - t) < 1500
        if m.playing and not near_event and not any(0 <= t - sk.t < 6000 for sk in seeks):
            tp = true_pos(t, m.tid)
            if tp is not None and (not m.duration or tp < m.duration):  # past the end: clamped
                sc.errors.append(view_position(m, t, use_rate) - tp)
        t += 20
    for sk in seeks:
        idx = 0
        settled = None
        t = sk.t
        while t < sk.t + 30_000 and settled is None:
            ok, u = True, t
            while u < t + 3000:
                while idx + 1 < len(msgs) and msgs[idx + 1].t <= u:
                    idx += 1
                m = msgs[idx]
                tp = true_pos(u, sk.tid)
                if tp is None or not m.playing or abs(view_position(m, u, use_rate) - tp) > FOLLOW_MS:
                    ok = False
                    break
                u += 50
            if ok:
                settled = t - sk.t
            t += 50
            idx = 0
        sc.follow.append(settled if settled is not None else 30_000)
    return sc


# -- characterisation --------------------------------------------------------------
def describe(reports: list[Report], audio: list[tuple[float, float]], truth: Truth) -> None:
    play = [r for r in reports if r.playing]
    gaps = [b.at - a.at for a, b in zip(play, play[1:]) if a.tid == b.tid and b.at > a.at]
    lag = [r.seen - r.at for r in play]
    tracks = list(dict.fromkeys(r.tid for r in reports))
    whole = all(r.pos % 1000 == 0 for r in reports)
    print(f"{len(reports)} reports, {len(tracks)} tracks, {'whole seconds' if whole else 'exact'}, "
          f"{len(audio)} audio blocks")
    if gaps:
        g = sorted(gaps)
        print(f"report interval: median {statistics.median(g):.0f} ms, p5 {g[len(g) // 20]}, "
              f"p95 {g[len(g) * 19 // 20]}, min {g[0]}, max {g[-1]}")
        print(f"report seen after its timestamp: median {statistics.median(lag):.0f} ms")
    # How consistent each reading is, per stretch
    own_bad = stale_bad = 0
    for s in truth.segs:
        if s.n < 5:
            continue
        rs = [r for r in reports if r.tid == s.tid and r.playing and s.first_at < r.at <= s.last_at]
        if len(rs) > 5:
            lo = max(r.pos - r.at for r in rs)
            hi = min(r.pos - r.at + 1000 for r in rs)
            own_bad = max(own_bad, lo - hi)
    print(f"stretches: {len(truth.segs)}; widths (stale reading): "
          f"{', '.join(f'{s.width:.0f}' for s in truth.segs if s.n >= 5)} ms; "
          f"worst conflict if read at face value: {own_bad:.0f} ms; strays: {len(truth.strays)}")
    prev = None
    for s in truth.segs:
        if prev is not None and prev.tid == s.tid and s.n >= 5 and prev.n >= 5:
            print(f"   position moved {s.offset - prev.offset:+.0f} ms mid-track (not a pause)")
        prev = s
    # Track starts: when the audio began vs the first "0 s" report and the timer reports.
    for i in range(1, len(reports)):
        a, b = reports[i - 1], reports[i]
        if a.tid == b.tid:
            continue
        seg = next((s for s in truth.segs if s.tid == b.tid and s.n >= 5), None)
        zero = next((r for r in reports[i:i + 5] if r.tid == b.tid and r.pos == 0), None)
        if seg is None or zero is None:
            continue
        nxt = [r for r in reports[i:i + 40] if r.tid == b.tid and r.pos == 0]
        first_adv = next((r for r in reports[i:i + 40] if r.tid == b.tid and r.pos >= 1000 and r.at > zero.at),
                         None)
        line = (f"   track start {b.title[:24]!r}: first 0 s report at T; reports stay at 0 s until "
                f"{nxt[-1].at - zero.at:+.0f} ms; first 1 s report {first_adv.at - zero.at if first_adv else 0:+.0f} ms; "
                f"stale reading puts song time 0 at T{-seg.offset - zero.at:+.0f} ms")
        onset = audio_onset(audio, zero.at)
        if onset is not None:
            line += f"; audio began at T{onset - zero.at:+.0f} ms"
        print(line)


def audio_onset(audio: list[tuple[float, float]], t0: float) -> float | None:
    """First sound after at least 100 ms of silence, within 3 s of t0."""
    quiet = 0
    for t, r in audio:
        if t < t0 - 3000:
            continue
        if t > t0 + 3000:
            break
        if r < 0.001:
            quiet += 1
        elif quiet >= 10:
            return t
        else:
            quiet = 0
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--seeks", type=int, default=0, help="also splice in up to N simulated user seeks per file")
    ap.add_argument("--describe", action="store_true", help="print what each recording shows")
    ap.add_argument("--phases", type=int, default=4, help="poll phases to average over")
    ap.add_argument("--steps", action="store_true", help="list every backward step and forward jump")
    a = ap.parse_args()
    global SHOW_STEPS
    SHOW_STEPS = a.steps
    new_mod = importlib.import_module("afterglow.clock")
    old_mod = importlib.import_module("tools.clock_v1")
    runs = [
        ("old", lambda: old_mod.PositionClock(25, 400), False, False),
        ("new, 1x views", lambda: new_mod.PositionClock(25, 400), False, False),
        ("new, rate views", lambda: new_mod.PositionClock(25, 400), False, True),
        ("new+engine, 1x views", lambda: new_mod.PositionClock(25, 400), True, False),
        ("new+engine, rate views", lambda: new_mod.PositionClock(25, 400), True, True),
    ]
    totals = {name: Score() for name, *_ in runs}
    seek_totals = {(name, imm): Score() for name, *_ in runs for imm in (True, False)}
    for path in a.files:
        reports, audio = load(path)
        truth = Truth(reports)
        print(f"\n### {path}")
        if a.describe:
            describe(reports, audio, truth)
        print(f"   {'':24}" + " ".join(f"{h:>8}" for h in HEADER))
        for name, make, named, use_rate in runs:
            agg = Score()
            for p in range(a.phases):
                msgs = run_engine(reports, make, p * POLL_MS / a.phases, named)
                agg.add(score(msgs, truth, use_rate))
            totals[name].add(agg)
            print(f"   {name:24}" + " ".join(f"{c:>8}" for c in agg.cols()))
        if a.seeks:
            for imm in (True, False):
                spliced, seeks = splice_seeks(reports, truth, a.seeks, 1, imm)
                if not seeks:
                    continue
                for name, make, named, use_rate in runs:
                    sc = score(run_engine(spliced, make, 0, named), truth, use_rate, seeks)
                    seek_totals[(name, imm)].add(sc)
    print("\n### ALL recordings (normal playback)")
    print(f"   {'':24}" + " ".join(f"{h:>8}" for h in HEADER))
    for name in totals:
        print(f"   {name:24}" + " ".join(f"{c:>8}" for c in totals[name].cols()))
    if a.seeks:
        for imm in (True, False):
            label = "seek reported at once" if imm else "seek seen at the next timer report"
            print(f"\n### ALL recordings with simulated seeks ({label})")
            print(f"   {'':24}" + " ".join(f"{h:>8}" for h in HEADER + ["follow med", "worst"]))
            for name, *_ in runs:
                sc = seek_totals[(name, imm)]
                if sc.follow:
                    print(f"   {name:24}" + " ".join(f"{c:>8}" for c in sc.cols()) + f"   (n={len(sc.follow)})")


if __name__ == "__main__":
    main()
