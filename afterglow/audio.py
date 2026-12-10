"""System audio level, beat detection and spectrum from WASAPI loopback.

Produces ``{"v": 1, "type": "audio", "level": 0..1, "beat": bool,
"spectrum": [0..1] * 24, "tempo": bpm | null, "next_beat_ms": ms | null,
"energy": 0..1}`` at about 30 Hz (README: "audio"). ``beat``, ``tempo`` and
``next_beat_ms`` come from the beat clock (afterglow/rhythm.py), which the
screens and the lights share. The server
(``server.AudioPump``) runs ``audio_stream()`` while at least one client is
connected.

Layout:
- ``LevelMeter`` / ``BeatDetector`` / ``SpectrumBands`` / ``Analyzer``: pure
  signal analysis on numpy sample arrays. No audio device needed (the tests use
  these directly).
- ``LoopbackCapture``: a background thread recording the default output
  device's loopback. Follows the default device when it changes and survives
  it disappearing (``read()`` returns None while there is no device).
- ``audio_stream()``: the async generator that ticks at ``fps`` and yields
  messages. While no device is available it keeps yielding level 0.

Capture library: ``soundcard`` rather than ``pyaudiowpatch``.
- Following the default device: ``soundcard.default_speaker()`` asks Windows'
  device enumerator fresh on every call, so noticing a change is a cheap poll.
  PyAudioWPatch (PortAudio) snapshots the device list at ``PyAudio()`` init;
  seeing a new default means terminating PortAudio, which kills open streams.
- Silence: WASAPI loopback delivers no packets while nothing plays. soundcard
  turns that gap into zeros; a PortAudio stream simply stalls.
- It is pure Python over cffi with numpy arrays out, and it raises a plain
  RuntimeError when the device is invalidated, which we catch and retry.
soundcard is imported lazily inside the capture thread, so importing this
module never touches audio hardware (and works on machines without any).
"""

from __future__ import annotations

import asyncio
import collections
import logging
import math
import os
import threading
import time
from typing import Any, AsyncIterator, Callable, Protocol

# numpy's OpenBLAS pre-allocates about 32 MB of private memory per CPU thread
# when it is imported (380 MB on a 12-thread PC). Nothing here uses BLAS (only
# FFT, mean and square), so one thread is enough. Must be set before numpy is
# first imported in this process; an explicit setting by the user wins.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS"):
    os.environ.setdefault(_var, "1")

import numpy as np  # noqa: E402

from afterglow.platform.base import AudioUnavailable, NoAudio
from afterglow.protocol import audio_msg
from afterglow.rhythm import BeatClock, SectionEnergy

log = logging.getLogger(__name__)

SAMPLE_RATE = 48_000
FPS = 30

# Level
ATTACK_S = 0.025  # envelope rise time constant
RELEASE_S = 0.25  # envelope fall time constant
PEAK_DECAY_S = 8.0  # adaptive peak falls by 1/e in this time
MIN_PEAK = 0.02  # ~ -34 dBFS: quieter than this is not stretched to full scale
NOISE_GATE = 1e-4  # envelope below this reads as 0

# Beat
BEAT_LOW_HZ = 40.0
BEAT_HIGH_HZ = 150.0
BEAT_MIN_GAP_S = 0.25
BEAT_HISTORY_S = 1.5  # window for the adaptive threshold
BEAT_STD_K = 1.0  # threshold = median + K * std of recent flux
BEAT_MIN_FLUX = 0.08  # absolute floor so noise never triggers
LOG_GAIN = 100.0  # log compression of magnitudes (makes flux volume-tolerant)

