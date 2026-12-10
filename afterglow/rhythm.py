"""The beat clock: tempo and beat phase from the music's onset strength.

One clock drives both the screens and the lights (README, "audio"):

- The screens get ``beat`` on the beat itself. Before the clock has locked, a
  beat is a detected kick (``audio.BeatDetector``), which reaches a view a
  frame or two after the kick. Once it has locked, ``beat`` comes from the
  clock instead: steady, on the predicted time, and not set off by a fill or a
  stray snare between beats.
- The lights get ``tempo`` and ``next_beat_ms``, so a lamp that takes 100 ms to
  answer is sent its pulse 100 ms early and lights up on the beat too.
- ``energy`` is how loud this part of the song is next to its loudest part
  (verse low, chorus high). Unlike ``level``, it is not stretched to full
  scale every few seconds, so a quiet verse stays quiet.

No audio device and no clock of its own: times are seconds of audio
(samples / sample rate) passed in by the caller, and the onset strength comes
as frames at a fixed rate, so the tests can feed any rhythm and the results
never depend on scheduling jitter.

The standard real-time beat tracker (Ellis 2007, "Beat tracking by dynamic
programming"; Stark, Davies & Plumbley 2009, "Real-time beat-synchronous
analysis of musical audio", the BTrack tracker):

1. Onset strength (``audio.OnsetStrength``): 100 frames a second, how much
   louder the spectrum just got, every instrument counted.
2. Tempo: the autocorrelation of the last 8 s of onset strength (lightly
   smoothed, above its local mean) says which periods the music repeats at.
   Each candidate period (50 to 200 BPM) collects the autocorrelation at its
   multiples too (a comb, ``periodicity``), with a log-Gaussian lean toward
   120 BPM, and the candidates are followed over time (``TempoFilter``): the
   tempo moves smoothly and jumps only when the music keeps asking for it.
   Every multiple of a beat repeats as well, so the comb finds the grid but
   not its octave: ``choose_octave`` takes the fastest octave that repeats
   nearly as strongly as the next slower one, on the autocorrelation
   averaged over a longer time, and a change of octave has to be asked for a
   few times in a row.
3. Beat phase: the cumulative score of each frame is its onset strength plus
   the best score about one period back (the nearer exactly one period, the
   better), so it peaks where a chain of beats a period apart lands on strong
   onsets. Half a beat after each beat the score is carried forward to predict
   the next one, and ``beat`` is sent at that time.
4. Lock: once each predicted beat has passed, the onset strength around it is
   checked. An onset on it (stronger than half a beat before) is a hit, none
   a miss; hits raise the confidence and misses lower it. Locked above
   ``LOCK_AT``, let go below ``UNLOCK_BELOW``. When the clock starts
   predicting, the beats it has already found in the score are judged at
   once, so a clear beat locks within a second or two. It also lets go while
   the music hardly repeats at its tempo (``SUPPORT_MIN``).

A song's listed tempo (afterglow/tempolookup.py, ``set_hint``) replaces the
tempo by ear, octave and all: the audio only fine-tunes it and finds where the
beats fall, two hits lock it and a missed beat costs less. If the audio keeps
naming one other tempo that isn't a relative of it (twice, half, 2:3 or 3:4:
the same beat read differently) and hardly repeats at the listed one, the
listing is dropped and the tempo is found by ear.
"""

from __future__ import annotations

import math

import numpy as np

FPS = 100.0  # onset strength frames a second (audio.OnsetStrength)

