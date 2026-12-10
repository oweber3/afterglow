"""The beat clock: tempo and beat phase from the onsets the audio analysis hears.

One clock drives both the screens and the lights (README, "audio"):

- The screens get ``beat`` on the beat itself. Before the clock has locked, a
  beat is a detected kick (``BeatDetector``), which reaches a view a frame or
  two after the kick and jitters with where it fell in the tick. Once the
  tempo has locked, ``beat`` comes from the clock instead: steady, on the
  predicted time, and not set off by a fill or a stray snare between beats.
- The lights get ``tempo`` and ``next_beat_ms``, so a lamp that takes 100 ms to
  answer is sent its pulse 100 ms early and lights up on the beat too.
- ``energy`` is how loud this part of the song is next to its loudest part
  (verse low, chorus high). Unlike ``level``, it is not stretched to full
  scale every few seconds, so a quiet verse stays quiet.

No audio device and no clock of its own: times are seconds of audio
(samples / sample rate) passed in by the caller, so the tests can feed any
rhythm and the results never depend on scheduling jitter.

How the tempo is found (``estimate_period``): the period that puts the most
pairs of recent onsets a whole number of beats apart (50 to 200 BPM), leaning
mildly toward tempos near 120 BPM so a busy bassline's eighth notes don't win
over the beat. A phase-locked loop then
keeps a grid of predicted beats (it follows the vote within its octave, and
moves to another octave only when the vote keeps asking for it): an onset near a grid beat is a hit and nudges
the grid toward it, a grid beat with no onset near it is a miss. The clock is
locked while hits keep coming, and lets go after a few misses in a row (a
breakdown with no drums), when ``beat`` goes back to the detected kicks.

A song's listed tempo (afterglow/tempolookup.py, ``set_hint``) starts the grid
at that tempo: the kicks then only have to place it, two hits lock it, and a
missed beat costs less. The votes fine-tune it, or drop it if they keep
disagreeing.
"""

from __future__ import annotations

import collections
import math

import numpy as np

HISTORY_S = 8.0  # onsets this recent count for the tempo
PAIR_MAX_S = 4.0  # pairs of onsets up to this far apart are compared
PERIOD_RANGE_S = (0.3, 1.2)  # the beat looked for: 200 down to 50 BPM
CANDIDATES = 241  # log-spaced periods across that range (0.5 % apart)
PRIOR_PERIOD_S = 0.5  # 120 BPM
PRIOR_OCTAVES = 2.0  # how wide the lean toward it is
FIT_SIGMA = 0.05  # how far from a whole number of beats a pair may be, in beats
MIN_ONSETS = 6  # before this many recent onsets there is no tempo
MIN_SUPPORT = 0.2  # the share of pairs the tempo must explain to be used (random onsets score ~0.15;
#   a busy mix with bass notes between the kicks scores 0.2-0.3 on its true tempo)
LONGER_WITHIN = 0.85  # a longer period that explains nearly as much wins (see estimate_period)
HIT_WINDOW = 0.18  # an onset within this fraction of a period of a grid beat is a hit
PHASE_GAIN = 0.35  # how far a hit pulls the grid toward it
PERIOD_GAIN = 0.15  # how fast the grid's period follows the voted tempo
OCTAVE_SWITCH = 3  # this many votes in a row for another octave of the grid's tempo: take it
REANCHOR_OFF_GRID = 4  # this many off-grid onsets in a row while unlocked: restart the grid there
LOCK_AT = 0.6  # confidence to lock ...
UNLOCK_BELOW = 0.3  # ... and to let go (hysteresis)
HIT_RISE = 0.3  # confidence += (1 - confidence) * HIT_RISE on a hit
HINTED_RISE = 0.45  # ... with the song's tempo known (a hint): two hits lock
HINT_TOLERANCE = 0.04  # a vote this close to the hint (in its octave) agrees with it
HINT_DOUBT = 6  # this many confident votes in a row for one other tempo: drop the hint
HINT_RELATED = (2 / 3, 3 / 4, 4 / 3, 3 / 2)  # votes at these ratios to the hint are triplet or
#   dotted readings of the same beat (trap hi-hats, a 808 pattern): never held against it
HINT_HOLD = 0.02  # with a hint the grid's period stays this close to it
HINTED_MISS_KEEP = 0.8  # a missed beat costs less when the tempo is known
MISS_KEEP = 0.65  # confidence *= MISS_KEEP on a miss
MIN_GAP_FRACTION = 0.6  # two emitted beats are at least this much of a period apart