# Spectrum
SPECTRUM_BANDS = 24
SPECTRUM_N = 2048  # FFT size: the most recent ~43 ms at 48 kHz
SPECTRUM_LOW_HZ = 40.0
SPECTRUM_HIGH_HZ = 16_000.0
SPECTRUM_RANGE_DB = 30.0  # a band this far below its own recent peak reads 0
SPECTRUM_FLOOR_DB = -60.0  # quieter than this is silence, not a band
SPECTRUM_REF_DECAY_DB_S = 8.0  # a band's peak falls this fast
SPECTRUM_TILT_DB_PER_OCT = 1.5  # per octave away from 1 kHz (see SpectrumBands)
SPECTRUM_TILT_LIMIT_DB = 6.0
SPECTRUM_RISE_S = 0.03  # fast rise, so a hit shows at once
SPECTRUM_FALL_S = 0.20  # slower fall, so the bars bounce instead of flickering
SPECTRUM_SILENCE = 0.005  # below this a band reads exactly 0 (as NOISE_GATE)
SILENT_SPECTRUM = (0.0,) * SPECTRUM_BANDS  # silence, no device, paused
SILENT_RHYTHM: dict[str, Any] = {"tempo": None, "next_beat_ms": None, "energy": 0.0}

# Capture
DEVICE_CHECK_S = 2.0  # how often to look for a new default output device
RETRY_S = 2.0  # wait between attempts when no device is usable
MAX_BUFFER_S = 1.0  # captured audio kept if nobody reads it
MAX_BLOCK_S = 0.25  # most audio analysed in one tick (after a stall)
IDLE_POLL_S = 0.25  # how often a paused stream checks whether it should resume


def to_mono(samples: np.ndarray) -> np.ndarray:
    """Float32 mono from a (frames,) or (frames, channels) array."""
    x = np.asarray(samples, dtype=np.float32)
    if x.ndim == 2:
        x = x.mean(axis=1) if x.shape[1] > 1 else x[:, 0]
    return x.reshape(-1)


def _coef(dt: float, tau: float) -> float:
    return 1.0 - math.exp(-dt / tau)


class LevelMeter:
    """RMS with attack/release smoothing and adaptive peak normalization."""

    def __init__(self) -> None:
        self.env = 0.0
        self.peak = MIN_PEAK
        self.level = 0.0

    def reset(self) -> None:
        self.__init__()

    def process(self, mono: np.ndarray, dt: float) -> float:
        if mono.size == 0 or dt <= 0:
            return self.level
        rms = float(np.sqrt(np.mean(np.square(mono, dtype=np.float64))))
        tau = ATTACK_S if rms > self.env else RELEASE_S
        self.env += (rms - self.env) * _coef(dt, tau)
        if self.env > self.peak:
            self.peak = self.env
        else:
            self.peak = max(MIN_PEAK, self.peak * math.exp(-dt / PEAK_DECAY_S))
        self.level = 0.0 if self.env < NOISE_GATE else min(1.0, self.env / self.peak)
        return self.level


class BeatDetector:
    """Low-end (40-150 Hz) onset detection by spectral flux.

    Each call looks at the most recent ~43 ms of audio, compares the
    log-compressed low-band spectrum with the previous call's, and sums the
    increases (the flux). A beat is a flux above an adaptive threshold
    (median + K * std of the last 1.5 s, never below an absolute floor),
    at least 250 ms after the previous beat. Time is counted in samples, so
    results do not depend on wall-clock jitter.
    """

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        n = 1 << max(8, math.ceil(math.log2(sample_rate * 0.043)))  # 2048 @ 48 kHz
        self.n = n
        self._ring = np.zeros(n, dtype=np.float32)
        self._window = np.hanning(n).astype(np.float32)
        self._scale = 2.0 / float(self._window.sum())  # |X| -> sine amplitude
        freqs = np.fft.rfftfreq(n, 1.0 / sample_rate)
        band = np.nonzero((freqs >= BEAT_LOW_HZ) & (freqs <= BEAT_HIGH_HZ))[0]
        self._lo, self._hi = int(band[0]), int(band[-1]) + 1
        self._prev: np.ndarray | None = None
        self._history: collections.deque[float] = collections.deque()
        self._history_len = 45
        self._samples = 0  # total samples seen
        self._last_beat = -(10**12)
        self.flux = 0.0

    def reset(self) -> None:
        self.__init__(self.sample_rate)

    def _push(self, mono: np.ndarray) -> None:
        k = mono.size
        if k >= self.n:
            self._ring[:] = mono[-self.n :]
        else:
            self._ring[:-k] = self._ring[k:]
            self._ring[-k:] = mono

    def process(self, mono: np.ndarray) -> bool:
        if mono.size == 0:
            return False
        self._push(mono)
        self._samples += mono.size
        spec = np.abs(np.fft.rfft(self._ring * self._window)[self._lo : self._hi])
        spec = np.log1p(LOG_GAIN * self._scale * spec)
        if self._prev is None:
            flux = float(spec.mean())
        else:
            flux = float(np.maximum(spec - self._prev, 0.0).mean())
        self._prev = spec
        self.flux = flux

        if self._history:
            hist = np.fromiter(self._history, dtype=np.float64)
            threshold = float(np.median(hist) + BEAT_STD_K * hist.std())
        else:
            threshold = 0.0
        # The history spans BEAT_HISTORY_S at the caller's tick rate.
        frame_s = mono.size / self.sample_rate
        self._history_len = max(8, round(BEAT_HISTORY_S / max(frame_s, 1e-3)))
        self._history.append(flux)
        while len(self._history) > self._history_len:
            self._history.popleft()

        gap = (self._samples - self._last_beat) / self.sample_rate
        if flux > max(threshold, BEAT_MIN_FLUX) and gap >= BEAT_MIN_GAP_S:
            self._last_beat = self._samples
            return True
        return False


