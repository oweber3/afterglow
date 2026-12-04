"""The Mac reader's report timing (no timestamp from AppleScript) and how the
clock treats unsure reports: slow replies must not make the lyrics jump ahead
and then hold still (tools/mac_clock_sim.py), and real seeks, pauses and
resumes must still be followed at once."""

from __future__ import annotations

import asyncio

from afterglow.clock import EXACT_SLACK_MS, UNTRUSTED_SLACK_MS, PositionClock
from afterglow.engine import SEEK_REPORT_MS, SEEK_THRESHOLD_MS
from afterglow.platform.macos import media as M
from tools import mac_clock_sim as sim

T0 = 1_000_000


def new_clock() -> PositionClock:
    c = PositionClock(SEEK_THRESHOLD_MS, SEEK_REPORT_MS)
    c.forget_player(M.SOURCE_APP)
    c.duration_ms = 600_000
    return c


def test_a_prompt_read_is_stamped_like_before_and_counts_as_exact():
    stamp, slack = M.position_stamp(T0, 47.0)
    assert stamp == T0 + M.POSITION_LAG_MS
    assert slack == 0


def test_a_slow_read_is_stamped_at_the_middle_of_the_wait():
    stamp, slack = M.position_stamp(T0, 1050.0)
    assert stamp == T0 + M.POSITION_LAG_MS + 500
    assert slack == 500


def test_reader_passes_the_slack_on():
    class Run:
        async def __call__(self, source, cache=True, timed=False):
            if source == M.MODES_SCRIPT:
                return [False, "off"]
            return (["playing", 12.5, "T", "A", "B", 200.0, "PID1"], float(T0), 450.0)

    r = M.MediaReader(run=Run(), is_running=lambda: True, clock=lambda: float(T0))
    s = asyncio.run(r.read())
    assert s.position_slack_ms == 200
    assert s.updated_at_ms == T0 + M.POSITION_LAG_MS + 200


def play(c: PositionClock, start: int, until: int, step: int = 300, slack=None, offset=0):
    """Prompt reports of a song at (wall - start + offset), every `step` ms."""
    ups = []
    t = start
    while t <= until:
        ups.append(c.update(t - start + offset, t, True, t + 20, slack_ms=slack))
        t += step
    return ups


def test_a_late_reply_does_not_move_the_clock():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    # Music was busy for a second (a reply from T0+9_900 to T0+10_900),
    # stamped at the middle of the wait, and read the position at its end:
    # 475 ms ahead of its stamp. Too unsure to use.
    stamp, slack = M.position_stamp(T0 + 9_900, 1_000.0)
    now = T0 + 10_920
    before = c.position(now)
    upd = c.update(10_900, stamp, True, now, slack_ms=slack)
    assert upd.reason != "seek"
    assert not upd.new_sample
    assert c.position(now) == before  # the line carries on untouched
    assert c.untrusted_reports == 1


def test_a_moderately_slow_reply_is_widened_not_followed():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    # 280 ms wait, position read near its end: 140 ms off the middle stamp.
    t = T0 + 10_300
    before = c.position(t + 300)
    upd = c.update(10_300 + 140, t, True, t + 300, slack_ms=140)
    assert upd.reason != "seek"
    assert abs(c.position(t + 300) - before) <= 10  # at most a gentle slew


def test_a_real_seek_is_still_followed_at_once():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    t = T0 + 10_300
    upd = c.update(60_000, t, True, t + 20, slack_ms=0)
    assert upd.changed and upd.reason == "seek"
    assert abs(c.position(t + 20) - 60_020) < 60


def test_a_pause_in_a_slow_reply_is_still_applied():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 5_000)
    upd = c.update(5_200, T0 + 5_300, False, T0 + 6_300, slack_ms=UNTRUSTED_SLACK_MS + 300)
    assert upd.changed and upd.reason == "pause"
    assert not c.playing


def test_readers_without_slack_behave_as_before():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 5_000, slack=None)
    assert c._slack == EXACT_SLACK_MS
    assert c.untrusted_reports == 0


def test_simulated_mac_reader_has_no_freezes_or_jumps():
    for scen in sim.SCENARIOS:
        for mode in ("random", "end"):
            row = asyncio.run(sim.simulate(scen, seed=1, minutes=3, sample_at=mode))
            assert row["holds"] == 0, row
            assert row["jumps"] == 0, row
            assert row["seeks"] == 0, row
            assert row["err_p95"] < 80, row


