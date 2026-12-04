"""Lyric drift suite (mock/drift.py): every tricky playback case, replayed
through the real Engine and PositionClock with a simulated Apple Music
session, must keep what views show close to the music.

Bars per case: seconds of the wrong word, 95th percentile error while on the
right song (ms), and the worst time from a tricky moment until the view stays
within 100 ms. Numbers before the fixes of December 2026 are in the comments;
cases without a "before" note were already at their bar. What is left in a
case is what whole-second, one-report-stale positions allow (README "Timing",
"Limits"), not a known bug: see the case's notes. tests/test_drift_view.mjs
checks the scored positions against web/shared/client.js itself.
"""

from __future__ import annotations

import pytest

from afterglow.clock import PositionClock, WallClockWatch
from mock.drift import CASES
from mock.smtc_sim import run_scenario, score

# case: (wrong word s, p95 ms, settle s)
BARS = {
    "steady": (0.1, 20, 0.5),
    # Audio starts ~1.1 s late: seen at the third "0 s" report (~2.2 s in);
    # the step back is an "adjust" (nothing is sung yet), so views hold 2.5 s.
    "late_start": (5.0, 900, 4.0),
    # Joining mid-track: within a second until the reports pin the phase.
    "join_midway": (7.0, 260, 25.0),
    "scrub_forward": (0.6, 50, 1.5),
    "scrub_back": (0.6, 50, 1.5),
    # A lone seek report places a mid-second seek to +-0.5 s (README "Limits").
    "seek_single": (6.0, 200, 12.0),
    "pause_short": (2.5, 60, 0.5),
    "pause_long": (2.5, 60, 0.5),
    "resume_unreported": (3.0, 150, 3.5),
    "track_end": (8.0, 260, 0.5),
    # Before: 18.2 s wrong, p95 1155 ms (a join on a fresh report stayed ~1 s early).
    "join_after_event": (8.0, 200, 30.0),
    "double_skip": (0.6, 20, 0.5),
    "no_timeline_short": (0.1, 20, 0.5),
    # The engine shows "nothing playing" after 2 s with no timeline (the 1 s of
    # wrong song); the same song back keeps the clock. Before: 6.4 s wrong, p95
    # 294 ms, settle 7.9 s (placed again from scratch).
    "no_timeline_long": (1.2, 20, 3.5),
    # ...but another song is a new start, not a continuation. Its start report
    # is missed; before: taken from the next "0 s" (a timer report), 1.2 s
    # late, 22.9 s wrong, p95 1062 ms, settle 29 s. Left: 2 s of "nothing playing".
    "no_timeline_new_song": (2.7, 20, 3.0),
    "stale_position": (0.1, 20, 0.5),
    # Before: 23.1 s wrong, p95 ~1500 ms, settle 29.9 s (5 s ahead, then
    # slewing); 0.16 s once the backend re-anchored views, 0 since client.js
    # interpolates with performance.now().
    "clock_forward": (0.05, 20, 0.1),
    "clock_back": (0.05, 20, 0.1),
    # Before the engine's own timers were moved too: the song was dropped at once.
    "clock_jump_no_timeline": (0.05, 20, 0.1),
    "busy": (0.1, 20, 0.5),
    # Before: 23.5 s wrong, p95 1479 ms, settle 29.9 s (showed the song's end on waking).
    "sleep": (2.5, 150, 1.0),
    "sleep_clock_stops": (2.5, 150, 1.0),
}


@pytest.fixture(scope="module")
def scores():
    return {sc.name: score(run_scenario(sc)) for sc in CASES}


def test_every_case_has_a_bar():
    assert sorted(BARS) == sorted(sc.name for sc in CASES)


@pytest.mark.parametrize("name", sorted(BARS))
def test_drift_case_within_its_bar(scores, name):
    wrong, p95, settle = BARS[name]
    s = scores[name]
    assert s.wrong_word_s <= wrong, f"{name}: {s.wrong_word_s:.2f} s of wrong words"
    assert s.p95_ms <= p95, f"{name}: p95 {s.p95_ms:.0f} ms"
    assert s.settle_s <= settle, f"{name}: settles in {s.settle_s:.2f} s"


def test_the_suite_is_repeatable():
    sc = next(c for c in CASES if c.name == "seek_single")
    a, b = score(run_scenario(sc)), score(run_scenario(sc))
    assert a.samples == b.samples


# -- the pieces behind the fixes ---------------------------------------------------
APP = "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"
W0 = 1_800_000_000_000