# Section energy
ENERGY_TAU_S = 1.5  # loudness smoothing: a section, not a drum hit
ENERGY_PEAK_DECAY_S = 40.0  # the loudest part so far fades this slowly
ENERGY_MIN_PEAK = 0.01  # quieter than this is never stretched to full
ENERGY_GATE = 1e-4  # below this the song reads as silent


_PERIODS = np.geomspace(PERIOD_RANGE_S[0], PERIOD_RANGE_S[1], CANDIDATES)
# Most songs sit near 120 BPM: between two octaves that fit about as well
# (a busy bassline makes the eighth notes fit better than the beat), lean
# toward the one nearer it. Mild: a 70 BPM ballad's kicks still read as 70.
_PRIOR = np.exp(-np.log2(_PERIODS / PRIOR_PERIOD_S) ** 2 / (2 * PRIOR_OCTAVES ** 2))


def estimate_period(onsets: list[float]) -> tuple[float, float] | None:
    """(period in seconds, and the share of onset pairs it explains), or None.

    A comb fit: each candidate period scores how many pairs of onsets (up to
    PAIR_MAX_S apart) are a whole number of its beats apart. Pairs many beats
    apart pin the period down far finer than the 33 ms the onsets are timed
    to. Half a period explains every pair its double does, so of the periods
    that explain nearly as much as the best, the longest wins: a 70 BPM
    ballad is 70, not 140 with a beat between every kick, while 140 BPM kicks
    explain only half the pairs at 70 and stay 140."""
    if len(onsets) < MIN_ONSETS:
        return None
    t = np.asarray(onsets, dtype=np.float64)
    i, j = np.triu_indices(t.size, 1)
    d = t[j] - t[i]
    d = d[(d >= 0.2) & (d <= PAIR_MAX_S)]
    if d.size < MIN_ONSETS:
        return None
    ratio = d[None, :] / _PERIODS[:, None]
    beats = np.round(ratio)
    err = np.where(beats >= 1, ratio - beats, 1.0)
    fit = np.exp(-(err * err) / (2 * FIT_SIGMA * FIT_SIGMA)).mean(axis=1)
    score = fit * _PRIOR
    best = float(score.max())
    peaks = [k for k in range(1, CANDIDATES - 1)
             if score[k] >= score[k - 1] and score[k] >= score[k + 1] and score[k] >= LONGER_WITHIN * best]
    k = max(peaks) if peaks else int(score.argmax())
    period = float(_PERIODS[k])
    if 0 < k < CANDIDATES - 1:
        # Parabola through the peak and its neighbours, on the log scale.
        a, b, c = (float(score[k - 1]), float(score[k]), float(score[k + 1]))
        den = a - 2 * b + c
        if den < 0:
            step = math.log(_PERIODS[k + 1] / _PERIODS[k])
            period *= math.exp(0.5 * (a - c) / den * step)
    return period, min(1.0, float(fit[k]))


