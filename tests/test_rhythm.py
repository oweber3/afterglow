"""The beat clock (afterglow/rhythm.py) and its fields on the audio message."""

import random

import numpy as np
import pytest

from afterglow.audio import Analyzer
from afterglow.rhythm import BeatClock, SectionEnergy, estimate_period
from test_audio import HOP, SR, click_track

TICK = 1 / 30


def feed(onset_times, seconds, *, dt=TICK, clock=None):
    """Run a clock over ticks; returns (clock, times a beat was sent)."""
    clock = clock or BeatClock()
    pending = sorted(onset_times)
    sent, t, i = [], 0.0, 0
    while t < seconds:
        t += dt
        onset = False
        while i < len(pending) and pending[i] <= t:
            onset = True
            i += 1
        if clock.update(t, dt, onset):
            sent.append(t)
    return clock, sent


def kicks(bpm, start, end, jitter=0.0, seed=3):
    rng = random.Random(seed)
    period = 60 / bpm
    out, t = [], start
    while t < end:
        out.append(t + rng.uniform(-jitter, jitter))
        t += period
    return out


@pytest.mark.parametrize("bpm", [85, 100, 120, 128, 150])
def test_steady_kicks_lock_to_their_tempo(bpm):
    clock, _ = feed(kicks(bpm, 0.3, 12, jitter=0.008), 12)
    assert clock.locked
    assert clock.tempo == pytest.approx(bpm, rel=0.02)
    assert 0 <= clock.until_next() <= 60 / bpm + TICK


@pytest.mark.parametrize("bpm", [55, 70, 170, 190])
def test_slow_and_fast_songs_keep_their_own_tempo(bpm):
    # A 70 BPM ballad is 70, not 140 with a beat between every kick.
    clock, sent = feed(kicks(bpm, 0.3, 16), 16)
    assert clock.tempo == pytest.approx(bpm, rel=0.02)
    late = [s for s in sent if s > 8]
    assert len(late) == pytest.approx(8 * bpm / 60, abs=1)


def test_locked_beats_land_on_the_kicks_not_after_them():
    times = kicks(120, 0.3, 12)
    _, sent = feed(times, 12)
    late = [s for s in sent if s > 6]
    # Every locked beat is within a tick of a kick, and none is missing.
    assert all(min(abs(s - k) for k in times) <= TICK for s in late)
    assert len(late) == pytest.approx(len([k for k in times if k > 6]), abs=1)


def test_stray_hits_between_beats_do_not_flash_once_locked():
    beats = kicks(120, 0.3, 12)
    strays = [b + 0.23 for b in beats[14:20]]  # a fill between beats
    _, sent = feed(beats + strays, 12)
    locked = [s for s in sent if s > 7.2]
    assert all(min(abs(s - k) for k in beats) <= TICK for s in locked)


def test_a_breakdown_lets_go_and_the_drop_locks_again():
    times = kicks(120, 0.3, 9) + kicks(120, 14.1, 24)
    clock = BeatClock()
    feed(times, 9.1, clock=clock)
    assert clock.locked
    # The same clock through the silence.
    t, gap = 9.1, []
    while t < 13.9:
        t += TICK
        if clock.update(t, TICK, False):
            gap.append(t)
    assert not clock.locked and clock.tempo is None and clock.until_next() is None
    assert len(gap) <= 3  # a short fill is ridden through, a breakdown is not
    t = 13.9
    on = [k for k in times if k > 13.9]
    while t < 24:
        t += TICK
        onset = bool(on) and on[0] <= t
        while on and on[0] <= t:
            on.pop(0)
        clock.update(t, TICK, onset)
    assert clock.locked and clock.tempo == pytest.approx(120, rel=0.02)


def test_unlocked_clock_passes_detected_kicks_through():
    _, sent = feed([0.5, 1.7, 2.2], 3)
    assert len(sent) == 3


def test_period_fit_sees_through_tick_timing_and_prefers_the_beat_to_half_of_it():
    # 170 BPM kicks timed to 30 Hz ticks: adjacent gaps are 10 or 11 ticks, never 0.353 s.
    onsets = [round(k * 60 / 170 * 30) / 30 for k in range(20)]
    period, support = estimate_period(onsets)
    assert 60 / period == pytest.approx(170, rel=0.005) and support > 0.6
    # Every pair of an 86 BPM beat is also a whole number of 171 BPM beats apart: 86 wins.
    period, _ = estimate_period([k * 0.7 for k in range(10)])
    assert period == pytest.approx(0.7, rel=0.005)
    assert estimate_period([0.0, 0.5]) is None
    # No rhythm at all explains few pairs.
    rng = random.Random(5)
    noise = sorted(rng.uniform(0, 8) for _ in range(16))
    assert estimate_period(noise)[1] < 0.35


def test_section_energy_keeps_a_quiet_verse_quiet():
    energy = SectionEnergy()
    for _ in range(300):  # 10 s of chorus
        energy.update(0.3, TICK)
    assert energy.value == pytest.approx(1.0, abs=0.01)
    for _ in range(150):  # 5 s of verse at a third of the loudness
        energy.update(0.1, TICK)
    assert 0.3 < energy.value < 0.45
    silent = SectionEnergy()
    assert silent.update(0.0, TICK) == 0.0


