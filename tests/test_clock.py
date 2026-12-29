"""Playback clock (afterglow/clock.py) against synthetic report streams.

The streams copy what Apple Music for Windows was measured doing (README
"Timing"): whole seconds rounded down, a timer report every ~1025 ms that
carries the position at the PREVIOUS report's time, event reports (track
start, resume, seek) that carry the position at their own time.

`Sim` drives the clock like the engine does (a poll every 250 ms, a pushed
playback message on every change plus a 2 s heartbeat) and keeps what a view
would show, both for views that use the message's `rate` and for views that
extrapolate at 1x.
"""

from __future__ import annotations

import random

import pytest

import afterglow.clock as clock_mod
from afterglow.clock import PositionClock

APP = "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"
T0 = 1_000_000_000  # wall clock at the start of each scenario


class Player:
    """A fake Apple Music: true position over wall time, and its reports."""

    def __init__(self, start_pos: float = 0.0, start_at: int = T0, period: int = 1025,
                 jitter: int = 3, seed: int = 1) -> None:
        self.rng = random.Random(seed)
        self.period = period
        self.jitter = jitter
        self.segments = [(start_at, start_pos, True)]  # (from wall, position then, playing)
        self.reports: list[tuple[int, int, bool]] = []  # (at, pos, playing), in time order
        self.anchor: int | None = None  # the time the next timer report describes
        self.next_tick = start_at + period
        if start_pos < 1000:
            self.report(start_at, fresh=True)  # a track start
        else:  # joined mid-track: the first report seen is a timer report
            self.reports.append((start_at, int(self.true_pos(start_at - period) // 1000 * 1000), True))
            self.anchor = start_at

    def true_pos(self, t: float) -> float:
        frm, pos, playing = ([s for s in self.segments if s[0] <= t] or self.segments[:1])[-1]
        return pos + (t - frm if playing else 0)

    @property
    def playing(self) -> bool:
        return self.segments[-1][2]

    def report(self, at: int, fresh: bool) -> None:
        anchor = at if fresh or self.anchor is None else self.anchor
        pos = int(self.true_pos(anchor) // 1000 * 1000)
        self.reports.append((at, max(0, pos), self.playing))
        self.anchor = at

    def advance(self, until: int) -> None:
        """Timer reports up to `until` (only while playing)."""
        while self.playing and self.next_tick <= until:
            self.report(self.next_tick, fresh=False)
            self.next_tick += self.period + self.rng.randint(-self.jitter, self.jitter)

    def seek(self, t: int, to: float, immediate: bool = True) -> None:
        self.advance(t)
        self.segments.append((t, to, self.playing))
        if immediate:
            self.report(t + 20, fresh=True)

    def pause(self, t: int) -> None:
        self.advance(t)
        self.segments.append((t, self.true_pos(t), False))
        self.report(t, fresh=True)

    def resume(self, t: int, report: bool = True) -> None:
        """With report=False the session only flips its status to playing
        (seen once after a scrub while paused); the first report is then the
        timer's, a period later, carrying the position at the resume."""
        self.segments.append((t, self.true_pos(t), True))
        if report:
            self.report(t, fresh=True)
        else:
            at, pos, _ = self.reports[-1]
            self.reports.append((at, pos, True))  # same sample, status flipped
            self.anchor = t  # the next timer report carries the position at t
        self.next_tick = t + self.period

    def latest(self, t: int) -> tuple[int, int, bool] | None:
        seen = [r for r in self.reports if r[0] + 15 <= t]  # seen ~15 ms after its timestamp
        return seen[-1] if seen else None


class Sim:
    """The engine's poll loop and a view, around one clock."""

    def __init__(self, player: Player, named: bool = True, duration: int | None = 300_000,
                 start: int = T0, first: tuple[int, int, bool] | None = None) -> None:
        self.p = player
        self.c = PositionClock(25, 400)
        self.c.forget_player(APP if named else None)
        self.c.duration_ms = duration
        self.t = start + 20
        r = first or player.latest(self.t)
        self.c.reset(r[1], r[0], r[2], self.t)
        self.msgs = [(self.t, self.c.position(self.t), self.c.rate(self.t), self.c.playing, "track")]
        self.updates = []
        self.last_sent = self.t

    def run(self, until: int) -> None:
        while self.t + 250 <= until:
            self.t += 250
            self.p.advance(self.t)
            r = self.p.latest(self.t)
            u = self.c.update(r[1], r[0], r[2], self.t)
            self.updates.append((self.t, u))
            if u.changed or self.t - self.last_sent >= 2000:
                self.msgs.append((self.t, self.c.position(self.t), self.c.rate(self.t), self.c.playing, u.reason))
                self.last_sent = self.t

    def view(self, t: float, use_rate: bool = True) -> float:
        m = [m for m in self.msgs if m[0] <= t][-1]
        if not m[3]:
            return m[1]
        return m[1] + (t - m[0]) * (m[2] if use_rate else 1.0)

    def steps(self, use_rate: bool = True, since: int = 0, until: int = 10**18) -> list[float]:
        """Discontinuities a view shows at each message while playing."""
        out = []
        for a, b in zip(self.msgs, self.msgs[1:]):
            if since <= b[0] <= until and a[3] and b[3]:
                prev = a[1] + (b[0] - a[0]) * (a[2] if use_rate else 1.0)
                out.append(b[1] - prev)
        return out

    def error(self, t: float) -> float:
        return self.view(t) - self.p.true_pos(t)

    def reasons(self) -> list[str]:
        return [u.reason for _, u in self.updates if u.changed]


def errors(sim: Sim, frm: int, to: int, step: int = 50) -> list[float]:
    return [sim.error(t) for t in range(frm, to, step)]


# -- what the data showed --------------------------------------------------------
def test_stale_reading_lines_up_a_track_start():
    """Track start: audio at the first "0 s" report; the timer reports stay at
    0 for ~1.2 s more (they are one report stale). The clock runs from the
    first report and never steps or slews backward."""
    p = Player(start_pos=40)  # the track's audio began 40 ms before its first report was seen
    sim = Sim(p)
    sim.run(T0 + 30_000)
    assert [r[1] for r in p.reports[:3]] == [0, 0, 1000]  # the measured pattern
    assert max(abs(e) for e in errors(sim, T0 + 300, T0 + 30_000)) < 60
    assert min(sim.steps(), default=0) > -2  # no backward step at all
    assert all(u.rate >= 1.0 for t, u in sim.updates if t < T0 + 5000)  # no slowing in the first 5 s
    assert "seek" not in sim.reasons()


def test_unnamed_player_learns_staleness_at_the_first_track_start():
    p = Player(start_pos=40)
    sim = Sim(p, named=False)
    sim.run(T0 + 20_000)
    assert sim.c.stale_reports
    assert max(abs(e) for e in errors(sim, T0 + 300, T0 + 20_000)) < 60
    assert min(sim.steps(), default=0) > -2


def test_face_value_reading_would_be_a_second_late():
    """The old reading (each report at its own timestamp) on the same stream."""
    p = Player(start_pos=40)
    sim = Sim(p, named=False)
    sim.c._stale_known = True  # forbid learning: stay on the face-value reading
    sim.run(T0 + 60_000)
    late = errors(sim, T0 + 40_000, T0 + 60_000)
    assert -1100 < sum(late) / len(late) < -500


# -- steady playback ---------------------------------------------------------------
@pytest.mark.parametrize("phase", range(0, 1000, 125))
def test_joining_mid_track_converges_without_backward_steps(phase):
    p = Player(start_pos=63_000 + phase, period=1025)
    sim = Sim(p)
    sim.run(T0 + 90_000)
    steps = sim.steps()
    assert min(steps, default=0) > -2, steps  # rate views: never backward
    assert max(steps, default=0) < 2  # nor forward: corrections are slewed
    assert max(abs(e) for e in errors(sim, T0 + 60_000, T0 + 90_000)) < 40
    assert "seek" not in sim.reasons()
    # Views that ignore `rate` see only small steps while a slew runs.
    assert max(abs(s) for s in sim.steps(use_rate=False)) <= 30


def test_slew_rate_is_limited():
    p = Player(start_pos=63_500)
    sim = Sim(p)
    sim.run(T0 + 60_000)
    rates = [u.rate for _, u in sim.updates]
    assert all(0.9 - 1e-9 <= r <= 1.1 + 1e-9 for r in rates)


def test_irregular_timer_reports_cause_nothing():
    """Measured: a timer report sometimes comes ~250-450 ms late or early."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 14_000)
    p.next_tick += 277  # a late tick (seen at 15 s into most tracks)
    sim.run(T0 + 40_000)
    p.next_tick -= 400  # an early one
    sim.run(T0 + 70_000)
    assert min(sim.steps(), default=0) > -2
    assert max(sim.steps(), default=0) < 2
    assert max(abs(e) for e in errors(sim, T0 + 1000, T0 + 70_000)) < 60


def test_lone_stray_report_is_ignored():
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 30_000)
    at, pos, _ = p.reports[-1]
    p.reports[-1] = (at, pos + 1000, True)  # one report a second ahead
    sim.run(T0 + 31_000)
    p.reports[-1] = (p.reports[-1][0], p.reports[-1][1], True)
    sim.run(T0 + 50_000)
    assert max(abs(s) for s in sim.steps()) < 2


def test_two_reports_agreeing_on_a_small_shift_are_slewed_not_stepped():
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 40_000)
    p.seek(T0 + 40_100, p.true_pos(T0 + 40_100) + 180, immediate=False)  # a 180 ms jump
    # Whole-second reports only reveal a sub-second jump once the timer has
    # slid across a second boundary (up to ~40 reports), as for any clock.
    sim.run(T0 + 140_000)
    assert max(abs(s) for s in sim.steps()) < 2  # never stepped
    assert any(u.rate != 1.0 for t, u in sim.updates if t > T0 + 40_100)  # slewed
    assert abs(sim.error(T0 + 140_000)) < 60


# -- real seeks, pause, resume -----------------------------------------------------
@pytest.mark.parametrize("jump", [-30_000, -10_000, -3000, 3000, 10_000, 30_000])
@pytest.mark.parametrize("immediate", [True, False])
def test_real_seek_is_followed_within_about_a_report(jump, immediate):
    p = Player(start_pos=60_000)
    sim = Sim(p)
    sim.run(T0 + 40_000)
    t = T0 + 40_333
    p.seek(t, p.true_pos(t) + jump, immediate)
    sim.run(T0 + 130_000)
    # The player only shows it at once (immediate) or at its second timer
    # report after the seek (the first still carries the old position).
    shown = next(tt for tt, u in sim.updates if tt > t and u.reason == "seek")
    assert shown - t <= (500 if immediate else 2300)
    # A lone report is read as the seek's own (fresh) report. When it was a
    # timer report the truth is a report later, and the next report moves
    # the clock forward: never back, so no words replay.
    assert max(abs(e) for e in errors(sim, shown + 10, shown + 20_000)) <= 1600
    assert min(sim.steps(since=shown + 10), default=0) > -2
    # Whole-second reports place a new position only to within half a second
    # until the timer slides across a second boundary; then it is exact.
    assert max(abs(e) for e in errors(sim, shown + 1300, shown + 20_000)) <= 520
    assert abs(sim.error(T0 + 130_000)) < 60


def test_pause_and_resume_are_immediate_and_precise():
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 20_000)
    tp = T0 + 20_400
    p.pause(tp)
    sim.run(T0 + 21_000)
    pause_upd = [(tt, u) for tt, u in sim.updates if u.reason == "pause"]
    assert pause_upd and pause_upd[0][0] - tp <= 300
    assert not sim.c.playing
    assert abs(sim.c.position(T0 + 30_000) - p.true_pos(tp)) < 60
    tr = T0 + 40_000
    sim.run(tr)
    p.resume(tr)
    sim.run(T0 + 41_000)
    play_upd = [(tt, u) for tt, u in sim.updates if u.reason == "play"]
    assert play_upd and play_upd[0][0] - tr <= 300
    sim.run(T0 + 70_000)
    assert max(abs(e) for e in errors(sim, tr + 500, T0 + 70_000)) < 130
    assert min(sim.steps(since=tr + 300), default=0) > -2  # no backward step after the resume


def test_resume_without_its_own_report():
    """Measured (after a scrub while paused): the status flips to playing on
    the paused report, and the first new report is the timer's, a period
    later, still showing the resume position. Not a second back-step."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 20_000)
    p.pause(T0 + 20_400)
    sim.run(T0 + 30_000)
    tr = T0 + 30_100
    p.resume(tr, report=False)
    sim.run(T0 + 60_000)
    assert min(sim.steps(since=tr + 300), default=0) > -2
    assert max(sim.steps(since=tr + 300), default=0) < 2
    assert max(abs(e) for e in errors(sim, tr + 400, T0 + 60_000)) < 300
    assert abs(sim.error(T0 + 60_000)) < 60


def test_pause_noticed_before_its_report():
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 20_000)
    tp = T0 + 20_400
    p.advance(tp)
    # The session flips to paused with the old report first, then reports.
    last = p.reports[-1]
    u = sim.c.update(last[1], last[0], False, tp + 100)
    assert u.reason == "pause"
    p.pause(tp)
    sim.c.update(p.reports[-1][1], p.reports[-1][0], False, tp + 300)
    assert abs(sim.c.position(tp + 5000) - p.true_pos(tp)) < 60


def test_seek_while_paused():
    p = Player(start_pos=30_000)
    sim = Sim(p)
    sim.run(T0 + 10_000)
    p.pause(T0 + 10_100)
    sim.run(T0 + 12_000)
    p.reports.append((T0 + 12_100, 90_000, False))
    sim.run(T0 + 12_500)
    assert "seek" in sim.reasons()
    assert abs(sim.c.position(T0 + 13_000) - 90_500) <= 500


# -- track changes -------------------------------------------------------------------
@pytest.mark.parametrize("seen_after", [0, 250])
def test_title_switching_before_the_position_starts_from_zero(seen_after):
    """Measured: the new title can arrive with the old track's last report,
    a moment (~30 ms) before the new track's own "0 s" report, which the
    engine may only see a poll later."""
    start_delay = 30
    old = Player(start_pos=200_000)
    sim = Sim(old)
    sim.run(T0 + 10_000)
    stale = old.latest(T0 + 10_000)
    sim.c.update(stale[1], stale[0], True, T0 + 10_000)  # make it the last sample seen
    # Engine sees a new title: reset with the old report. Not 200 s: from 0.
    t = T0 + 10_250
    sim.c.reset(stale[1], stale[0], True, t)
    assert sim.c.position(t) == 0 and sim.c.position(t + 100) == 100
    new = Player(start_pos=0, start_at=t + start_delay)
    seen = t + start_delay + seen_after
    before = sim.c.position(seen)
    u = sim.c.update(0, t + start_delay, True, seen)
    assert u.reason != "seek"
    assert sim.c.position(seen) >= before  # never back at a start
    assert abs(sim.c.position(seen) - new.true_pos(seen)) < 60


def test_duration_correction_only_clamps():
    p = Player(start_pos=0)
    sim = Sim(p, duration=None)
    sim.run(T0 + 5000)
    before = sim.c.position(T0 + 5000)
    sim.c.duration_ms = 253_000  # Apple Music corrects a placeholder duration
    assert sim.c.position(T0 + 5000) == before
    sim.c.duration_ms = 3000
    assert sim.c.position(T0 + 5000) == 3000


# -- outward behaviour kept from the old clock -------------------------------------
def test_exact_reporter_taken_at_face_value():
    c = PositionClock(tolerance_ms=25)
    c.duration_ms = 200_000
    c.reset(10_001, 1_000_000, True, 1_000_000)
    assert c.position(1_002_500) == 12_501
    u = c.update(42_001, 1_003_000, True, 1_003_000)
    assert u.changed and u.reason == "seek" and c.position(1_003_000) == 42_001


def test_reasons_and_rate_are_exposed():
    p = Player(start_pos=63_400)
    sim = Sim(p)
    sim.run(T0 + 30_000)
    for _, u in sim.updates:
        assert u.reason in ("", "play", "pause", "seek", "adjust")
        assert (u.reason != "") == u.changed
    changed = [u for _, u in sim.updates if u.changed]
    assert changed and sim.c.last_reason == changed[-1].reason
    assert sim.c.rate(T0 + 30_000) == pytest.approx(sim.updates[-1][1].rate)


def test_forget_player_names_apple_music():
    c = PositionClock(25)
    c.forget_player(APP)
    assert c.stale_reports
    c.forget_player("Chrome")
    assert not c.stale_reports
    c.forget_player()
    assert not c.stale_reports


def test_old_call_shapes_still_work():
    c = PositionClock(25, 400)  # engine.py today
    c.forget_player()  # no app
    c.reset(0, T0, True, T0)
    u = c.update(0, T0, True, T0 + 250)
    assert not u.new_sample
    assert clock_mod.POST_RESUME_MS > 0  # constants other code refers to


def test_seeking_back_to_the_start_does_not_leave_the_clock_without_windows():
    """A seek back to "0 s" looked like a late track start: the clock switched
    readings with nothing to rebuild the estimate from, and then threw
    ValueError on every report until playback changed (AG01)."""
    c = PositionClock(25, 400)
    c.forget_player()  # an unnamed player: which reading it gives is still being learned
    c.reset(0, T0, True, T0)  # a track start at "0 s"
    c.update(60_000, T0 + 2000, True, T0 + 2000)  # a seek far ahead
    assert c.update(0, T0 + 3000, True, T0 + 3000).new_sample  # and back to the start
    assert c.position(T0 + 3000) == 500  # the middle of the "0 s" report's window
    c.update(1_000, T0 + 4025, True, T0 + 4025)  # every later report used to throw
    assert 1_000 <= c.position(T0 + 4025) <= 2_000
    assert not c.stale_reports  # no reading was adopted on no evidence
    c.update(2_000, T0 + 5050, True, T0 + 5050)
    assert 2_000 <= c.position(T0 + 5050) <= 3_000


# -- review findings and live-session symptoms --------------------------------------
def test_same_track_seen_again_while_paused_keeps_its_position():
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.reset(63_000, T0, True, T0)
    c.update(64_000, T0 + 1025, True, T0 + 1100)
    c.update(64_000, T0 + 1300, False, T0 + 1350)  # paused
    # The session vanished for a while; the engine sees the same track again.
    c.reset(64_000, T0 + 1300, False, T0 + 6000)
    assert c.position(T0 + 6000) >= 64_000
    assert not c.playing


@pytest.mark.parametrize("after_tick", [920, 950, 980, 1100])
def test_seek_report_on_the_timer_cadence_never_replays(after_tick):
    """A seek's own report that happens to land a timer period after the
    last timer report looks like a timer report."""
    p = Player(start_pos=60_000)
    sim = Sim(p)
    sim.run(T0 + 40_000)
    last_tick = p.reports[-1][0]
    t = last_tick + after_tick - 20
    p.seek(t, p.true_pos(t) + 10_000, immediate=True)
    sim.run(T0 + 80_000)
    shown = next(tt for tt, u in sim.updates if tt > t and u.reason == "seek")
    assert shown - t <= 500
    assert min(sim.steps(since=shown + 10), default=0) > -2  # no replay after the seek
    assert abs(sim.error(T0 + 80_000)) < 520


def test_every_move_of_the_line_is_pushed():
    c = PositionClock(25, 400)
    c.reset(10_000, T0, True, T0)
    c.update(10_000, T0, False, T0 + 5000)  # pause noticed first
    c.update(15_000, T0 + 5000, False, T0 + 5100)  # its report
    u = c.update(15_000, T0 + 5000, True, T0 + 9000)  # resume noticed first
    assert u.changed and u.reason == "play"
    before = c.position(T0 + 9300)
    u = c.update(15_000, T0 + 9040, True, T0 + 9300)  # the resume report, 40 ms later
    assert c.position(T0 + 9300) != before
    assert u.changed


def test_exact_player_with_jitter_does_not_churn():
    rng = random.Random(3)
    c = PositionClock(25, 400)
    c.reset(10_001, T0, True, T0)
    changed = 0
    worst = 0
    for i in range(1, 240):
        t = T0 + i * 1000
        at = t + rng.randint(-40, 40)  # stamped with jitter
        u = c.update(10_001 + (t - T0) + rng.randint(-1, 1), at, True, t + 30)
        changed += u.changed
        worst = max(worst, abs(c.position(t + 30) - (10_001 + t + 30 - T0)))
    assert worst <= 60
    assert changed <= 20


def test_old_tracks_position_under_the_new_title_is_ignored():
    """Live: right after a skip Apple Music briefly reports the previous
    track's position (and duration) under the new title."""
    old = Player(start_pos=200_000)
    sim = Sim(old)
    sim.run(T0 + 10_000)
    t = T0 + 10_100
    sim.c.reset(0, t, True, t + 20)  # the new track's start report
    old_now = lambda tt: int(old.true_pos(tt) // 1000 * 1000)
    reasons = []
    for k, tt in enumerate(range(t + 270, t + 2500, 250)):
        if k < 6:  # the old timeline, twice
            u = sim.c.update(old_now(tt - 1025), tt - 30 * (k // 3), True, tt)
        else:
            u = sim.c.update(1000 if tt - t > 1300 else 0, t + 1260 if tt - t > 1300 else t, True, tt)
        reasons.append(u.reason)
        assert sim.c.position(tt) < 3000, (k, sim.c.position(tt))
    assert "seek" not in reasons


# -- track starts ------------------------------------------------------------------
def test_gapless_transition_burst_of_zero_reports():
    """Measured (gapless album transition): after the "0 s" start report
    the session sends a burst of further "0 s" reports 20-300 ms apart, then
    1 s at +1.44 s, 1 s again at +2.28 s, then the usual timer."""
    t = T0
    burst = [0, 22, 47, 181, 289, 336, 398, 445, 507, 553, 580, 757, 818, 1114]
    reports = [(t + d, 0) for d in burst] + [(t + 1441, 1000), (t + 2281, 1000)]
    reports += [(t + 2281 + 1027 * k, 1000 + 1000 * k) for k in range(1, 12)]
    c = PositionClock(25, 400)
    c.forget_player(APP)
    c.reset(0, t, True, t + 20)
    last = None
    shown = []
    for now in range(t + 50, t + 14_000, 50):
        r = [x for x in reports if x[0] + 15 <= now][-1]
        u = c.update(r[1], r[0], True, now)
        assert u.reason != "seek"
        shown.append(c.position(now))
        last = u
    assert all(b >= a for a, b in zip(shown, shown[1:]))  # never backward
    assert abs(c.position(t + 13_950) - (13_950 + 8)) < 60  # truth: song time 0 at t - 8 ms


@pytest.mark.parametrize("off", [850, -600, 1500])
def test_no_seek_and_no_step_back_in_a_tracks_first_seconds(off):
    """Live run: two "seek"s 2 s and 4 s into a track (+852 ms, then -587 ms),
    seen by views as a 1 s jump back. Two reports agreeing on a position up to
    ~2 s off, in the first 5 s, are slewed (forward) or wait; never a step."""
    p = Player(start_pos=0)
    sim = Sim(p)
    # From the third report on: "0 s" still reported ~2 s in is the measured
    # sign of a late start (test_late_track_start_*), not an odd report.
    sim.run(T0 + 2300)
    # Two odd timer reports in a row, `off` ms away from the truth.
    for k in range(2):
        p.advance(p.next_tick)
        at, pos, pl = p.reports[-1]
        p.reports[-1] = (at, pos + off // 1000 * 1000 + (1000 if off % 1000 else 0) * (off > 0), pl)
        sim.run(at + 300)
    sim.run(T0 + 20_000)
    early = [(t, u) for t, u in sim.updates if t < T0 + 5000]
    assert all(u.reason != "seek" for _, u in early)
    assert all(u.rate >= 1.0 for _, u in early)
    assert min(sim.steps(until=T0 + 5000), default=0) > -2
    assert max(sim.steps(until=T0 + 5000), default=0) < 2
    assert abs(sim.error(T0 + 20_000)) < 200


def test_unmistakable_seek_in_the_first_seconds_still_follows():
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 2000)
    t = T0 + 2300
    p.seek(t, 60_000, immediate=True)
    sim.run(T0 + 8000)
    seeks = [tt for tt, u in sim.updates if u.reason == "seek"]
    assert seeks and seeks[0] - t <= 1300  # confirmed by the next report
    assert abs(sim.error(T0 + 8000)) <= 1100


def test_old_tracks_last_report_never_seen_under_the_old_title():
    """Measured (gapless transition, seen with fast polling): the old track's
    last report (205 s) and the new title change together, so the clock never
    saw that report under the old title. Still not a start at 205 s, and no
    205 s jump back a moment later."""
    old = Player(start_pos=200_000)
    sim = Sim(old)
    sim.run(T0 + 4_000)
    t = old.next_tick  # the old track's next report, carrying 204 s
    old.advance(t)
    at, pos, _ = old.reports[-1]
    sim.c.reset(pos, at, True, at + 28)  # new title, old report: first seen now
    assert sim.c.position(at + 28) < 500
    u = sim.c.update(0, at + 37, True, at + 59)  # the new track's "0 s"
    assert u.reason != "seek"
    assert sim.c.position(at + 59) < 500


# Measured gapless start (relative ms, position): a burst of fresh reports,
# then the timer (stale) from +3288 ms. Song time 0 was at -78 ms.
FREEEE_START = [(0, 0), (38, 0), (209, 0), (586, 0), (629, 0), (689, 0), (814, 0), (862, 0), (891, 0),
                (1122, 0), (1372, 1000), (1530, 1000), (1670, 1000), (1952, 1000), (2031, 2000),
                (2201, 2000), (2264, 2000), (3288, 2000)] + [(3288 + 1027 * k, 2000 + 1000 * k) for k in range(1, 15)]


@pytest.mark.parametrize("guard", [True, False])
@pytest.mark.parametrize("poll", [50, 250])
def test_gapless_start_burst_at_any_poll_phase(monkeypatch, guard, poll):
    """Whatever subset of the burst the engine's polls happen to see, the
    clock never seeks or steps back in the first seconds (with the start guard,
    and also without it: the burst-aware reading alone must hold)."""
    if not guard:
        monkeypatch.setattr(clock_mod, "START_GUARD_MS", 0)
    for phase in range(0, poll, 10):
        c = PositionClock(25, 400)
        c.forget_player(APP)
        c.reset(0, T0, True, T0 + 20 + phase)
        line = (T0 + 20 + phase, c.position(T0 + 20 + phase), c.rate())
        for now in range(T0 + 20 + phase + poll, T0 + 16_000, poll):
            at, pos = [(T0 + d, p) for d, p in FREEEE_START if T0 + d + 15 <= now][-1]
            u = c.update(pos, at, True, now)
            assert u.reason != "seek", (phase, now - T0)
            if u.changed:
                expected = line[1] + line[2] * (now - line[0])
                assert c.position(now) >= expected - 2, (phase, now - T0)  # never back
                line = (now, c.position(now), c.rate())
        assert abs(c.position(T0 + 15_990 - 15_990 % poll) - (15_990 - 15_990 % poll + 78)) < 150


# -- a seek's re-report (Apple Music on the Mac, streamed songs) -------------------
def _exact_seek_rereport(back: int, after: int, poll: int = 250):
    """An exact (ms) player like Music on the Mac: a seek to 60 s reported at
    once, then `after` ms later the position re-reported `back` ms earlier.
    Returns [(ms since the seek, reason, shown - true)] for every change."""
    c = PositionClock(25, 400)
    c.forget_player(None)
    c.duration_ms = 300_000
    c.reset(10_123, T0, True, T0)
    seek_t = T0 + 5000

    def truth(t: int) -> int:
        if t < seek_t:
            return 10_123 + (t - T0)
        if t < seek_t + after:
            return 60_000 + (t - seek_t)
        return 60_000 - back + (t - seek_t)

    out = []
    for now in range(T0 + poll, T0 + 9000, poll):
        u = c.update(truth(now - 8), now - 8, True, now)
        if u.changed:
            out.append((now - seek_t, u.reason, c.position(now) - truth(now)))
    return out


@pytest.mark.parametrize("back", [385, 630])
@pytest.mark.parametrize("after", [440, 700])
def test_small_step_back_right_after_a_seek_is_part_of_it(back, after):
    """Live on the Mac: Music re-reports a seek 0.38-0.63 s earlier about
    0.4-0.7 s later. The clock follows it (exact again) but says "adjust",
    so client.js holds the lyric position instead of jumping back."""
    out = _exact_seek_rereport(back, after)
    seeks = [t for t, r, _ in out if r == "seek"]
    assert len(seeks) == 1 and 0 < seeks[0] <= 250  # the seek itself, at once
    later = [(t, r, err) for t, r, err in out if t > seeks[0]]
    assert later and all(r == "adjust" for _, r, _ in later)
    assert abs(out[-1][2]) <= 2  # and the clock is exact again


def test_a_bigger_step_back_after_a_seek_is_still_a_seek():
    out = _exact_seek_rereport(back=2000, after=600)
    assert [r for _, r, _ in out].count("seek") == 2


def test_a_small_step_back_long_after_a_seek_is_still_followed_as_a_seek():
    """Outside the re-report window the usual rule applies (a step back of
    more than seek_report_ms is a seek)."""
    out = _exact_seek_rereport(back=630, after=2500)
    assert [r for _, r, _ in out].count("seek") == 2


# -- a late track start (Apple Music for Windows) ----------------------------------
def _start(late: int) -> Sim:
    """A track start whose audio begins `late` ms after its "0 s" report. As
    measured, the first timer report comes ~1.22 s after the start report."""
    p = Player(start_pos=-late)
    p.next_tick = T0 + 1220
    return Sim(p)


@pytest.mark.parametrize("late", [1032, 1245])  # measured: 188 ms before / 25 ms after the timer report
def test_late_track_start_is_caught_by_the_third_zero_report(late):
    """Measured: "0 s" reported for ~2.2 s instead of ~1.2 s means the audio
    started ~1 s late. Before the fix lyrics ran 1-1.3 s early for ~15 s."""
    sim = _start(late)
    sim.run(T0 + 20_000)
    errors = [sim.error(t) for t in range(T0 + 3000, T0 + 20_000, 100)]
    assert max(abs(e) for e in errors) < 150
    assert "seek" not in sim.reasons()  # nothing is sung yet: settling, not a seek


@pytest.mark.parametrize("late", [-9, 70])  # measured on-time starts
def test_on_time_track_start_is_not_taken_for_a_late_one(late):
    # (A start 0.3-0.8 s late, never seen, would also show the third "0 s"
    # and be anchored as ~1 s late: up to ~0.7 s late for a few seconds.)
    sim = _start(late)
    sim.run(T0 + 20_000)
    assert min(sim.steps(), default=0) > -2  # never stepped back
    assert abs(sim.error(T0 + 20_000)) < 150


# -- scrubbing Apple Music's progress bar (Windows) --------------------------------
def _scrub(p: Player, start: int, release: int, target: int, hidden_tick: bool = True) -> None:
    """What Apple Music for Windows was measured sending for a drag of its
    progress bar: reports every ~17 ms mixing the dragged position and the
    old one; the last carries the release position at its own time and the
    audio restarts from it 0.2 s later; one more report 0.5 s later; then
    (after a skipped tick) the usual stale timer reports every ~1012 ms."""
    p.advance(start)
    origin = p.true_pos(start)
    t, k = start, 0
    while t < release:
        if k % 2 == 0:  # the dragged position
            pos = origin + (target - origin) * (t - start) / (release - start)
        else:  # the old, still playing position
            pos = p.true_pos(t)
        p.reports.append((t, int(max(0, pos) // 1000 * 1000), True))
        t += 17 + k % 3
        k += 1
    p.reports.append((release, target, True))
    p.segments += [(release, target, False), (release + 200, target, True)]
    p.reports.append((release + 500, int(p.true_pos(release + 500) // 1000 * 1000), True))
    p.anchor = release + 1500 if hidden_tick else release + 500
    p.period = 1012
    p.next_tick = release + 2500


@pytest.mark.parametrize("target", [95_000, 12_000, 31_000])
@pytest.mark.parametrize("drag", [120, 1500])
@pytest.mark.parametrize("hidden_tick", [True, False])
def test_scrub_lands_on_the_release_and_stays(target, drag, hidden_tick):
    """Before the fix: +1.2-1.7 s for 3 s after letting go, then a step to
    0.5-1.35 s late that stayed 15 s or more, and ~4 seeks while dragging."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 30_000)
    release = T0 + 30_000 + drag
    _scrub(p, T0 + 30_000, release, target, hidden_tick)
    sim.run(release + 25_000)
    errors = [sim.error(t) for t in range(release + 1000, release + 25_000, 100)]
    assert max(abs(e) for e in errors) < 150
    assert sum(1 for s in sim.steps(since=T0 + 30_000) if abs(s) > 400) <= 2  # no flicker
    assert max((abs(s) for s in sim.steps(since=release + 1000)), default=0) < 2  # no second step


def test_a_single_seek_report_is_still_followed_at_once():
    """A lone report (e.g. a +-10 s key) is not a scrub: it steps at once."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 30_000)
    t = T0 + 30_100
    p.seek(t, 80_000, immediate=True)
    sim.run(T0 + 31_000)
    assert "seek" in sim.reasons() and sim.c._scrub is None


@pytest.mark.parametrize("before_tick", [40, 120, 250])
def test_a_seek_just_before_a_timer_report_is_not_a_scrub(before_tick):
    """The timer report right after a seek's own report is close to it in
    time but agrees with it: one step, no second step back."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 30_000)
    t = p.next_tick - before_tick - 20
    p.seek(t, 80_000, immediate=True)
    sim.run(t + 10_000)
    big = [s for s in sim.steps(since=t) if abs(s) > 400]
    assert len(big) == 1 and big[0] > 0
    assert min(sim.steps(since=t), default=0) > -2


@pytest.mark.parametrize("target", [12_000, 95_000])
def test_a_scrub_soon_after_a_resume_is_still_a_seek(target):
    """client.js holds its position on a backward move that isn't a "seek",
    so the end of a scrub must be labelled "seek" even while settling."""
    p = Player(start_pos=0)
    sim = Sim(p)
    sim.run(T0 + 20_000)
    p.pause(T0 + 20_000)
    sim.run(T0 + 22_000)
    p.resume(T0 + 22_000)
    sim.run(T0 + 25_000)
    _scrub(p, T0 + 25_000, T0 + 25_120, target)
    sim.run(T0 + 30_000)
    moves = [u for t, u in sim.updates if t > T0 + 25_000 and u.changed and abs(u.predicted_ms - u.reported_live_ms) > 2000]
    assert moves and all(u.reason == "seek" for u in moves)
    assert abs(sim.error(T0 + 30_000)) < 150