class SpectrumBands:
    """How much of the most recent ~43 ms sits in each of 24 log-spaced bands.

    40 Hz to 16 kHz, lowest first, each 0..1, for the views' level meters (the
    Eclipse cover screen draws one bar per band). Per tick:

    - The last ``SPECTRUM_N`` samples get one Hann-windowed FFT. Each band's
      bins are averaged into one magnitude, the averages are turned into dB and
      the band's own adaptive peak is followed (it jumps up at once, then
      ``SPECTRUM_REF_DECAY_DB_S`` a second, like LevelMeter's ``peak``). The
      level is where the band sits in the ``SPECTRUM_RANGE_DB`` below that
      peak, so a quiet song fills the meter as much as a loud one; below
      ``SPECTRUM_FLOOR_DB`` it is silence and reads 0.
    - A light upper tilt (``SPECTRUM_TILT_DB_PER_OCT``) lifts the treble, whose
      bands would otherwise sit near 0 in most music.
    - Each band is smoothed with a fast rise and a slower fall, so the bars
      bounce with the music instead of flickering at the frame rate.

    Arrays are allocated once: a tick allocates nothing but numpy's FFT output.
    """

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.n = SPECTRUM_N
        self._ring = np.zeros(self.n, dtype=np.float32)
        self._frame = np.zeros(self.n, dtype=np.float32)  # windowed copy, reused
        self._window = np.hanning(self.n).astype(np.float32)
        self._scale = 2.0 / float(self._window.sum())  # |X| -> sine amplitude
        freqs = np.fft.rfftfreq(self.n, 1.0 / sample_rate)
        edge = np.geomspace(SPECTRUM_LOW_HZ, min(SPECTRUM_HIGH_HZ, sample_rate / 2), SPECTRUM_BANDS + 1)
        # One bin range per band, each at least one bin wide: the lowest bands
        # are narrower than the ~23 Hz between bins, so they borrow the next one.
        starts = np.searchsorted(freqs, edge[:-1]).astype(np.intp)
        starts[0] = max(1, int(starts[0]))  # skip DC
        for i in range(1, SPECTRUM_BANDS):
            starts[i] = max(starts[i], starts[i - 1] + 1)
        stops = np.empty_like(starts)
        stops[:-1] = starts[1:]
        stops[-1] = max(int(starts[-1]) + 1, int(np.searchsorted(freqs, edge[-1])))
        self._starts, self._stops = starts, np.minimum(stops, freqs.size)
        self._counts = (self._stops - self._starts).astype(np.float64)
        centres = np.maximum(freqs[self._starts], 1.0)
        self._tilt = np.clip(SPECTRUM_TILT_DB_PER_OCT * np.log2(centres / 1000.0),
                             -SPECTRUM_TILT_LIMIT_DB, SPECTRUM_TILT_LIMIT_DB)
        self._mag = np.zeros(freqs.size, dtype=np.float64)
        self._sums = np.zeros(SPECTRUM_BANDS, dtype=np.float64)
        self._db = np.zeros(SPECTRUM_BANDS, dtype=np.float64)
        self._ref = np.full(SPECTRUM_BANDS, SPECTRUM_FLOOR_DB, dtype=np.float64)
        self._vals: list[float] = [0.0] * SPECTRUM_BANDS

    def reset(self) -> None:
        self.__init__(self.sample_rate)

    def _push(self, mono: np.ndarray) -> None:
        k = mono.size
        if k >= self.n:
            self._ring[:] = mono[-self.n :]
        else:
            self._ring[:-k] = self._ring[k:]
            self._ring[-k:] = mono

    def process(self, mono: np.ndarray, dt: float) -> list[float]:
        if mono.size == 0 or dt <= 0:
            return self._vals
        self._push(mono)
        np.multiply(self._ring, self._window, out=self._frame)
        np.abs(np.fft.rfft(self._frame), out=self._mag)
        self._mag *= self._scale
        # reduceat runs the last band to the end of the array: stop it at 16 kHz
        np.add.reduceat(self._mag[: self._stops[-1]], self._starts, out=self._sums)
        np.divide(self._sums, self._counts, out=self._db)
        np.maximum(self._db, 1e-12, out=self._db)
        np.log10(self._db, out=self._db)
        self._db *= 20.0
        self._db += self._tilt
        ref, vals = self._ref, self._vals
        fall = SPECTRUM_REF_DECAY_DB_S * dt
        rise_coef, fall_coef = _coef(dt, SPECTRUM_RISE_S), _coef(dt, SPECTRUM_FALL_S)
        for i in range(SPECTRUM_BANDS):
            db = float(self._db[i])
            peak = db if db > ref[i] else max(SPECTRUM_FLOOR_DB, ref[i] - fall)
            ref[i] = peak
            target = 0.0 if db < SPECTRUM_FLOOR_DB else 1.0 + (db - peak) / SPECTRUM_RANGE_DB
            target = min(1.0, max(0.0, target))
            v = vals[i] + (target - vals[i]) * (rise_coef if target > vals[i] else fall_coef)
            vals[i] = 0.0 if v < SPECTRUM_SILENCE else v
        return vals