def test_analyzer_frames_carry_the_beat_clock():
    sig, step = click_track(bpm=120, seconds=10.0)
    analyzer = Analyzer(SR)
    frames = [analyzer.frame(sig[i:i + HOP]) for i in range(0, sig.size - HOP + 1, HOP)]
    assert set(frames[0]) == {"level", "beat", "spectrum", "tempo", "next_beat_ms", "energy"}
    assert frames[0]["tempo"] is None and frames[0]["next_beat_ms"] is None
    last = frames[-1]
    assert last["tempo"] == pytest.approx(120, rel=0.02)
    assert 0 <= last["next_beat_ms"] <= 500 + TICK * 1000
    assert last["energy"] > 0.8
    # Locked beats come once per kick, on it (a detected kick lands a tick later).
    kicks_s = np.arange(0, sig.size - SR // 4, step) / SR
    sent = [(i + 1) * HOP / SR for i, f in enumerate(frames) if f["beat"] and 6 < (i + 1) * HOP / SR < 9.6]
    assert len(sent) == 7 and all(np.min(np.abs(kicks_s - s)) <= TICK / 2 for s in sent)
    analyzer.reset()
    assert analyzer.clock.tempo is None and analyzer.seconds == 0


def busy_mix(bpm, seconds, *, seed=7):
    """Kicks on every beat (a few missed) plus bass notes on some of the
    eighth notes in between, all a little off: what the low band hears in a
    disco or funk mix, where the bass is as loud as the kick."""
    rng = random.Random(seed)
    period = 60 / bpm
    out, t = [], 0.3
    while t < seconds:
        if rng.random() > 0.1:
            out.append(t + rng.uniform(-0.015, 0.015))
        if rng.random() < 0.45:
            out.append(t + period / 2 + rng.uniform(-0.02, 0.02))
        t += period
    return out


def test_a_busy_bassline_between_the_kicks_still_locks_to_the_beat():
    clock, sent = BeatClock(), []
    pending, t, i, locked, tempos = sorted(busy_mix(116, 40)), 0.0, 0, 0, []
    while t < 40:
        t += TICK
        onset = False
        while i < len(pending) and pending[i] <= t:
            onset, i = True, i + 1
        clock.update(t, TICK, onset)
        if t > 10:
            locked += clock.locked
            if clock.tempo is not None:
                tempos.append(clock.tempo)
    assert locked / (30 * 30) > 0.8  # locked most of the time after the first seconds
    assert all(t == pytest.approx(116, rel=0.03) for t in tempos)  # on the beat, not the eighths


def test_a_grid_on_the_eighth_notes_comes_back_to_the_beat():
    clock = BeatClock()
    # As if it had caught the bass's eighth notes: twice the beat (232 BPM).
    clock.period, clock.next_beat = 60 / 232, 0.3
    clock, _ = feed(kicks(116, 0.3, 16, jitter=0.01), 16, clock=clock)
    assert clock.tempo == pytest.approx(116, rel=0.02)


def test_the_tempo_never_leaves_50_to_200_bpm():
    for bpm in (55, 98, 116, 140, 175, 195):
        clock, t, pending, i = BeatClock(), 0.0, sorted(busy_mix(bpm, 20, seed=bpm)), 0
        while t < 20:
            t += TICK
            onset = False
            while i < len(pending) and pending[i] <= t:
                onset, i = True, i + 1
            clock.update(t, TICK, onset)
            assert clock.period is None or 0.3 <= clock.period <= 1.2


def sparse_kicks(bpm, seconds, *, every=(0, 2), seed=5):
    """A ballad's kicks: only on some beats of each bar, a few missed."""
    rng = random.Random(seed)
    period = 60 / bpm
    out, k = [], 0
    while 0.3 + k * period < seconds:
        if k % 4 in every and rng.random() > 0.15:
            out.append(0.3 + k * period + rng.uniform(-0.01, 0.01))
        k += 1
    return out


def test_a_listed_tempo_finds_the_beat_from_a_few_kicks():
    times = sparse_kicks(118, 20)
    hinted = BeatClock()
    hinted.set_hint(118.4)
    hinted, sent = feed(times, 4, clock=hinted)
    assert hinted.locked and hinted.tempo == pytest.approx(118, rel=0.02)
    plain, _ = feed(times, 4)
    assert not plain.locked  # by ear alone it needs longer
    # The same hint again changes nothing; None leaves the grid as it is.
    hinted.set_hint(118.4)
    assert hinted.locked
    hinted.set_hint(None)
    assert hinted.locked and hinted.hint is None


def test_a_listed_tempo_at_twice_the_range_is_folded_in():
    clock = BeatClock()
    clock.set_hint(240)
    assert clock.hint == pytest.approx(0.5)


def test_a_wrong_listing_is_dropped_when_the_kicks_keep_disagreeing():
    clock = BeatClock()
    clock.set_hint(90)  # the song is 128
    clock, _ = feed(kicks(128, 0.3, 20, jitter=0.008), 20, clock=clock)
    assert clock.hint is None
    assert clock.tempo == pytest.approx(128, rel=0.02)


def test_a_new_listing_is_a_new_song_and_starts_the_grid_again():
    clock, _ = feed(kicks(120, 0.3, 10), 10)
    assert clock.locked
    clock.set_hint(96)
    assert not clock.locked and clock.period == pytest.approx(60 / 96) and not clock.onsets


def test_kicks_in_threes_or_wandering_do_not_unseat_a_listed_tempo():
    # Trap: the listing says 132, the 808s fall on a 88 BPM (2:3) pattern.
    clock = BeatClock()
    clock.set_hint(132)
    clock, _ = feed(kicks(88, 0.3, 20, jitter=0.008), 20, clock=clock)
    assert clock.hint == pytest.approx(60 / 132)
    # Votes that wander (a syncopated bassline) don't either.
    clock = BeatClock()
    clock.set_hint(132)
    rng = random.Random(11)
    wandering = sorted(rng.uniform(0.3, 30) for _ in range(45))
    clock, _ = feed(wandering, 30, clock=clock)
    assert clock.hint == pytest.approx(60 / 132)