def test_a_long_slow_stretch_still_follows_a_seek():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    # Music stays slow (400 ms replies) and the user seeks to 60 s meanwhile.
    t = T0 + 10_300
    seen = []
    for i in range(6):
        upd = c.update(60_000 + i * 650, t, True, t + 400, slack_ms=200)
        seen.append(upd.reason)
        t += 650
    assert "seek" in seen
    assert seen.index("seek") <= 3  # used after at most UNTRUSTED_MAX_RUN skipped replies
    assert abs(c.position(t) - (60_000 + (t - (T0 + 10_300)))) < 300


def slow_reply(start: int, t0: int, ms: float = 1050.0, read_at: str = "end", jumped_to=None):
    """(pos, stamp, slack, now) for a slow reply of a song that was at 0 at
    wall `start` (or at `jumped_to` = (pos, wall) after a seek): read at the
    start or end of the wait, stamped like the Mac reader does."""
    stamp, slack = M.position_stamp(t0, ms)
    read = t0 + M.POSITION_LAG_MS if read_at == "start" else int(t0 + ms) - 10
    base_pos, base_at = jumped_to if jumped_to else (0, start)
    return base_pos + read - base_at, stamp, slack, int(t0 + ms)


def test_a_seek_during_slow_replies_is_followed_at_once():
    # Finding: ~1.05 s replies (250 ms polling) after a seek were skipped as
    # unsure three times in a row, keeping the lyrics ~5 s on the old timeline.
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    seek = (60_000, T0 + 10_100)
    pos, stamp, slack, now = slow_reply(T0, T0 + 10_200, jumped_to=seek)
    assert slack > UNTRUSTED_SLACK_MS
    upd = c.update(pos, stamp, True, now, slack_ms=slack)
    assert upd.changed and upd.reason == "seek"
    truth = 60_000 + now - seek[1]
    assert abs(c.position(now) - truth) <= slack + 60
    assert c.untrusted_reports == 0


def test_a_slow_reply_near_the_line_is_still_skipped():
    c = new_clock()
    c.reset(0, T0, True, T0 + 20)
    play(c, T0, T0 + 10_000)
    for read_at in ("start", "end"):
        pos, stamp, slack, now = slow_reply(T0, T0 + 10_200 + (0 if read_at == "start" else 1100),
                                            read_at=read_at)
        before = c.position(now)
        upd = c.update(pos, stamp, True, now, slack_ms=slack)
        assert upd.reason != "seek" and not upd.new_sample
        assert c.position(now) == before
    assert c.untrusted_reports == 2


def test_a_track_started_on_a_slow_reply_is_reanchored_on_the_first_prompt_one():
    # Finding: the middle of a slow first reply's window put the lyrics up to
    # ~500 ms ahead, and no step back was allowed for the track's first 5 s.
    c = new_clock()
    start = T0 - 2_000  # the song was at 0 here
    pos, stamp, slack, now = slow_reply(start, T0, read_at="end")
    c.reset(pos, stamp, True, now, slack_ms=slack)
    ahead = c.position(now) - (now - start)
    assert ahead > 400  # the guess is well ahead
    t = T0 + 1_300
    upd = c.update(t - start, t, True, t + 12, slack_ms=0)
    assert upd.changed and upd.reason == "adjust"  # a correction, not a seek: views hold
    assert abs(c.position(t + 12) - (t + 12 - start)) <= 20
    # ...and it stays on time.
    ups = play(c, t + 300, t + 3_000, offset=t + 300 - start)
    assert all(u.reason != "seek" for u in ups)
    assert abs(c.position(t + 3_020) - (t + 3_020 - start)) <= 20


def test_a_provisional_start_behind_is_moved_forward_too():
    c = new_clock()
    start = T0 - 2_000
    pos, stamp, slack, now = slow_reply(start, T0, read_at="start")
    c.reset(pos, stamp, True, now, slack_ms=slack)
    assert (now - start) - c.position(now) > 400  # the guess is behind
    t = T0 + 1_300
    upd = c.update(t - start, t, True, t + 12, slack_ms=0)
    assert upd.changed and upd.reason == "adjust"
    assert abs(c.position(t + 12) - (t + 12 - start)) <= 20


def test_a_seek_before_the_first_prompt_reply_is_labelled_a_seek():
    c = new_clock()
    pos, stamp, slack, now = slow_reply(T0 - 2_000, T0)
    c.reset(pos, stamp, True, now, slack_ms=slack)
    t = T0 + 1_300
    upd = c.update(90_000, t, True, t + 12, slack_ms=0)
    assert upd.changed and upd.reason == "seek"
    assert abs(c.position(t + 12) - 90_012) <= 20


def test_a_prompt_track_start_is_not_provisional():
    c = new_clock()
    c.reset(2_000, T0, True, T0 + 20, slack_ms=0)
    assert not c._provisional
    c.reset(2_000, T0, True, T0 + 20)  # readers without slack (Windows)
    assert not c._provisional