class Analyzer:
    """Level + beat + spectrum for one tick's worth of new samples.

    ``process`` returns the detected kick as the beat. ``frame`` runs the same
    analysis and passes the kicks through the beat clock: the fields of one
    ``audio`` message, as the stream sends them."""

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.level = LevelMeter()
        self.beat = BeatDetector(sample_rate)
        self.spectrum = SpectrumBands(sample_rate)
        self.clock = BeatClock()
        self.energy = SectionEnergy()
        self.seconds = 0.0  # audio analysed so far: the beat clock's time

    def reset(self) -> None:
        self.level.reset()
        self.beat.reset()
        self.spectrum.reset()
        self.clock.reset()
        self.energy.reset()
        self.seconds = 0.0

    def process(self, samples: np.ndarray) -> tuple[float, bool, list[float]]:
        mono = to_mono(samples)
        dt = mono.size / self.sample_rate
        self.seconds += dt
        return (self.level.process(mono, dt), self.beat.process(mono),
                self.spectrum.process(mono, dt))

    def frame(self, samples: np.ndarray) -> dict[str, Any]:
        """level, beat (from the beat clock), spectrum, tempo, next_beat_ms, energy."""
        level, onset, spectrum = self.process(samples)
        dt = samples.shape[0] / self.sample_rate
        beat = self.clock.update(self.seconds, dt, onset)
        energy = self.energy.update(self.level.env, dt)
        until = self.clock.until_next()
        tempo = self.clock.tempo
        return {"level": level, "beat": beat, "spectrum": spectrum,
                "tempo": None if tempo is None else round(tempo, 1),
                "next_beat_ms": None if until is None else round(until * 1000),
                "energy": energy}


# -- capture -----------------------------------------------------------------
class Source(Protocol):
    sample_rate: int

    def start(self) -> None: ...
    def stop(self) -> None: ...
    def read(self) -> np.ndarray | None:
        """Mono samples captured since the last read (empty = silence);
        None if there is no device."""
        ...