# Tempo
HISTORY_S = 8.0  # onset strength this recent counts for the tempo
MIN_HISTORY_S = 2.0  # before this much music, no tempo by ear
TEMPO_EVERY_S = 0.25  # the tempo is estimated again this often
BPM_RANGE = (50.0, 200.0)
TEMPO_STEP = 0.01  # tempo candidates 1 % apart
PRIOR_BPM = 120.0
PRIOR_OCTAVES = 1.0  # the lean toward 120 BPM (sd of a log-Gaussian, in octaves)
HARMONICS = 4  # a period also collects the autocorrelation at 2, 3 and 4 periods
OCTAVE_RATIO = 0.7  # the faster of two octaves is the beat if it repeats at least this
#   much as strongly as the slower one (each with its prior), see choose_octave
OCTAVE_PRIOR = 0.7  # the prior's width there (octaves): narrower, as only octaves compete
OCTAVE_TOLERANCE = 0.02  # how far from an exact period its repeat is looked for
OCTAVE_MEMORY_S = 8.0  # the octave is chosen on the autocorrelation averaged this long
OCTAVE_HOLD = 4  # estimates in a row for another octave before the beat changes octave
SUPPORT_MIN = 0.4  # locked only while the music repeats at the beat (or a relative of it)
# ... and only while it repeats at all: the autocorrelation at the beat, averaged over
# OCTAVE_MEMORY_S. Noise of any loudness reaches about 0.1, the quietest stretches of
# real songs about 0.16.
REPEAT_MIN = 0.14
TICK_MEMORY = 0.05  # how fast the usual tick length follows each tick (a share of the difference)
#   at least this much as strongly as at its strongest tempo
TEMPO_SMOOTH_S = 0.02  # the onset strength is smoothed this much (sd) for the tempo (Ellis)
MEAN_WINDOW_S = 0.16  # onset strength above its mean over this window counts (adaptive threshold)
TEMPO_DRIFT = 0.02  # how far the tempo may wander between estimates (sd, a fraction)
TEMPO_JUMP = 0.01  # the chance of a jump to any tempo at each estimate (a new song, a change)
OBS_FLOOR = 0.05  # no tempo is ever ruled out by one estimate
MIN_ACTIVITY = 1e-4  # quieter onset strength than this is silence: no estimate

# Beat phase (BTrack's values)
ALPHA = 0.9  # cumulative score: the weight of the chain of past beats
TIGHTNESS = 5.0  # how strictly the previous beat must sit one period back

# Lock
HIT_WINDOW = 0.08  # an onset this close to a predicted beat (a fraction of the period) is on it
HIT_CONTRAST = 1.0  # ... if stronger than this times the strongest half a beat before
HIT_FLOOR = 0.5  # ... and at least half the mean onset strength of the last two beats
HIT_TIE = 0.9  # nearly as strong as half a beat before (a fill between beats): neither hit nor miss
LOCK_AT = 0.6  # confidence to lock ...
UNLOCK_BELOW = 0.3  # ... and to let go (hysteresis)
HIT_RISE = 0.3  # confidence += (1 - confidence) * HIT_RISE on a hit (three hits lock)
HINTED_RISE = 0.45  # ... with the song's tempo known (a hint): two hits lock
MISS_KEEP = 0.65  # confidence *= MISS_KEEP on a miss (three misses let go)
HINTED_MISS_KEEP = 0.8  # a missed beat costs less when the tempo is known
PAST_BEATS = 2  # beats already heard that are judged when the clock starts predicting
MIN_GAP_FRACTION = 0.6  # two emitted beats are at least this much of a period apart
KICK_GAP_S = 0.25  # unlocked, detected kicks pass through at most this often

# Hint
HINT_TOLERANCE = 0.04  # the audio may fine-tune a listed tempo this far
HINT_RELATED = (1.0, 2.0, 0.5, 1.5, 2 / 3, 4 / 3, 3 / 4)  # the same beat read differently
HINT_DOUBT = 24  # estimates in a row (6 s) naming one other tempo: drop the listing
DOUBT_RATIO = 0.5  # ... each time with the listed tempo (or a relative) repeating at most
#   this much as strongly as that one

# Section energy
ENERGY_TAU_S = 1.5  # loudness smoothing: a section, not a drum hit
ENERGY_PEAK_DECAY_S = 40.0  # the loudest part so far fades this slowly
ENERGY_MIN_PEAK = 0.01  # quieter than this is never stretched to full
ENERGY_GATE = 1e-4  # below this the song reads as silent


