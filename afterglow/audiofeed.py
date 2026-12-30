"""System audio sent in by the desktop app: the macOS audio source.

macOS gives Python no loopback of what the speakers play, but the Electron app
can capture it (getDisplayMedia with Electron's `audio: 'loopback'`, a Core
Audio tap on macOS 14.2+; see electron/audio/). The app sends the samples to
the backend over the `/audio-in` WebSocket (README, "Audio from the desktop
app"), and ``AppAudioFeed`` hands them to ``afterglow.audio.audio_stream`` as
an ordinary ``Source``, so the level and beat come from the same analysis as on
Windows and the views see the same `audio` messages.

Lifecycle: ``audio_stream`` calls ``start()`` / ``stop()`` (capture only while a
song is loaded and a client is connected). The feed passes that on to the
connected app as `audio_capture` messages, and the app starts or stops its
capture window to match.

``read()`` follows the ``Source`` protocol:
- ``None`` ("no device") while no app is connected, or the app reports that
  macOS refused the capture (``denied``) or it failed;
- an empty array (silence) while the app is connected but has sent nothing new;
- else every sample received since the last read (at most ``MAX_BUFFER_S``).

Everything here runs on the server's event loop (the WebSocket handler pushes,
``audio_stream`` reads), so there is no locking. numpy is imported only inside
``read()``: the server imports this module at start-up, and numpy must load the
way server.load_audio_stream() arranges (see afterglow/audio.py).
"""

from __future__ import annotations

import collections
import logging
import time
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

SAMPLE_RATE = 48_000  # the wire format: float32 little-endian mono at this rate
BYTES_PER_SAMPLE = 4
MAX_BUFFER_S = 1.0  # audio kept if nobody reads it
# Values of `audio_capture_state.state` (app -> server).
STATES = ("capturing", "stopped", "denied", "failed")
UNUSABLE = ("denied", "failed")

Listener = Callable[[bool], None]


class AppAudioFeed:
    """An afterglow.audio ``Source`` fed by the desktop app."""

    sample_rate = SAMPLE_RATE

    def __init__(self) -> None:
        self.wanted = False  # audio_stream wants samples (between start() and stop())
        self.state = "stopped"  # as last reported by the app
        self._feeders: dict[int, Listener] = {}
        self._next_id = 0
        self._chunks: collections.deque[tuple[float, bytes]] = collections.deque()  # (arrival, samples)
        self._buffered = 0  # bytes in _chunks
        self._pending = b""  # a trailing partial sample from the last push
        self.received = 0  # samples received in total (for logs and tests)
        self.last_push = 0.0  # time.monotonic() of the last samples
        self.timeline = 0
        self._reset_stats()

    def discontinuity(self) -> None:
        """Drop buffered samples and let the analyzer start a fresh beat clock."""
        self._clear()
        self.timeline += 1

    # -- the Source protocol (called by afterglow.audio.audio_stream) --------
    def start(self) -> None:
        if not self.wanted:
            self.wanted = True
            self._clear()
            self._tell(True)

    def stop(self) -> None:
        if self.wanted:
            self.wanted = False
            self._clear()
            self._tell(False)
            st = self.stats()
            if st["reads"]:
                log.info("audio feed: %d reads, %d found nothing new; samples waited %.0f ms on average "
                         "(%.0f ms at most) for the analysis", st["reads"], st["empty_reads"],
                         st["mean_wait_ms"], st["max_wait_ms"])
            self._reset_stats()

    def read(self) -> "np.ndarray | None":
        import numpy as np

        if not self.available:
            self._clear()
            return None
        self._reads += 1
        if not self._chunks:
            if self.state == "capturing":
                self._empty_reads += 1
            return np.zeros(0, dtype=np.float32)
        now = time.monotonic()
        for arrived, _ in self._chunks:
            wait = now - arrived
            self._wait_sum += wait
            self._wait_n += 1
            self._wait_max = max(self._wait_max, wait)
        data = b"".join(c for _, c in self._chunks)
        self._clear()
        # A copy, so the array owns writable memory (frombuffer of bytes is read-only).
        return np.frombuffer(data, dtype="<f4").astype(np.float32)

    # -- the app side (called by the /audio-in WebSocket handler) ------------
    @property
    def connected(self) -> bool:
        return bool(self._feeders)

    @property
    def available(self) -> bool:
        """An app is connected and macOS has not refused its capture."""
        return self.connected and self.state not in UNUSABLE

    def attach(self, listener: Listener) -> int:
        """A connected app. `listener(on)` is told whether to capture, now and
        on every change. Returns a handle for detach()."""
        self._next_id += 1
        self._feeders[self._next_id] = listener
        if len(self._feeders) == 1:
            self.state = "stopped"
        log.info("audio feed: desktop app connected")
        listener(self.wanted)
        return self._next_id

    def detach(self, handle: int) -> None:
        if self._feeders.pop(handle, None) is not None:
            log.info("audio feed: desktop app disconnected")
            if not self._feeders:
                self.state = "stopped"
                self._clear()

    def set_state(self, state: str) -> None:
        if state not in STATES or state == self.state:
            return
        if state in UNUSABLE:
            log.warning("audio feed: the desktop app reports the capture %s", state)
        else:
            log.info("audio feed: %s", state)
        self.state = state
        if state != "capturing":
            self._clear()

    def push(self, data: bytes) -> None:
        """Samples from the app: float32 little-endian mono at SAMPLE_RATE.
        Dropped while nobody wants them."""
        if not self.wanted or not data:
            return
        if self._pending:
            data = self._pending + data
        cut = len(data) - len(data) % BYTES_PER_SAMPLE
        self._pending = data[cut:]
        data = data[:cut]
        if not data:
            return
        self.last_push = time.monotonic()
        self._chunks.append((self.last_push, data))
        self._buffered += len(data)
        self.received += len(data) // BYTES_PER_SAMPLE
        cap = int(SAMPLE_RATE * MAX_BUFFER_S) * BYTES_PER_SAMPLE
        while self._buffered > cap and len(self._chunks) > 1:
            self._buffered -= len(self._chunks.popleft()[1])

    def stats(self) -> dict[str, float]:
        """Since the last start(): reads, reads that found nothing new while
        capturing, and how long samples waited between arriving and being read."""
        n = self._wait_n
        return {"reads": self._reads, "empty_reads": self._empty_reads,
                "mean_wait_ms": 1000 * self._wait_sum / n if n else 0.0,
                "max_wait_ms": 1000 * self._wait_max}

    # -- internals -------------------------------------------------------------
    def _reset_stats(self) -> None:
        self._reads = 0
        self._empty_reads = 0
        self._wait_sum = 0.0
        self._wait_n = 0
        self._wait_max = 0.0

    def _clear(self) -> None:
        self._chunks.clear()
        self._buffered = 0
        self._pending = b""

    def _tell(self, on: bool) -> None:
        for listener in list(self._feeders.values()):
            try:
                listener(on)
            except Exception:
                log.exception("audio feed listener failed")


# The one feed of this process: the server's /audio-in endpoint pushes into it
# and the macOS platform's create_audio_source() returns it.
FEED = AppAudioFeed()