def __getattr__(name: str) -> Any:
    # The Windows loopback capture moved to afterglow/platform/windows/audio.py;
    # these names keep resolving here (lazily: that module imports this one).
    if name in ("LoopbackCapture", "_com_init"):
        from .platform.windows import audio as _win

        return getattr(_win, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def _default_source() -> Source:
    from . import platform as _platform

    return _platform.create_audio_source()


# -- stream ------------------------------------------------------------------
async def audio_stream(fps: float = FPS, source: Source | None = None,
                       active: Callable[[], bool] | None = None,
                       tempo_hint: Callable[[], float | None] | None = None) -> AsyncIterator[dict[str, Any]]:
    """Yield audio messages at ``fps`` until the consumer stops iterating.

    ``tempo_hint`` (optional) gives the current song's listed tempo in BPM, or
    None (afterglow/tempolookup.py); it is asked every tick and passed to the
    beat clock (rhythm.BeatClock.set_hint).

    ``active`` (optional) says whether anything needs audio right now. While
    it returns False the capture is released and no analysis runs: one final
    level-0 message is yielded when pausing, then nothing until it returns
    True again (it is polled every ``IDLE_POLL_S``). Without it, always on."""
    src: Source = source if source is not None else _default_source()
    if source is None and isinstance(src, NoAudio):  # this platform can't capture system audio
        raise AudioUnavailable("no system audio capture on this platform")
    analyzer = Analyzer(src.sample_rate)
    max_block = int(src.sample_rate * MAX_BLOCK_S)
    period = 1.0 / fps
    silence = np.zeros(max(1, round(src.sample_rate * period)), dtype=np.float32)
    loop = asyncio.get_running_loop()
    running = False
    try:
        next_t = loop.time()
        while True:
            if active is not None and not active():
                if running:
                    src.stop()
                    running = False
                    analyzer.reset()
                    yield audio_msg(0.0, False, SILENT_SPECTRUM, **SILENT_RHYTHM)
                await asyncio.sleep(IDLE_POLL_S)
                next_t = loop.time()
                continue
            if not running:
                src.start()
                running = True
                next_t = loop.time()
            next_t += period
            delay = next_t - loop.time()
            if delay < -period:  # fell far behind (sleep/suspend): resync
                next_t = loop.time()
                delay = 0.0
            await asyncio.sleep(max(0.0, delay))
            block = src.read()
            if block is None:  # no device: level 0, start fresh when it returns
                analyzer.reset()
                yield audio_msg(0.0, False, SILENT_SPECTRUM, **SILENT_RHYTHM)
                continue
            if block.size == 0:  # device present but sending nothing: silence
                block = silence
            elif block.size > max_block:
                block = block[-max_block:]
            if tempo_hint is not None:
                try:
                    analyzer.clock.set_hint(tempo_hint())
                except Exception:  # a hint is a nicety: never stop the audio for it
                    log.exception("tempo hint failed")
            frame = analyzer.frame(block)
            yield audio_msg(frame.pop("level"), frame.pop("beat"), frame.pop("spectrum"), **frame)
    finally:
        src.stop()


# -- demo --------------------------------------------------------------------
async def _demo(seconds: float | None) -> None:
    width = 40
    start_wall, start_cpu = time.monotonic(), time.process_time()
    try:
        async for msg in audio_stream():
            n = round(msg["level"] * width)
            bar = "#" * n + " " * (width - n)
            if msg["beat"]:
                print(f"\r[{bar}] {msg['level']:.2f}  BEAT", flush=True)
            else:
                print(f"\r[{bar}] {msg['level']:.2f}      ", end="", flush=True)
            if seconds is not None and time.monotonic() - start_wall >= seconds:
                break
    finally:
        wall = time.monotonic() - start_wall
        cpu = time.process_time() - start_cpu
        if wall > 0:
            import os

            pct = 100 * cpu / wall
            print(f"\nCPU: {pct:.1f}% of one core, {pct / (os.cpu_count() or 1):.2f}% of the machine")


def main(argv: list[str] | None = None) -> None:
    import sys

    args = sys.argv[1:] if argv is None else argv
    seconds = float(args[0]) if args else None
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    print("Level bar and BEAT markers from system audio. Ctrl+C to stop.")
    try:
        asyncio.run(_demo(seconds))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