_BPMS = BPM_RANGE[0] * (1 + TEMPO_STEP) ** np.arange(
    int(math.log(BPM_RANGE[1] / BPM_RANGE[0]) / math.log(1 + TEMPO_STEP)) + 1)
_PRIOR = np.exp(-0.5 * (np.log2(_BPMS / PRIOR_BPM) / PRIOR_OCTAVES) ** 2)


def fold_bpm(bpm: float) -> float:
    """`bpm` (finite, > 0) doubled or halved into BPM_RANGE."""
    if not (math.isfinite(bpm) and bpm > 0):
        raise ValueError(f"not a tempo: {bpm!r}")
    while bpm < BPM_RANGE[0]:
        bpm *= 2
    while bpm > BPM_RANGE[1]:
        bpm /= 2
    return bpm


def autocorrelation(odf: np.ndarray, fps: float = FPS) -> np.ndarray | None:
    """The autocorrelation of the onset strength above its local mean, 1 at lag 0 and
    clipped at 0 (an adaptive threshold first, so the peaks count, not the hum)."""
    n = odf.size
    if n < 4:
        return None
    w = max(1, round(MEAN_WINDOW_S * fps))
    x = np.maximum(odf - np.convolve(odf, np.ones(w) / w, mode="same"), 0.0)
    if TEMPO_SMOOTH_S > 0:
        sd = TEMPO_SMOOTH_S * fps
        k = np.exp(-0.5 * (np.arange(-math.ceil(3 * sd), math.ceil(3 * sd) + 1) / sd) ** 2)
        x = np.convolve(x, k / k.sum(), mode="same")
    x -= x.mean()
    spec = np.fft.rfft(x, 1 << (2 * n - 1).bit_length())
    acf = np.fft.irfft(spec * np.conj(spec))[:n]
    if acf[0] <= 0:
        return None
    return np.maximum(acf / acf[0], 0.0)


def periodicity(acf: np.ndarray, fps: float = FPS) -> np.ndarray:
    """How strongly the music repeats at each candidate tempo (``_BPMS``), >= 0.

    A comb: each candidate period collects the autocorrelation at 1 to
    HARMONICS periods (a beat repeats every bar too), which pins the period
    down finer than a frame. Then the prior toward 120 BPM."""
    n = acf.size
    lags = 60.0 * fps / _BPMS
    total, weight = np.zeros(_BPMS.size), np.zeros(_BPMS.size)
    idx = np.arange(n)
    for k in range(1, HARMONICS + 1):
        ok = k * lags < n - 1
        total += np.where(ok, np.interp(k * lags, idx, acf), 0.0) / k
        weight += ok / k
    score = np.where(weight > 0, total / np.maximum(weight, 1e-12), 0.0)
    return score * _PRIOR


def repeat_at(acf: np.ndarray, bpm: float, fps: float = FPS) -> float:
    """How strongly the music repeats every beat of `bpm`: the autocorrelation at
    one period, the best within OCTAVE_TOLERANCE."""
    lag = 60.0 * fps / bpm
    if lag * (1 + OCTAVE_TOLERANCE) >= acf.size - 1:
        return 0.0
    lags = np.linspace(lag * (1 - OCTAVE_TOLERANCE), lag * (1 + OCTAVE_TOLERANCE), 9)
    return float(np.interp(lags, np.arange(acf.size), acf).max())


def repeats(acf: np.ndarray, bpm: float, fps: float = FPS) -> float:
    """``repeat_at`` times the prior (OCTAVE_PRIOR): for choosing between octaves."""
    return repeat_at(acf, bpm, fps) * math.exp(-0.5 * (math.log2(bpm / PRIOR_BPM) / OCTAVE_PRIOR) ** 2)


