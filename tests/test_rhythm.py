"""The beat clock (afterglow/rhythm.py) and its fields on the audio message.

Two levels: the clock fed onset strength made from onset times (fast, exact),
and the whole analysis fed made-up audio (kicks, snares, hi-hats, bass notes,
chords). No real songs."""

import random

import numpy as np
import pytest

from afterglow.audio import Analyzer
from afterglow.rhythm import (BeatClock, SectionEnergy, autocorrelation, choose_octave, fold_bpm, periodicity,
                              refine)
from test_audio import HOP, SR, click_track

TICK = 1 / 30
FPS = 100.0


# -- onset strength from onset times -----------------------------------------
def onset_strength(times, seconds, *, strengths=None, noise=0.0, seed=0):
    """Onset strength frames, FPS a second, with a peak at each onset (frame k
    is the onset at (k + 1) / FPS seconds, as BeatClock(FPS, delay=0) reads it)."""
    n = int(round(seconds * FPS))
    odf = np.zeros(n)
    strengths = [1.0] * len(times) if strengths is None else strengths
    for t, s in zip(times, strengths):
        k = int(round(t * FPS)) - 1
        for d, v in ((-1, 0.3), (0, 1.0), (1, 0.4)):
            if 0 <= k + d < n:
                odf[k + d] += s * v
    if noise:
        odf += noise * np.random.default_rng(seed).random(n)
    return odf


def feed(odf, *, clock=None, kicks=(), dt=TICK, start=0.0, log=None):
    """Run a clock over ticks of `dt`, handing it the frames each tick completes.

    Returns (clock, tick-end times a beat was sent). `log` (a list) gets
    (t, locked, tempo) for every tick."""
    clock = clock or BeatClock(FPS, 0.0)
    pending = sorted(kicks)
    sent, t, done, i = [], start, int(round(start * FPS)), 0
    end = start + len(odf) / FPS if start == 0 else len(odf) / FPS
    while t < end - 1e-9:
        t += dt
        upto = min(len(odf), int(t * FPS + 1e-9))
        onset = False
        while i < len(pending) and pending[i] <= t:
            onset, i = True, i + 1
        if clock.update(t, dt, onset, odf[done:upto]):
            sent.append(t)
        done = upto
        if log is not None:
            log.append((t, clock.locked, clock.tempo))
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
    clock, _ = feed(onset_strength(kicks(bpm, 0.3, 12, jitter=0.008), 12))
    assert clock.locked
    assert clock.tempo == pytest.approx(bpm, rel=0.02)
    assert 0 <= clock.until_next() <= 60 / bpm + TICK


@pytest.mark.parametrize("bpm", [55, 70, 170, 190])
def test_slow_and_fast_songs_keep_their_own_tempo(bpm):
    # A 70 BPM ballad is 70, not 140 with a beat between every kick; 170 BPM
    # kicks are 170, not 85.
    clock, sent = feed(onset_strength(kicks(bpm, 0.3, 16), 16))
    assert clock.tempo == pytest.approx(bpm, rel=0.02)
    late = [s for s in sent if s > 8]
    assert len(late) == pytest.approx(8 * bpm / 60, abs=1)


def test_locked_beats_land_on_the_kicks_not_after_them():
    times = kicks(120, 0.3, 12)
    clock, log = BeatClock(FPS, 0.0), []
    predicted = []
    odf = onset_strength(times, 12)
    sent, t, done = [], 0.0, 0
    while t < 12 - 1e-9:
        t += TICK
        upto = int(t * FPS + 1e-9)
        if clock.update(t, TICK, False, odf[done:upto]):
            sent.append(t)
        done = upto
        if clock.locked and t > 6:
            predicted.append(t + clock.until_next())
    late = [s for s in sent if s > 6]
    # Every locked beat is within a tick of a kick, and none is missing.
    assert all(min(abs(s - k) for k in times) <= TICK for s in late)
    assert len(late) == pytest.approx(len([k for k in times if k > 6]), abs=1)
    # The predicted time (what the lights are sent early by) is within one onset frame.
    grid = kicks(120, 0.3, 14)
    assert predicted and all(min(abs(p - k) for k in grid) <= 0.015 for p in predicted)