class Clocks:
    """A wall clock that can jump and a monotonic clock that can't."""

    def __init__(self) -> None:
        self.mono = 0.0
        self.offset = float(W0)

    def wall(self) -> float:
        return self.mono + self.offset

    def watch(self) -> WallClockWatch:
        return WallClockWatch(wall=self.wall, mono=lambda: self.mono)


def test_wall_clock_watch_ignores_drift_and_reports_jumps():
    c = Clocks()
    w = c.watch()
    assert w.check() == 0
    for _ in range(20):  # time sync slewing a little: not a jump
        c.mono += 250
        c.offset += 3
        assert w.check() == 0
    c.mono += 250
    c.offset += 5000
    assert w.check() == 5000
    c.mono += 250
    assert w.check() == 0
    c.offset -= 2000
    assert w.check() == -2000


@pytest.mark.parametrize("jump", [5000, -5000])
def test_wall_clock_watch_puts_old_reports_on_the_new_clock(jump):
    c = Clocks()
    w = c.watch()
    w.check()
    seen = int(c.wall()) - 100
    assert w.stamp(30_000, seen) == seen  # a report seen before the jump
    c.mono += 250
    made_before = int(c.wall()) + 100  # made 100 ms after that check, before the jump
    c.mono += 150
    c.offset += jump
    assert w.check() == jump
    # The report seen before stays the same sample, moved onto the new clock.
    assert w.stamp(30_000, seen) == seen + jump
    assert w.stamp(30_000, seen) == seen + jump
    # One made just before the jump, first seen now: moved too.
    assert w.stamp(31_000, made_before) == made_before + jump
    # One made after the jump is already on the new clock.
    c.mono += 1025
    w.check()
    fresh = int(c.wall()) - 10
    assert w.stamp(32_000, fresh) == fresh


def test_wall_clock_watch_new_report_right_after_a_jump_is_not_moved():
    c = Clocks()
    w = c.watch()
    w.check()
    w.stamp(30_000, int(c.wall()) - 300)
    for jump in (5000, -5000):
        c.mono += 250
        c.offset += jump
        assert w.check() == jump
        made_after = int(c.wall()) - 20
        assert w.stamp(31_000 + jump, made_after) == made_after


