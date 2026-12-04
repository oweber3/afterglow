"""Lyric drift suite: replay the tricky playback cases through the real
backend (Engine + PositionClock) with a simulated Apple Music session
(mock/smtc_sim.py), and score how far what the views show is from the music.

    .venv\\Scripts\\python -m mock.drift                 # the table
    .venv\\Scripts\\python -m mock.drift --only sleep    # cases whose name contains "sleep"
    .venv\\Scripts\\python -m mock.drift --json out.json # also save every case's messages

Columns: wrong word (seconds the shown word was not the sung word, over the
scored part of the case; "(song)": of which the view showed another song or
none), p95 / max (|shown - true| in ms, while on the right song), settle (worst seconds from a tricky moment until the
view stays within 100 ms). No ports, no windows: everything is virtual time.
tests/test_drift.py holds the bar for every case.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from mock.smtc_sim import AppleMusic, Scenario, World, run_scenario, score  # noqa: E402

S = 1000
At = Callable[[int, Callable[[], None]], None]


def _case(name: str, about: str, end: int, marks: list[int], score_from: int = 0):
    def wrap(fn: Callable[[World, AppleMusic, At], None]) -> Scenario:
        sc = Scenario(name, about, fn, end, score_from, marks)  # type: ignore[arg-type]
        CASES.append(sc)
        return sc
    return wrap


CASES: list[Scenario] = []


def _playing(at: At, p: AppleMusic, track: int = 0, pos: int = 0, tau: int = 0) -> None:
    at(tau, lambda: p.play_track(tau, track, pos))


@_case("steady", "plain playback, nothing happens (the baseline)", 60 * S, [0], score_from=3 * S)
def _steady(w, p, at):
    _playing(at, p)


@_case("late_start", "a new song whose audio starts 1.1 s after its first report", 40 * S, [10 * S])
def _late_start(w, p, at):
    _playing(at, p)
    # Measured: song time 0 lands 188 ms before to 25 ms after the first
    # timer report (~1.2 s after the start report); 1.1 s is in that range.
    at(10 * S, lambda: p.play_track(10 * S, 1, late_ms=1100))


@_case("join_midway", "Afterglow starts while a song is 73 s in", 40 * S, [0])
def _join(w, p, at):
    _playing(at, p, pos=73_400, tau=-5 * S)


@_case("scrub_forward", "drag the progress bar from 30 s to 95 s", 60 * S, [30 * S])
def _scrub_fwd(w, p, at):
    _playing(at, p)
    at(30 * S, lambda: p.scrub(30 * S, 95_000))


@_case("scrub_back", "drag the progress bar from 60 s back to 20 s", 90 * S, [60 * S])
def _scrub_back(w, p, at):
    _playing(at, p)
    at(60 * S, lambda: p.scrub(60 * S, 20_000))


@_case("seek_single", "a seek reported by one report (not a drag): +10 s, then -10 s, mid-second",
       70 * S, [30_370, 45_370])
def _seek_single(w, p, at):
    # Apple Music for Windows seeks (its bar, and ours through it) come as a
    # drag burst (scrub cases); this is the lone-report kind (other players,
    # the Mac). Whole-second reports place it only to +-0.5 s (README "Limits").
    _playing(at, p)
    at(30_370, lambda: p.seek(30_370, p.true(30_370)[1] + 10_000))
    at(45_370, lambda: p.seek(45_370, p.true(45_370)[1] - 10_000))


@_case("pause_short", "pause for 3 s", 60 * S, [30 * S, 33 * S])
def _pause_short(w, p, at):
    _playing(at, p)
    at(30 * S, lambda: p.pause(30 * S))
    at(33 * S, lambda: p.resume(33 * S))


@_case("pause_long", "pause for 10 minutes", 660 * S, [30 * S, 630 * S])
def _pause_long(w, p, at):
    _playing(at, p)
    at(30 * S, lambda: p.pause(30 * S))
    at(630 * S, lambda: p.resume(630 * S))


@_case("resume_unreported", "pause, then a resume the session reports only by its status", 60 * S,
       [30 * S, 34 * S])
def _resume_quiet(w, p, at):
    _playing(at, p)
    at(30 * S, lambda: p.pause(30 * S))
    at(34 * S, lambda: p.resume(34 * S, report=False))


@_case("track_end", "a song ends and the next one starts on its own", 70 * S, [50 * S], score_from=5 * S)
def _track_end(w, p, at):
    _playing(at, p, pos=140_000, tau=-10 * S)


@_case("join_after_event", "Afterglow starts just after a resume or seek (its first report is fresh)",
       40 * S, [0])
def _join_event(w, p, at):
    _playing(at, p, pos=150_370, tau=-200)


@_case("double_skip", "skip twice in quick succession", 60 * S, [20 * S, 20_600])
def _double_skip(w, p, at):
    _playing(at, p)
    at(20 * S, lambda: p.skip(20 * S))
    at(20_600, lambda: p.skip(20_600))


@_case("no_timeline_short", "the session gives no position for 0.7 s", 60 * S, [30 * S])
def _no_tl_short(w, p, at):
    _playing(at, p)
    p.no_timeline.append((30 * S, 30_700))


@_case("no_timeline_long", "the session gives no position for 3 s", 60 * S, [30 * S])
def _no_tl_long(w, p, at):
    _playing(at, p)
    p.no_timeline.append((30 * S, 33 * S))


@_case("no_timeline_new_song", "no position for 3 s, then another song is playing", 60 * S, [31 * S])
def _no_tl_new(w, p, at):
    _playing(at, p)
    p.no_timeline.append((30 * S, 33 * S))
    at(31 * S, lambda: p.skip(31 * S))


@_case("stale_position", "the session stops updating the position for 5 s while the song plays",
       60 * S, [30 * S])
def _stale(w, p, at):
    _playing(at, p)
    p.frozen.append((30 * S, 35 * S))


@_case("clock_forward", "the PC's clock jumps 5 s ahead (time sync)", 60 * S, [30_100])
def _clock_fwd(w, p, at):
    _playing(at, p)
    w.jumps.append((30_100, 5000))  # between two polls


@_case("clock_back", "the PC's clock jumps 5 s back (time sync)", 60 * S, [30_100])
def _clock_back(w, p, at):
    _playing(at, p)
    w.jumps.append((30_100, -5000))


@_case("clock_jump_no_timeline", "the clock jumps 5 s ahead while the session gives no position for 1 s",
       60 * S, [30_300])
def _clock_no_tl(w, p, at):
    _playing(at, p)
    p.no_timeline.append((30 * S, 31 * S))
    w.jumps.append((30_300, 5000))


@_case("busy", "the machine is too busy to poll for 3 s", 60 * S, [30 * S])
def _busy(w, p, at):
    _playing(at, p)
    w.busy.append((30 * S, 33 * S))


@_case("sleep", "the PC sleeps for 30 minutes mid-song and wakes with the song going on", 1860 * S,
       [1830_100])
def _sleep(w, p, at):
    _playing(at, p)
    at(30_100, lambda: p.sleep(30_100, 1830_100))


@_case("sleep_clock_stops", "as sleep, on a PC whose monotonic clock stops while asleep", 1860 * S,
       [1830_100])
def _sleep_stops(w, p, at):
    w.mono_sleeps = False
    _playing(at, p)
    at(30_100, lambda: p.sleep(30_100, 1830_100))


def run_all(only: str | None = None):
    out = []
    for sc in CASES:
        if only and only not in sc.name:
            continue
        run = run_scenario(sc)
        out.append((sc, run, score(run)))
    return out


def table(results) -> str:
    rows = [f"{'case':<24} {'wrong word':>10} {'(song)':>7} {'p95 ms':>7} {'max ms':>7} {'settle s':>8}"]
    for sc, _run, s in results:
        rows.append(f"{sc.name:<24} {s.wrong_word_s:>9.2f}s {s.wrong_song_s:>6.2f}s {s.p95_ms:>7.0f}"
                    f" {s.max_ms:>7.0f} {s.settle_s:>8.2f}")
    return "\n".join(rows)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="run only cases whose name contains this")
    ap.add_argument("--json", help="save scores, every case's messages and what a view showed here"
                    " (tests/test_drift_view.mjs replays them through web/shared/client.js)")
    args = ap.parse_args(argv)
    results = run_all(args.only)
    print(table(results))
    if args.json:
        data = [{"case": sc.name, "about": sc.about, "wrong_word_s": s.wrong_word_s,
                 "wrong_song_s": s.wrong_song_s, "p95_ms": s.p95_ms,
                 "max_ms": s.max_ms, "settle_s": s.settle_s,
                 "messages": [{"tau": t, "wall": run.world.wall(t), **m} for t, m in run.msgs],
                 "wall_jumps": run.world.jumps, "sleeps": run.world.sleeps,
                 # what web/shared/client.js should show: [tau, wall clock, position], every sample
                 "shown": [[t, wall, round(pos, 3)] for t, wall, pos in s.shown]}
                for sc, run, s in results]
        Path(args.json).write_text(json.dumps(data, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