def test_stray_hits_between_beats_do_not_flash_once_locked():
    beats = kicks(120, 0.3, 12)
    strays = [b + 0.23 for b in beats[14:20]]  # a fill between beats, as loud as the kicks
    log = []
    _, sent = feed(onset_strength(beats + strays, 12), log=log)
    # It stays locked through the fill (unlocked, the lights would flash on its hits)...
    assert all(locked for t, locked, _ in log if 7.0 < t < 10.5)
    # ... and sends every beat, on the kicks, and nothing on the strays.
    fill = [s for s in sent if 7.0 < s < 10.5]
    assert len(fill) == len([k for k in beats if 7.0 < k < 10.5])
    assert all(min(abs(s - k) for k in beats) <= TICK for s in fill)


def test_a_breakdown_lets_go_and_the_drop_locks_again():
    times = kicks(120, 0.3, 9) + kicks(120, 14.1, 24)
    odf = onset_strength(times, 24)
    log = []
    clock, sent = feed(odf, log=log)
    at = {round(t, 2): (locked, tempo) for t, locked, tempo in log}
    assert any(locked for t, locked, _ in log if 8 < t < 9.1)
    # A short gap is ridden through, a breakdown is not: a few beats, then off.
    gap = [s for s in sent if 9.1 < s < 13.9]
    assert len(gap) <= 3
    assert not any(locked for t, locked, _ in log if 12.5 < t < 13.9)
    assert all(tempo is None for t, _, tempo in log if 12.5 < t < 13.9)
    assert clock.locked and clock.tempo == pytest.approx(120, rel=0.02)
    assert at  # (log filled)


def test_unlocked_clock_passes_detected_kicks_through():
    _, sent = feed(np.zeros(300), kicks=[0.5, 1.7, 2.2])
    assert len(sent) == 3


def test_silence_never_beats_or_locks():
    log = []
    _, sent = feed(np.zeros(1000), log=log)
    assert sent == [] and not any(locked for _, locked, _ in log)


def test_a_tempo_change_is_followed():
    times = kicks(120, 0.3, 15) + kicks(140, 15 + 60 / 140, 30)
    log = []
    clock, _ = feed(onset_strength(times, 30, noise=0.02), log=log)
    assert any(tempo == pytest.approx(120, rel=0.02) for t, _, tempo in log if t < 15)
    assert clock.locked and clock.tempo == pytest.approx(140, rel=0.02)
    # Within about six seconds of the change it is at the new tempo, and stays locked.
    late = [tempo for t, _, tempo in log if t > 21]
    assert all(tempo is None or tempo == pytest.approx(140, rel=0.02) for tempo in late)
    assert sum(tempo is not None for tempo in late) / len(late) > 0.8