def _playing_clock(now: int = W0) -> PositionClock:
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.duration_ms = 300_000
    c.reset(0, now, True, now)  # a track start
    t = now
    for k in range(1, 30):  # stale timer reports
        t = now + 40 + k * 1025
        c.update((k - 1) * 1025 // 1000 * 1000 if k > 1 else 0, t, True, t + 15)
    return c


def test_shift_time_keeps_the_shown_position():
    c = _playing_clock()
    now = W0 + 31_000
    before = c.position(now)
    c.shift_time(5000)
    assert abs(c.position(now + 5000) - before) <= 1
    # The next report, stamped on the new clock, agrees: no seek, no step.
    t = W0 + 40 + 30 * 1025 + 5000
    u = c.update(29 * 1025 // 1000 * 1000, t, True, t + 15)
    assert u.reason != "seek"
    real = t + 15 - 5000 - W0  # real time since the track started
    assert abs(c.position(t + 15) - real) < 120


def test_a_long_gap_holds_the_line_where_it_was():
    """30 s or more without an update while playing: the machine slept. The
    line restarts from where it was, not 30+ s further on."""
    c = _playing_clock()
    last_t = W0 + 40 + 29 * 1025 + 15
    was = c.position(last_t)
    wake = last_t + 600_000
    c.update(28_000, W0 + 40 + 29 * 1025, True, wake)  # nothing new yet
    assert abs(c.position(wake) - was) <= 1
    assert c.position(wake + 500) - c.position(wake) == 500  # and runs on from there


def test_a_join_on_a_fresh_report_is_corrected_at_the_next_timer_report():
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.duration_ms = 300_000
    t0 = W0
    c.reset(150_000, t0, True, t0 + 250)  # read as one report stale: ~1.5 s ahead
    assert c.position(t0 + 250) > 151_500
    u = c.update(150_000, t0 + 1025, True, t0 + 1040)  # same second a period later
    assert u.reason == "seek"  # views follow at once
    assert 150_000 + 1040 <= c.position(t0 + 1040) <= 151_000 + 1040


def test_wall_clock_watch_old_report_first_seen_a_poll_after_the_jump():
    """The session gave nothing on the poll that saw the jump: a report made
    just before it, read on the next poll, is still put on the new clock."""
    c = Clocks()
    w = c.watch()
    w.check()
    w.stamp(30_000, int(c.wall()) - 300)
    c.mono += 100
    made_before = int(c.wall())
    c.mono += 150
    c.offset += 5000
    assert w.check() == 5000  # no snapshot this poll: stamp() not called
    c.mono += 250
    assert w.check() == 0
    assert w.stamp(31_000, made_before) == made_before + 5000


def test_wall_clock_watch_never_shifts_a_new_report_twice():
    """A jump smaller than the time since the last check (a busy machine):
    a report made after the jump must not be moved (that would be a false
    seek); found by review."""
    for jump in (-5000, 3000):
        c = Clocks()
        w = c.watch()
        w.check()
        w.stamp(30_000, int(c.wall()) - 300)
        c.mono += 1000
        c.offset += jump
        c.mono += 7000  # 8 s between the two checks
        assert w.check() == jump
        made_after = int(c.wall()) - 50
        assert w.stamp(38_000, made_after) == made_after


def test_a_report_made_before_a_long_gap_does_not_place_the_line():
    """Waking from sleep, the first changed report may still be one made just
    before the sleep: it must not move the held line (found by review)."""
    c = _playing_clock()
    last_t = W0 + 40 + 29 * 1025 + 15
    was = c.position(last_t)
    wake = last_t + 60_000
    u = c.update(29_000, last_t + 200, True, wake)  # stamped 0.2 s after the last poll
    assert u.reason == "seek"  # views extrapolated through the gap: follow at once
    assert abs(c.position(wake) - was) <= 1


def test_a_correction_after_a_jump_ahead_still_goes_out_as_a_seek(tmp_path):
    """A jump ahead moves views' Date.now() on: the next message moves them
    back, so it must be a "seek" even when the clock calls its own update an
    "adjust" (a slew in progress); found by review."""
    import asyncio

    from afterglow.config import Config
    from afterglow.engine import Engine

    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    eng = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache")
    eng._jump_reason = "seek"
    asyncio.run(eng._send_playback(W0, "adjust"))
    asyncio.run(eng._send_playback(W0 + 250, "adjust"))
    assert [m["reason"] for m in sent] == ["seek", "adjust"]


def test_a_first_seen_zero_that_was_the_first_timer_report_is_corrected():
    """The start report was missed: the first "0 s" seen is the first timer
    report (~1.2 s after the start). The next report on the timer's cadence
    says "1 s", which a start report's next report never does."""
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.duration_ms = 300_000
    start = W0  # the song really started here (report not seen)
    first_timer = start + 1240
    c.reset(0, first_timer, True, first_timer + 100, first_seen=True)  # read as the start: 1.2 s late
    nxt = first_timer + 1025
    u = c.update(1000, nxt, True, nxt + 20)
    assert u.reason == "seek"
    assert abs(c.position(nxt + 20) - (nxt + 20 - start + 40)) <= 100


def test_a_one_second_report_after_a_followed_track_change_is_not_a_missed_start():
    """While a track was being followed, a "0 s" then "1 s" on the cadence
    (a gapless start's burst, a seek to 1 s) is not a missed start report:
    the rule is only for tracks first seen (found by review)."""
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.duration_ms = 300_000
    t = W0
    c.reset(0, t, True, t + 20)  # first_seen=False: the start report itself
    u = c.update(1000, t + 1000, True, t + 1020)
    assert u.reason != "seek"
    assert c.position(t + 1020) < 1500


def test_same_song_back_paused_starts_over(tmp_path, monkeypatch):
    """The same song back after "nothing playing" but paused: it stopped
    somewhere in the gap, so its position comes from the report, not from the
    running estimate (found by review)."""
    import asyncio

    import afterglow.engine as engine_mod
    from afterglow.config import Config
    from afterglow.engine import Engine
    from afterglow.platform.base import MediaSnapshot

    t = [W0]
    monkeypatch.setattr(engine_mod, "now_ms", lambda: t[0])
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    class Reader:
        snap = None
        apple_music_open = True

        async def read(self):
            return self.snap

        async def read_thumbnail(self, _):
            return None

    async def go():
        eng = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache")
        eng.reader = Reader()
        eng.reader.snap = MediaSnapshot(APP, "Made Up", "Band", "Album", 200_000, 30_000, W0, True, None)
        await eng.poll_media()
        eng.reader.snap = None
        for _ in range(10):  # 2.5 s of no timeline: "nothing playing"
            t[0] += 250
            await eng.poll_media()
        assert eng.track is None
        t[0] += 5000
        eng.reader.snap = MediaSnapshot(APP, "Made Up", "Band", "Album", 200_000, 30_000, W0, False, None)
        await eng.poll_media()
        pb = [m for m in sent if m["type"] == "playback"][-1]
        assert pb["playing"] is False and abs(pb["position_ms"] - 30_500) <= 500
        for task in list(eng._bg_tasks):
            task.cancel()

    asyncio.run(go())