def choose_octave(acf: np.ndarray, bpm: float, fps: float = FPS) -> float:
    """Which octave of `bpm` is the beat.

    The comb finds the music's grid, but every multiple of a period repeats
    too, so it can't tell the beat from half of it. The beat is the fastest
    octave that repeats nearly as strongly as the next slower one: a song with
    a kick or snare on every beat (Blinding Lights) is fast even if the bar
    repeats more strongly, while one whose half-beats only have hi-hats or
    bass notes in them (most busy mixes) stays at the slower octave."""
    while bpm * 2 <= BPM_RANGE[1] and repeats(acf, bpm * 2, fps) >= OCTAVE_RATIO * repeats(acf, bpm, fps):
        bpm *= 2
    while bpm / 2 >= BPM_RANGE[0] and repeats(acf, bpm, fps) < OCTAVE_RATIO * repeats(acf, bpm / 2, fps):
        bpm /= 2
    return bpm


def _near(bpm: float) -> np.ndarray:
    """The candidates within HINT_TOLERANCE of `bpm`."""
    return np.abs(np.log(_BPMS / bpm)) <= math.log(1 + HINT_TOLERANCE)


def _windows(a: np.ndarray, width: int) -> np.ndarray:
    """Every run of `width` neighbours of the 1-D contiguous `a`, as the rows of a view
    (sliding_window_view's result, without its slow checks: this runs every tick)."""
    step = a.itemsize
    return np.ndarray((a.size - width + 1, width), a.dtype, a, 0, (step, step))


def peaks(scores: np.ndarray) -> np.ndarray:
    """`scores` where they peak (at least their neighbours), 0 elsewhere."""
    out = np.zeros_like(scores)
    padded = np.concatenate(([-np.inf], scores, [-np.inf]))
    top = (scores >= padded[:-2]) & (scores >= padded[2:])
    out[top] = scores[top]
    return out


def strength(scores: np.ndarray, bpm: float) -> float:
    """How strongly the music repeats at `bpm` or a relative of it (HINT_RELATED), from
    ``periodicity`` scores: their best peak within HINT_TOLERANCE of any of those
    tempos (the slope of a peak outside that window doesn't count)."""
    top = peaks(scores)
    return max((float(top[_near(bpm * r)].max(initial=0.0)) for r in HINT_RELATED
                if BPM_RANGE[0] <= bpm * r <= BPM_RANGE[1]), default=0.0)


def related(a: float, b: float) -> bool:
    """Whether tempos `a` and `b` are the same beat read differently (HINT_RELATED)."""
    return any(abs(a / b / r - 1) <= HINT_TOLERANCE for r in HINT_RELATED)


def refine(scores: np.ndarray, k: int) -> float:
    """The tempo at candidate `k`, refined between its neighbours (a parabola on the
    log scale) if it peaks there; then it stays within half a step of `k`."""
    bpm = float(_BPMS[k])
    if 0 < k < scores.size - 1:
        a, b, c = float(scores[k - 1]), float(scores[k]), float(scores[k + 1])
        den = a - 2 * b + c
        if den < 0 and b >= a and b >= c:
            bpm *= (1 + TEMPO_STEP) ** (0.5 * (a - c) / den)
    return bpm


class TempoFilter:
    """The tempo over time: a forward (HMM) filter over the candidate tempos.

    Each estimate's scores are the observation; between estimates a tempo may
    drift by about TEMPO_DRIFT, or jump anywhere with a small chance, so one
    odd estimate doesn't move it but a song that keeps asking for another
    tempo gets it after a few."""

    def __init__(self) -> None:
        sd = math.log(1 + TEMPO_DRIFT) / math.log(1 + TEMPO_STEP)  # in candidates
        half = int(math.ceil(3 * sd))
        kernel = np.exp(-0.5 * (np.arange(-half, half + 1) / sd) ** 2)
        self._kernel = kernel / kernel.sum()
        self.belief: np.ndarray | None = None

    def reset(self) -> None:
        self.belief = None

    def update(self, scores: np.ndarray) -> int | None:
        """The best candidate after this observation, or None with no rhythm in it."""
        top = float(scores.max())
        if top <= 0:
            return None if self.belief is None else int(self.belief.argmax())
        obs = OBS_FLOOR + scores / top
        if self.belief is None:
            belief = obs
        else:
            moved = np.convolve(self.belief, self._kernel, mode="same")
            belief = (moved * (1 - TEMPO_JUMP) + TEMPO_JUMP / moved.size) * obs
        self.belief = belief / belief.sum()
        return int(self.belief.argmax())