def test_the_comb_finds_the_tempo_and_the_beat_octave():
    def tempo_of(times, seconds=8, strengths=None):
        acf = autocorrelation(onset_strength(times, seconds, strengths=strengths))
        scores = periodicity(acf)
        return choose_octave(acf, refine(scores, int(scores.argmax())))

    # 170 BPM: every beat has a kick, so it is 170 though every other one repeats too.
    assert tempo_of(kicks(170, 0.2, 8)) == pytest.approx(170, rel=0.01)
    # 86 BPM is 86: nothing between the kicks.
    assert tempo_of(kicks(86, 0.2, 8)) == pytest.approx(86, rel=0.01)
    # Kicks on the beat and softer hi-hats on every eighth: the beat, not the eighths.
    beat = kicks(116, 0.2, 8)
    hats = [b + 30 / 116 for b in beat]
    assert tempo_of(beat + hats, strengths=[1.0] * len(beat) + [0.3] * len(hats)) == pytest.approx(116, rel=0.01)
    # Snare on 2 and 4 as strong as the kick on 1 and 3: still every beat.
    assert tempo_of(kicks(96, 0.2, 8)) == pytest.approx(96, rel=0.01)
    # Onsets at random repeat at no tempo in particular: a weak comb.
    rng = random.Random(5)
    noise = sorted(rng.uniform(0, 8) for _ in range(30))
    regular = periodicity(autocorrelation(onset_strength(kicks(120, 0.2, 8), 8))).max()
    assert periodicity(autocorrelation(onset_strength(noise, 8))).max() < 0.5 * regular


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
    # Locked beats come once per kick, on it.
    kicks_s = np.arange(0, sig.size - SR // 4, step) / SR
    sent = [(i + 1) * HOP / SR for i, f in enumerate(frames) if f["beat"] and 6 < (i + 1) * HOP / SR < 9.6]
    assert len(sent) == 7 and all(np.min(np.abs(kicks_s - s)) <= TICK / 2 + 0.005 for s in sent)
    analyzer.reset()
    assert analyzer.clock.tempo is None and analyzer.seconds == 0 and analyzer.onsets.frames == 0


# -- made-up music as audio ----------------------------------------------------
def _env(seconds, tau, attack=0.002):
    t = np.arange(int(SR * seconds)) / SR
    return t, np.exp(-t / tau) * np.minimum(1, t / attack)


def kick_sound(amp=0.8):
    t, e = _env(0.18, 0.05)
    return amp * np.sin(2 * np.pi * np.cumsum(50 + 60 * np.exp(-t / 0.02)) / SR) * e


def bass_note(freq, amp=0.6):
    t, e = _env(0.18, 0.15, 0.01)
    return amp * np.sin(2 * np.pi * freq * t) * e


def noise_burst(rng, seconds, tau, amp, passes):
    t, e = _env(seconds, tau, 0.001)
    n = rng.standard_normal(t.size)
    for _ in range(passes):  # crude high-pass: a snare (1) or a hi-hat (2)
        n = np.diff(n, prepend=0.0)
    return amp * n / np.abs(n).max() * e


def chord(freqs, amp=0.25):
    t, e = _env(0.6, 0.25, 0.003)
    return amp * e * sum(np.sin(2 * np.pi * f * k * t) / k for f in freqs for k in (1, 2, 3)) / len(freqs)


def render(events, seconds, seed=1):
    rng = np.random.default_rng(seed)
    x = 0.003 * rng.standard_normal(int(SR * seconds))
    for at, sound in events:
        i = int(at * SR)
        if 0 <= i < x.size:
            j = min(x.size, i + sound.size)
            x[i:j] += sound[:j - i]
    return x.astype(np.float32)


def busy_mix(bpm, seconds, seed=7):
    """Kick on every beat (a few missed), snare on 2 and 4, hi-hats on the eighths
    and bass notes on some of the eighths between the kicks, all a little off."""
    rng = np.random.default_rng(seed)
    p, ev, k = 60 / bpm, [], 0
    while 0.3 + k * p < seconds:
        b = 0.3 + k * p
        if rng.random() > 0.1:
            ev.append((b + rng.uniform(-0.01, 0.01), kick_sound()))
        if k % 2:
            ev.append((b, noise_burst(rng, 0.15, 0.05, 0.4, 1)))
        if rng.random() < 0.45:
            ev.append((b + p / 2 + rng.uniform(-0.015, 0.015), bass_note(rng.choice([55, 65, 73]))))
        ev += [(b, noise_burst(rng, 0.05, 0.012, 0.12, 2)), (b + p / 2, noise_burst(rng, 0.05, 0.012, 0.08, 2))]
        k += 1
    return render(ev, seconds, seed)


def trap(bpm, seconds, seed=3):
    """Hi-hats on sixteenths with a triplet roll every other bar, a clap on beat 3,
    808 bass notes on a syncopated pattern (not on every beat)."""
    rng = np.random.default_rng(seed)
    p, ev, k = 60 / bpm, [], 0
    while 0.3 + k * 4 * p < seconds:
        bar = 0.3 + k * 4 * p
        ev += [(bar + q * p / 4, noise_burst(rng, 0.05, 0.012, 0.10 if q % 2 else 0.14, 2)) for q in range(12)]
        rolls = 6 if k % 2 else 4
        ev += [(bar + 3 * p + q * p / rolls, noise_burst(rng, 0.05, 0.012, 0.09, 2)) for q in range(rolls)]
        ev.append((bar + 2 * p, noise_burst(rng, 0.15, 0.05, 0.5, 1)))
        ev += [(bar + b * p, bass_note(45, 0.7)) for b in (0, 0.75, 1.5, 2.5, 2.75)]
        k += 1
    return render(ev, seconds, seed)


def ballad(bpm, seconds, seed=5):
    """A chord on every beat, a soft kick on 1 and 3 (some missed), nothing between."""
    rng = np.random.default_rng(seed)
    p, ev, k = 60 / bpm, [], 0
    chords = ([110, 165, 220], [98, 147, 196], [131, 196, 262], [87, 131, 175])
    while 0.3 + k * p < seconds:
        b = 0.3 + k * p
        if k % 4 in (0, 2) and rng.random() > 0.15:
            ev.append((b, kick_sound(0.5)))
        ev.append((b, chord(chords[(k // 4) % 4])))
        k += 1
    return render(ev, seconds, seed)


def play(signal, hint=None):
    """The whole analysis over `signal`: a list of (time, frame) per tick."""
    analyzer = Analyzer(SR)
    analyzer.clock.set_hint(hint)
    return [((i + HOP) / SR, analyzer.frame(signal[i:i + HOP])) for i in range(0, signal.size - HOP + 1, HOP)]


def test_a_busy_bassline_between_the_kicks_still_locks_to_the_beat():
    ticks = play(busy_mix(116, 30))
    late = [f for t, f in ticks if t > 8]
    assert sum(f["tempo"] is not None for f in late) / len(late) > 0.8  # locked most of the time
    assert all(f["tempo"] == pytest.approx(116, rel=0.03) for f in late if f["tempo"] is not None)


@pytest.mark.parametrize("bpm", [98, 140, 175])
def test_busy_mixes_at_other_tempos_lock_on_the_beat(bpm):
    ticks = play(busy_mix(bpm, 20, seed=bpm))
    late = [f["tempo"] for t, f in ticks if t > 10 and f["tempo"] is not None]
    assert len(late) > 200 and all(t == pytest.approx(bpm, rel=0.03) for t in late)


def test_a_trap_beat_with_its_listed_tempo_locks_on_it():
    ticks = play(trap(132, 20), hint=132)
    first = next(t for t, f in ticks if f["tempo"] is not None)
    assert first < 3
    tempos = [f["tempo"] for t, f in ticks if f["tempo"] is not None]
    assert sum(tempo == pytest.approx(132, rel=0.03) for tempo in tempos) / len(tempos) > 0.95
    # By ear (no listing) it still locks most of the time, never outside the range.
    by_ear = [f["tempo"] for _, f in play(trap(132, 20)) if f["tempo"] is not None]
    assert len(by_ear) > 0.5 * len(ticks)
    assert all(50 <= tempo <= 200 for tempo in by_ear)


def test_a_ballad_with_sparse_kicks_locks_at_its_own_tempo():
    ticks = play(ballad(70, 24))
    late = [f["tempo"] for t, f in ticks if t > 12 and f["tempo"] is not None]
    assert len(late) > 200 and all(t == pytest.approx(70, rel=0.03) for t in late)


def noise(kind, seconds, seed):
    rng = np.random.default_rng(seed)
    x = rng.standard_normal(SR * seconds)
    if kind == "pink":  # 1/f: as much in the lows as in the highs
        spec = np.fft.rfft(x)
        spec[1:] /= np.sqrt(np.arange(1, spec.size))
        x = np.fft.irfft(spec, x.size)
    return (0.01 * x / x.std()).astype(np.float32)


def test_noise_does_not_pass_as_a_beat():
    # Hiss, rain, applause: no tempo repeats, so no locked beats (whatever the loudness).
    shares = []
    for kind in ("white", "pink"):
        for seed in range(3):
            ticks = play(noise(kind, 25, seed))
            shares.append(sum(f["tempo"] is not None for _, f in ticks) / len(ticks))
    assert max(shares) < 0.15 and sum(shares) / len(shares) < 0.05


def play_blocks(signal, sizes):
    """Like ``play`` with blocks of these sizes: a list of (time, frame)."""
    analyzer, pos, out = Analyzer(SR), 0, []
    for size in sizes:
        if pos + size > signal.size:
            break
        frame = analyzer.frame(signal[pos:pos + size])
        pos += size
        out.append((pos / SR, frame))
    return out


@pytest.mark.parametrize("bad", [np.nan, np.inf, -np.inf])
def test_one_bad_sample_does_not_stop_the_analysis(bad):
    sig, _ = click_track(bpm=120, seconds=15.0)
    sig[5 * SR] = bad  # a capture glitch
    ticks = play(sig)
    last = ticks[-1][1]
    assert last["tempo"] == pytest.approx(120, rel=0.02)
    assert 0 <= last["level"] <= 1 and all(0 <= v <= 1 for v in last["spectrum"])


def test_a_late_block_does_not_send_the_beat_early():
    # After a stall the capture hands over a longer block (up to 250 ms); the
    # next block is a normal one, so a beat just after this block waits for it.
    sig, step = click_track(bpm=120, seconds=30.0)
    kick_times = np.arange(0, sig.size, step) / SR
    rng = random.Random(4)
    sizes = [rng.choice([4800, 7680, 12000]) if rng.random() < 0.05 else HOP for _ in range(2000)]
    sent = [t for t, f in play_blocks(sig, sizes) if f["beat"] and f["tempo"] and 5 < t < 29.5]
    early = [t - kick_times[np.argmin(np.abs(kick_times - t))] for t in sent]
    assert len(sent) > 40 and min(early) > -0.04


def test_a_block_longer_than_the_history_keeps_the_clock_on_time():
    sig, step = click_track(bpm=120, seconds=25.0)
    kick_times = np.arange(0, sig.size, step) / SR
    ticks = play_blocks(sig, [HOP] * 90 + [int(9.15 * SR)] + [HOP] * 400)
    sent = [t for t, f in ticks if f["beat"] and f["tempo"] and 18 < t < 24.3]
    assert len(sent) >= 8 and all(np.min(np.abs(kick_times - t)) <= TICK / 2 + 0.005 for t in sent)


@pytest.mark.parametrize("bpm", [float("inf"), float("nan"), 0, -5])
def test_an_unusable_listed_tempo_is_no_listing(bpm):
    clock = BeatClock(FPS, 0.0)
    clock.set_hint(bpm)
    assert clock.hint is None and clock.period is None
    with pytest.raises(ValueError):
        fold_bpm(bpm)


def test_audio_silence_and_quiet_clicks():
    silent = play(np.zeros(SR * 6, dtype=np.float32))
    assert not any(f["beat"] or f["tempo"] for _, f in silent)
    quiet, _ = click_track(bpm=120, seconds=10.0)
    ticks = play(quiet * 0.05)  # -26 dB: the same beat
    assert ticks[-1][1]["tempo"] == pytest.approx(120, rel=0.02)


def test_a_grid_on_the_eighth_notes_comes_back_to_the_beat():
    clock = BeatClock(FPS, 0.0)
    # As if it had caught the bass's eighth notes: twice the beat (232 BPM folds to 116... so 200-range: use 2x 96).
    clock._set_period(60 * FPS / 192)
    clock, _ = feed(onset_strength(kicks(96, 0.3, 16, jitter=0.01), 16), clock=clock)
    assert clock.tempo == pytest.approx(96, rel=0.02)


def test_the_tempo_never_leaves_50_to_200_bpm():
    for bpm in (55, 98, 116, 140, 175, 195):
        rng = random.Random(bpm)
        period = 60 / bpm
        times, strengths, t = [], [], 0.3
        while t < 20:
            if rng.random() > 0.1:
                times.append(t + rng.uniform(-0.015, 0.015)); strengths.append(1.0)
            if rng.random() < 0.45:
                times.append(t + period / 2 + rng.uniform(-0.02, 0.02)); strengths.append(0.7)
            t += period
        assert_in_range(onset_strength(times, 20, strengths=strengths))
    # Nor when the tempo keeps jumping anywhere in the range (the tempo's fine-tuning
    # mustn't run off the end of a slope).
    for seed in range(8):
        rng = random.Random(seed)
        times, t = [], 0.3
        while t < 40:
            bpm, end = rng.uniform(50, 200), t + rng.uniform(3, 10)
            while t < end:
                times.append(t + rng.uniform(-0.01, 0.01))
                t += 60 / bpm
        assert_in_range(onset_strength(times, 40, noise=0.05, seed=seed))


def assert_in_range(odf):
    """Every tick: the tempo (and the period it works with) within 50-200 BPM."""
    clock, done, t = BeatClock(FPS, 0.0), 0, 0.0
    while t < len(odf) / FPS - 1e-9:
        t += TICK
        upto = min(len(odf), int(t * FPS + 1e-9))
        clock.update(t, TICK, False, odf[done:upto])
        done = upto
        assert clock.tempo is None or 50 <= clock.tempo <= 200
        assert clock.period is None or 60 * FPS / 200 - 1e-9 <= clock.period <= 60 * FPS / 50 + 1e-9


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
    odf = onset_strength(sparse_kicks(118, 20), 20)
    hinted = BeatClock(FPS, 0.0)
    hinted.set_hint(118.4)
    hinted, _ = feed(odf[:400], clock=hinted)
    assert hinted.locked and hinted.tempo == pytest.approx(118, rel=0.02)
    # By ear the same kicks (two a bar) are half that, or not yet anything.
    plain, _ = feed(odf[:400])
    assert plain.tempo is None or plain.tempo == pytest.approx(59, rel=0.03)
    # The same hint again changes nothing; None leaves the clock as it is.
    hinted.set_hint(118.4)
    assert hinted.locked
    hinted.set_hint(None)
    assert hinted.locked and hinted.hint is None


def test_a_listed_tempo_at_twice_the_range_is_folded_in():
    clock = BeatClock(FPS, 0.0)
    clock.set_hint(240)
    assert clock.hint == pytest.approx(120)
    assert clock.period == pytest.approx(50)


def test_a_wrong_listing_is_dropped_when_the_kicks_keep_disagreeing():
    clock = BeatClock(FPS, 0.0)
    clock.set_hint(90)  # the song is 128
    log = []
    clock, _ = feed(onset_strength(kicks(128, 0.3, 20, jitter=0.008), 20), clock=clock, log=log)
    assert clock.hint is None
    assert clock.tempo == pytest.approx(128, rel=0.02)
    # The listing is trusted until the first tempo estimate (2 s); after that its
    # grid never locks on music that doesn't play it.
    assert all(tempo is None or tempo == pytest.approx(128, rel=0.02) for t, _, tempo in log if t > 3)


def test_a_new_listing_is_a_new_song_and_starts_the_grid_again():
    clock, _ = feed(onset_strength(kicks(120, 0.3, 10), 10))
    assert clock.locked
    clock.set_hint(96)
    assert not clock.locked and clock.period == pytest.approx(60 * FPS / 96) and not clock._odf.any()


def test_kicks_in_threes_or_wandering_do_not_unseat_a_listed_tempo():
    # Trap: the listing says 132, the 808s fall on a 88 BPM (2:3) pattern.
    clock = BeatClock(FPS, 0.0)
    clock.set_hint(132)
    clock, _ = feed(onset_strength(kicks(88, 0.3, 20, jitter=0.008), 20), clock=clock)
    assert clock.hint == pytest.approx(132)
    # Onsets at random (a syncopated bassline, a busy fill) don't either.
    clock = BeatClock(FPS, 0.0)
    clock.set_hint(132)
    rng = random.Random(11)
    wandering = sorted(rng.uniform(0.3, 30) for _ in range(90))
    clock, _ = feed(onset_strength(wandering, 30), clock=clock)
    assert clock.hint == pytest.approx(132)