class BeatClock:
    """Feed it one tick at a time; it says whether a beat falls in that tick."""

    def __init__(self) -> None:
        self.onsets: collections.deque[float] = collections.deque()
        self.period: float | None = None  # the grid's period (seconds)
        self.next_beat: float | None = None  # the grid's next beat (seconds of audio)
        self.confidence = 0.0
        self.locked = False
        self.now = 0.0
        self._last_hit = -math.inf
        self._last_emit = -math.inf
        self._off_grid = 0
        self._octave = 0  # votes in a row for another octave of the grid's tempo
        self.hint: float | None = None  # the song's listed tempo, as a period (set_hint)
        self._hint_bpm: float | None = None  # the BPM it was set from
        self._doubt = 0  # confident votes in a row for one other tempo
        self._doubt_period: float | None = None  # ... that tempo

    def reset(self) -> None:
        self.__init__()

    def set_hint(self, bpm: float | None) -> None:
        """The current song's tempo from a listing (afterglow/tempolookup.py), or None.

        Called every tick; only a change does anything. A new hint is a new
        song: the grid starts again at the hinted period, the old onsets are
        dropped, and two hits on the grid lock it. While the hint holds, the
        votes only fine-tune the period within HINT_TOLERANCE of it; a vote
        that keeps disagreeing (HINT_DOUBT in a row: a live take, a tempo
        change, a wrong listing) drops the hint, and the clock goes on by ear."""
        if bpm == self._hint_bpm:
            return
        self._hint_bpm = bpm
        if bpm is None or not bpm > 0:
            self.hint = None
            return
        period = 60.0 / bpm
        while period < PERIOD_RANGE_S[0]:
            period *= 2
        while period > PERIOD_RANGE_S[1]:
            period /= 2
        self.hint = period
        self.period = period
        self.next_beat = None
        self.onsets.clear()
        self.locked = False
        self.confidence = 0.0
        self._off_grid = self._octave = self._doubt = 0
        self._doubt_period = None

    @property
    def tempo(self) -> float | None:
        """Beats per minute while locked, else None."""
        return 60.0 / self.period if self.locked and self.period else None

    def until_next(self) -> float | None:
        """Seconds from the end of the last tick to the next beat, while locked."""
        if not self.locked or self.next_beat is None:
            return None
        return max(0.0, self.next_beat - self.now)

    def update(self, t_end: float, dt: float, onset: bool) -> bool:
        """One tick of audio ending at `t_end` (seconds), `dt` long.

        `onset`: the beat detector heard a kick in it. Returns whether a beat
        is sent for this tick."""
        self.now = t_end
        onset_t = t_end - dt / 2  # somewhere in the tick: its middle on average
        if onset:
            self.onsets.append(onset_t)
        while self.onsets and self.onsets[0] < t_end - HISTORY_S:
            self.onsets.popleft()

        if onset:
            estimate = estimate_period(list(self.onsets))
            if estimate is not None and estimate[1] >= MIN_SUPPORT and self.hint is not None:
                # The listed tempo leads; the vote fine-tunes it or, if it keeps
                # disagreeing, unseats it.
                target = estimate[0]
                while target < self.hint / 1.5:
                    target *= 2
                while target > self.hint * 1.5:
                    target /= 2
                if abs(target / self.hint - 1) <= HINT_TOLERANCE:
                    self._doubt = 0
                    assert self.period is not None
                    self.period += (target - self.period) * PERIOD_GAIN
                    self.period = min(max(self.period, self.hint * (1 - HINT_HOLD)), self.hint * (1 + HINT_HOLD))
                elif any(abs(target / self.hint / r - 1) <= HINT_TOLERANCE for r in HINT_RELATED):
                    pass  # the same beat read in threes: neither for nor against
                else:
                    # Only a vote that keeps naming the same other tempo (a live
                    # take, a wrong listing) counts; votes that wander (a
                    # syncopated bassline) don't.
                    same = (self._doubt_period is not None
                            and abs(target / self._doubt_period - 1) <= HINT_TOLERANCE)
                    self._doubt = self._doubt + 1 if same else 1
                    self._doubt_period = target
                    if self._doubt >= HINT_DOUBT:
                        self.hint, self._doubt = None, 0  # by ear from the next vote on
            elif estimate is not None and estimate[1] >= MIN_SUPPORT:
                voted = estimate[0]
                if self.period is None:
                    self.period = voted
                else:
                    # The grid's period may sit an octave from the vote's: follow
                    # the vote's tempo within the grid's octave, so one odd vote
                    # doesn't make it jump. A vote that keeps asking for another
                    # octave (the grid caught the bass's eighth notes, or every
                    # other kick) is taken.
                    target = voted
                    while target < self.period / 1.5:
                        target *= 2
                    while target > self.period * 1.5:
                        target /= 2
                    octave = abs(target - voted) > 0.25 * voted
                    self._octave = self._octave + 1 if octave else 0
                    if self._octave >= OCTAVE_SWITCH:
                        self.period, self._octave = voted, 0
                    else:
                        self.period += (target - self.period) * PERIOD_GAIN
                    # Never outside the tempos looked for (50 to 200 BPM).
                    while self.period < PERIOD_RANGE_S[0]:
                        self.period *= 2
                    while self.period > PERIOD_RANGE_S[1]:
                        self.period /= 2
            if self.period is not None:
                self._phase(onset_t)

        emit = False
        if self.period is not None and self.next_beat is not None:
            # Every grid beat up to the middle of the next tick is due now:
            # this tick is closer to it than the next one will be.
            while self.next_beat <= t_end + dt / 2:
                beat = self.next_beat
                self._check_previous(beat)
                if self.locked and beat - self._last_emit >= MIN_GAP_FRACTION * self.period:
                    emit = True
                    self._last_emit = beat
                self.next_beat += self.period
        if not self.locked and onset and onset_t - self._last_emit >= 0.25:
            emit = True
            self._last_emit = onset_t
        return emit

    def _phase(self, onset_t: float) -> None:
        assert self.period is not None
        p = self.period
        if self.next_beat is None:
            self.next_beat = onset_t + p
            self._last_hit = onset_t
            return
        k = round((onset_t - self.next_beat) / p)
        grid = self.next_beat + k * p
        error = onset_t - grid
        if abs(error) <= HIT_WINDOW * p:
            self.next_beat += error * PHASE_GAIN
            self._last_hit = onset_t
            self._off_grid = 0
            self.confidence += (1.0 - self.confidence) * (HINTED_RISE if self.hint else HIT_RISE)
            if self.confidence >= LOCK_AT:
                self.locked = True
        else:
            self._off_grid += 1
            if not self.locked and self._off_grid >= REANCHOR_OFF_GRID:
                # The grid sits between the kicks: start it again on this one.
                self.next_beat = onset_t + p
                self._last_hit = onset_t
                self._off_grid = 0
                self.confidence *= MISS_KEEP

    def _check_previous(self, beat: float) -> None:
        """`beat` is due: did the grid beat before it get a hit?"""
        assert self.period is not None
        previous = beat - self.period
        if abs(self._last_hit - previous) <= HIT_WINDOW * self.period or self._last_hit > previous:
            return
        self.confidence *= HINTED_MISS_KEEP if self.hint else MISS_KEEP
        if self.confidence < UNLOCK_BELOW:
            self.locked = False


class SectionEnergy:
    """How loud this part of the song is next to the loudest part so far, 0..1."""

    def __init__(self) -> None:
        self.slow = 0.0
        self.peak = ENERGY_MIN_PEAK
        self.value = 0.0

    def reset(self) -> None:
        self.__init__()

    def update(self, rms: float, dt: float) -> float:
        if dt <= 0:
            return self.value
        self.slow += (rms - self.slow) * (1.0 - math.exp(-dt / ENERGY_TAU_S))
        self.peak = max(self.slow, ENERGY_MIN_PEAK, self.peak * math.exp(-dt / ENERGY_PEAK_DECAY_S))
        self.value = 0.0 if self.slow < ENERGY_GATE else min(1.0, self.slow / self.peak)
        return self.value