class BeatClock:
    """Feed it one tick at a time; it says whether a beat falls in that tick."""

    def __init__(self, fps: float = FPS, delay: float = 0.0) -> None:
        self.fps = fps
        self.delay = delay  # seconds from an onset to its frame (audio.OnsetStrength.delay)
        self.size = int(round(HISTORY_S * fps))
        self._odf = np.zeros(self.size)  # the latest onset strength, newest last
        self._cs = np.zeros(self.size)  # its cumulative score
        self.frames = 0  # onset strength frames so far: the newest is frames - 1
        self._start = 0  # the frame the current song's onset strength starts at (set_hint)
        self.filter = TempoFilter()
        self.period: float | None = None  # the beat period, in frames
        self.next_beat: float | None = None  # the next beat (seconds of audio)
        self.confidence = 0.0
        self.locked = False
        self.now = 0.0
        self.hint: float | None = None  # the song's listed tempo (BPM, folded into range)
        self._hint_bpm: float | None = None  # the BPM it was set from
        self._doubt = 0  # estimates in a row naming one other tempo
        self._doubt_bpm: float | None = None
        self._since_tempo = 0  # frames since the last tempo estimate
        self._octave_votes = 0  # estimates in a row for another octave of the tempo
        self._slow_acf: np.ndarray | None = None  # the autocorrelation averaged (OCTAVE_MEMORY_S)
        self.support = 0.0  # how strongly the music repeats at the beat (SUPPORT_MIN)
        self.repeat = 0.0  # how strongly it repeats at all (REPEAT_MIN)
        self._w1: np.ndarray | None = None  # the cumulative score's weights for this period
        self._w1_period: float | None = None
        self._beat_frame: int | None = None  # the predicted beat (a frame index)
        self._judged = True  # whether that beat has been checked for a hit
        self._predict_at: int | None = None  # the frame at which the next beat is predicted
        self._last_emit = -math.inf
        self._tick: float | None = None  # the usual tick length (s)
        self._used = False  # anything since the last reset

    def reset(self) -> None:
        if self._used:  # the stream resets every tick while there is no device: keep that cheap
            self.__init__(self.fps, self.delay)

    # -- the outside ---------------------------------------------------------
    def set_hint(self, bpm: float | None) -> None:
        """The current song's tempo from a listing (afterglow/tempolookup.py), or None.

        Called every tick; only a change does anything. A new hint is a new
        song: the clock lets go, the old onset strength is dropped, and the
        hinted tempo is used from the next frame on. None (no listing) keeps
        the clock as it is, going on by ear."""
        if bpm == self._hint_bpm:
            return
        self._used = True
        self._hint_bpm = bpm
        if bpm is None or not (math.isfinite(bpm) and bpm > 0):
            self.hint = None
            return
        self.hint = fold_bpm(float(bpm))
        self._odf[:] = 0.0
        self._cs[:] = 0.0
        self._start = self.frames
        self.filter.reset()
        # The listing is trusted until the audio says otherwise (the first estimate).
        self._slow_acf, self.support, self.repeat = None, 1.0, 1.0
        self.locked, self.confidence = False, 0.0
        self.next_beat = self._beat_frame = self._predict_at = None
        self._judged = True
        self._doubt, self._doubt_bpm = 0, None
        self._set_period(60.0 * self.fps / self.hint)

    @property
    def tempo(self) -> float | None:
        """Beats per minute while locked, else None."""
        return 60.0 * self.fps / self.period if self.locked and self.period else None

    def until_next(self) -> float | None:
        """Seconds from the end of the last tick to the next beat, while locked."""
        if not self.locked or self.next_beat is None:
            return None
        return max(0.0, self.next_beat - self.now)

    def update(self, t_end: float, dt: float, onset: bool, flux: np.ndarray | list[float] = ()) -> bool:
        """One tick of audio ending at `t_end` (seconds), `dt` long.

        `onset`: the beat detector heard a kick in it. `flux`: the onset
        strength frames this tick completed. Returns whether a beat is sent
        for this tick."""
        self._used = True
        self.now = t_end
        new = np.asarray(flux, dtype=np.float64)
        if new.size:
            if not np.isfinite(new).all():  # a glitch must not poison the history for good
                new = np.nan_to_num(new, nan=0.0, posinf=0.0, neginf=0.0)
            self._push(new)
        # The next tick is due about one usual tick from now (a catch-up tick after
        # a stall is longer, the one after it is not).
        usual = dt if self._tick is None else min(dt, self._tick)
        self._tick = dt if self._tick is None else self._tick + (dt - self._tick) * TICK_MEMORY
        emit = False
        if self.next_beat is not None and self.period is not None:
            # A predicted beat up to the middle of the next tick is due now:
            # this tick is closer to it than the next one will be.
            while self.next_beat <= t_end + usual / 2:
                if self.locked and self.next_beat - self._last_emit >= MIN_GAP_FRACTION * self.period / self.fps:
                    emit = True
                    self._last_emit = self.next_beat
                # Until the next prediction: one period on.
                self.next_beat += self.period / self.fps
        if not self.locked and onset and t_end - dt / 2 - self._last_emit >= KICK_GAP_S:
            emit = True
            self._last_emit = t_end - dt / 2
        return emit

    # -- inside --------------------------------------------------------------
    def _time(self, frame: float) -> float:
        """Seconds of audio of an onset that peaks at `frame`."""
        return (frame + 1) / self.fps - self.delay

    def _push(self, new: np.ndarray) -> None:
        k = min(new.size, self.size)  # more than the history holds: only the newest are kept
        self._odf[:-k] = self._odf[k:]
        self._odf[-k:] = new[-k:]
        self._cs[:-k] = self._cs[k:]
        self._cs[-k:] = 0.0
        self.frames += new.size  # but all of them count, or the clock would run behind
        if self.period is not None:
            self._score(k)
        self._since_tempo += k
        if self._since_tempo >= TEMPO_EVERY_S * self.fps:
            self._since_tempo = 0
            self._estimate_tempo()
        if self.period is not None:
            if self._predict_at is None:
                if (self.frames - self._start >= 2 * self.period
                        and self._odf[-int(2 * self.period):].mean() > MIN_ACTIVITY):
                    self._predict()
            elif self.frames >= self._predict_at:
                self._predict()

    def _set_period(self, period: float) -> None:
        first = self.period is None
        self.period = period
        if first:
            # The score of the onset strength heard before there was a tempo.
            self._cs[:] = 0.0
            self._score(self.size)

    def _weights(self) -> tuple[np.ndarray, int, int]:
        """BTrack's past window: weights for lags from 2 periods down to half a period."""
        assert self.period is not None
        p = self.period
        lo, hi = max(1, round(p / 2)), round(2 * p)
        if self._w1 is None or self._w1_period != p:
            lags = np.arange(hi, lo - 1, -1, dtype=np.float64)
            self._w1 = np.exp(-0.5 * (TIGHTNESS * np.log(lags / p)) ** 2)
            self._w1_period = p
        return self._w1, lo, hi

    def _score(self, k: int) -> None:
        """The cumulative score of the newest `k` frames."""
        w1, lo, hi = self._weights()
        n = self.size
        start = n - k
        while start < n:
            stop = min(n, start + lo)  # each frame looks back at least lo: a chunk this long at once
            first = start - hi
            if first < 0:
                # Too early in the buffer for a full window: these frames keep their onset strength.
                self._cs[start:stop] = (1 - ALPHA) * self._odf[start:stop]
            else:
                windows = _windows(self._cs[first:stop - lo], hi - lo + 1)
                self._cs[start:stop] = (1 - ALPHA) * self._odf[start:stop] + ALPHA * (windows * w1).max(axis=1)
            start = stop

    def _predict(self) -> None:
        """Half a beat after a beat: judge it, then predict the next one (BTrack's predictBeat)."""
        assert self.period is not None
        p = self.period
        if self._beat_frame is not None and not self._judged:
            self._judge(self._beat_frame)
        elif self._beat_frame is None:
            self._judge_past()
        w1, lo, hi = self._weights()
        newest = self.frames - 1
        expected = self._beat_frame + p if self._beat_frame is not None else newest + p / 2
        while expected <= newest:
            expected += p
        ahead = expected - newest  # frames from the newest to the expected beat
        length = int(math.ceil(ahead + p / 2))
        future = np.concatenate((self._cs[-hi:], np.zeros(length)))
        base = hi  # future[base] is the frame after the newest
        i = 0
        while i < length:
            stop = min(length, i + lo)
            windows = _windows(future[base + i - hi:base + stop - lo], hi - lo + 1)
            future[base + i:base + stop] = ALPHA * (windows * w1).max(axis=1)
            i = stop
        offsets = np.arange(1, length + 1, dtype=np.float64)
        weighted = future[base:] * np.exp(-0.5 * ((offsets - ahead) / (p / 2)) ** 2)
        if weighted.max() > 0:
            beat = newest + 1 + int(weighted.argmax())
        else:
            beat = int(round(newest + ahead))  # nothing to go on: keep the grid
        self._beat_frame = beat
        self._judged = False
        self.next_beat = self._time(beat)
        self._predict_at = beat + max(1, round(p / 2))

    def _judge_past(self) -> None:
        """Before the first prediction: judge the last PAST_BEATS beats the score has
        already found (Ellis's backtracking from its latest peak), so a clear beat
        locks without waiting for beats to come."""
        assert self.period is not None
        p = self.period
        w1, lo, hi = self._weights()
        last = self.size - 1 - max(1, round(HIT_WINDOW * p))  # the newest frame with its window heard
        first = max(0, last - int(round(p)))
        beat = first + int(self._cs[first:last + 1].argmax())
        found: list[int] = []
        while len(found) < PAST_BEATS and beat - hi >= 0:
            found.append(beat)
            beat = beat - hi + int((self._cs[beat - hi:beat - lo + 1] * w1).argmax())
        offset = self.frames - self.size  # buffer index -> frame
        for beat in reversed(found):
            self._judge(beat + offset)

    def _judge(self, beat: int) -> None:
        """Did the music have an onset on predicted beat `beat`? Moves the confidence."""
        assert self.period is not None
        self._judged = True
        p = self.period
        i = beat - (self.frames - self.size)  # its index in the buffer
        w = max(1, round(HIT_WINDOW * p))
        j = i - round(p / 2)
        if j - w < 0 or i + w >= self.size:
            return
        on = float(self._odf[i - w:i + w + 1].max())
        off = float(self._odf[j - w:j + w + 1].max())
        mean = float(self._odf[max(0, i - int(2 * p)):i + w + 1].mean())
        heard = on > MIN_ACTIVITY and on >= HIT_FLOOR * mean
        hit = heard and on > HIT_CONTRAST * off
        if heard and not hit and on >= HIT_TIE * off:
            return  # as strong as the hit between the beats: says nothing either way
        if hit:
            self.confidence += (1.0 - self.confidence) * (HINTED_RISE if self.hint else HIT_RISE)
            if self.confidence >= LOCK_AT and self.support >= SUPPORT_MIN and self.repeat >= REPEAT_MIN:
                self.locked = True
        else:
            self.confidence *= HINTED_MISS_KEEP if self.hint else MISS_KEEP
            if self.confidence < UNLOCK_BELOW:
                self.locked = False

    def _estimate_tempo(self) -> None:
        heard = min(self.frames - self._start, self.size)
        if heard < MIN_HISTORY_S * self.fps:
            return
        odf = self._odf[-heard:]
        if odf.mean() <= MIN_ACTIVITY:
            return
        acf = autocorrelation(odf, self.fps)
        if acf is None:
            return
        scores = periodicity(acf, self.fps)
        k = self.filter.update(scores)
        if k is None:
            return
        if self._slow_acf is None or self._slow_acf.size != acf.size:
            self._slow_acf = acf.copy()
        else:
            self._slow_acf += (acf - self._slow_acf) * (1 - math.exp(-TEMPO_EVERY_S / OCTAVE_MEMORY_S))
        by_ear = choose_octave(self._slow_acf, refine(scores, k) if scores[k] > 0 else float(_BPMS[k]), self.fps)
        if self.hint is not None:
            self._check_hint(by_ear, scores)
        if self.hint is not None:
            # The listed tempo, fine-tuned to the audio's peak near it (if it has one).
            local = np.where(_near(self.hint), peaks(scores), 0.0)
            j = int(local.argmax())
            bpm = refine(scores, j) if local[j] > 0 else self.hint
            bpm = min(max(bpm, self.hint / (1 + HINT_TOLERANCE)), self.hint * (1 + HINT_TOLERANCE))
        else:
            bpm = self._hold_octave(by_ear)
        bpm = min(max(bpm, BPM_RANGE[0]), BPM_RANGE[1])
        self._set_period(60.0 * self.fps / bpm)
        # A listed tempo's grid may not be what plays (a beat switch, a wrong
        # listing): no lock while the music hardly repeats at it. And noise
        # (hiss, applause, rain) has a best tempo too: no lock while nothing
        # repeats much at all.
        best = float(scores.max())
        self.support = strength(scores, bpm) / best if best > 0 else 0.0
        # (Every beat, or every other one: a ballad's kicks on 1 and 3.)
        self.repeat = max(repeat_at(self._slow_acf, bpm, self.fps), repeat_at(self._slow_acf, bpm / 2, self.fps))
        if self.support < SUPPORT_MIN or self.repeat < REPEAT_MIN:
            self.locked = False

    def _hold_octave(self, bpm: float) -> float:
        """`bpm`, but kept in the current tempo's octave until it has asked for
        another one OCTAVE_HOLD times in a row (so a borderline song doesn't flip)."""
        if self.period is None:
            return bpm
        current = 60.0 * self.fps / self.period
        octave = round(math.log2(bpm / current))
        if octave == 0 or abs(bpm / current / 2.0 ** octave - 1) > HINT_TOLERANCE:
            self._octave_votes = 0
            return bpm
        self._octave_votes += 1
        if self._octave_votes >= OCTAVE_HOLD:
            self._octave_votes = 0
            return bpm
        return bpm / 2.0 ** octave

    def _check_hint(self, by_ear: float, scores: np.ndarray) -> None:
        """Drop the listed tempo if the audio keeps naming one other, unrelated
        tempo and hardly repeats at the listed one or its relatives."""
        assert self.hint is not None
        if related(by_ear, self.hint) or strength(scores, self.hint) >= DOUBT_RATIO * float(scores.max()):
            self._doubt, self._doubt_bpm = 0, None
            return
        same = self._doubt_bpm is not None and abs(by_ear / self._doubt_bpm - 1) <= HINT_TOLERANCE
        self._doubt = self._doubt + 1 if same else 1
        self._doubt_bpm = by_ear
        if self._doubt >= HINT_DOUBT:
            self.hint, self._doubt, self._doubt_bpm = None, 0, None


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
