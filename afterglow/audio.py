"""System audio level and beat detection from WASAPI loopback.

Produces ``{"v": 1, "type": "audio", "level": 0..1, "beat": bool}`` at about
30 Hz (README: "audio"). The server (``server.AudioPump``) runs
``audio_stream()`` while at least one client is connected.

Layout:
- ``LevelMeter`` / ``BeatDetector`` / ``Analyzer``: pure signal analysis on
  numpy sample arrays. No audio device needed (the tests use these directly).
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

from afterglow.protocol import audio_msg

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


class Analyzer:
    """Level + beat for one tick's worth of new samples."""

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.level = LevelMeter()
        self.beat = BeatDetector(sample_rate)

    def reset(self) -> None:
        self.level.reset()
        self.beat.reset()

    def process(self, samples: np.ndarray) -> tuple[float, bool]:
        mono = to_mono(samples)
        dt = mono.size / self.sample_rate
        return self.level.process(mono, dt), self.beat.process(mono)


# -- capture -----------------------------------------------------------------
class Source(Protocol):
    sample_rate: int

    def start(self) -> None: ...
    def stop(self) -> None: ...
    def read(self) -> np.ndarray | None:
        """Mono samples captured since the last read (empty = silence);
        None if there is no device."""
        ...


class LoopbackCapture:
    """Records the default output device's loopback on a daemon thread."""

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.device_name: str | None = None
        self._lock = threading.Lock()
        self._chunks: collections.deque[np.ndarray] = collections.deque()
        self._buffered = 0
        self._available = False
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._stop.clear()  # also revives a thread that stop() has not yet ended
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run, name="afterglow-audio", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        # Signal only: this runs on the event loop. The thread is a daemon and
        # exits by itself; start() restarts it if it is still alive.
        self._stop.set()

    def read(self) -> np.ndarray | None:
        with self._lock:
            if not self._available:
                self._chunks.clear()
                self._buffered = 0
                return None
            if not self._chunks:
                return np.zeros(0, dtype=np.float32)
            out = np.concatenate(self._chunks)
            self._chunks.clear()
            self._buffered = 0
        return out

    def _push(self, mono: np.ndarray) -> None:
        if mono.size == 0:
            return
        cap = int(self.sample_rate * MAX_BUFFER_S)
        with self._lock:
            self._chunks.append(mono)
            self._buffered += mono.size
            while self._buffered > cap and len(self._chunks) > 1:
                self._buffered -= self._chunks.popleft().size

    def _set_available(self, ok: bool) -> None:
        with self._lock:
            self._available = ok
            if not ok:
                self._chunks.clear()
                self._buffered = 0

    def _run(self) -> None:
        sc = None
        failed_once = False
        while not self._stop.is_set():
            try:
                if sc is None:
                    import warnings

                    # Lazy: never at module import. soundcard's own import
                    # initialises COM and treats "already initialised" as an
                    # error, so it must come before _com_init().
                    import soundcard as sc

                    warnings.filterwarnings("ignore", category=sc.SoundcardRuntimeWarning)
                    _com_init()  # in case soundcard was first imported elsewhere
                self._capture_default(sc)
                failed_once = False
            except Exception as e:  # device gone, none present, driver error...
                self._set_available(False)
                if not failed_once:
                    log.info("audio capture unavailable (%s); retrying quietly", e)
                    failed_once = True
                else:
                    log.debug("audio capture retry failed: %s", e)
                self._stop.wait(RETRY_S)
        self._set_available(False)

    def _capture_default(self, sc: Any) -> None:
        speaker = sc.default_speaker()
        mic = sc.get_microphone(speaker.id, include_loopback=True)
        # blocksize sets the WASAPI buffer: 200 ms of headroom between reads.
        with mic.recorder(samplerate=self.sample_rate, channels=1, blocksize=self.sample_rate // 5) as rec:
            self.device_name = speaker.name
            log.info("audio capture: %s", speaker.name)
            self._set_available(True)
            # soundcard's record() busy-polls (sub-millisecond sleeps) while no
            # packet is ready, which costs ~1.5% of a core in silence. Asking
            # for the pending packet size first lets us read only what is
            # already there. Silence (no packets) shows up as empty reads,
            # which audio_stream() treats as zeros. Private API, so fall back
            # to plain record() if a future soundcard drops it.
            pending = getattr(rec, "_capture_available_frames", None)
            next_check = time.monotonic() + DEVICE_CHECK_S
            while not self._stop.is_set():
                time.sleep(0.010)  # WASAPI packets come every ~10 ms
                if pending is None:
                    self._push(to_mono(rec.record(numframes=None)))
                else:
                    while pending() > 0:
                        self._push(to_mono(rec.record(numframes=None)))
                now = time.monotonic()
                if now >= next_check:
                    next_check = now + DEVICE_CHECK_S
                    if sc.default_speaker().id != speaker.id:
                        log.info("default output device changed")
                        return
        self._set_available(False)


def _com_init() -> None:
    """Put this thread in COM's multithreaded apartment (WASAPI needs COM)."""
    try:
        import ctypes

        ctypes.windll.ole32.CoInitializeEx(None, 0)  # type: ignore[attr-defined]
    except Exception:
        pass


# -- stream ------------------------------------------------------------------
async def audio_stream(fps: float = FPS, source: Source | None = None,
                       active: Callable[[], bool] | None = None) -> AsyncIterator[dict[str, Any]]:
    """Yield audio messages at ``fps`` until the consumer stops iterating.

    ``active`` (optional) says whether anything needs audio right now. While
    it returns False the capture is released and no analysis runs: one final
    level-0 message is yielded when pausing, then nothing until it returns
    True again (it is polled every ``IDLE_POLL_S``). Without it, always on."""
    src: Source = source if source is not None else LoopbackCapture()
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
                    yield audio_msg(0.0, False)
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
                yield audio_msg(0.0, False)
                continue
            if block.size == 0:  # device present but sending nothing: silence
                block = silence
            elif block.size > max_block:
                block = block[-max_block:]
            level, beat = analyzer.process(block)
            yield audio_msg(level, beat)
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
