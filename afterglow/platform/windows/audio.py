"""Windows system-audio capture: the default output device's WASAPI loopback.

(Moved here from afterglow/audio.py, logic unchanged; afterglow.audio.LoopbackCapture
still resolves to this class.) The tuning constants and to_mono() stay in
afterglow/audio.py and are read from there at call time, so a test that patches
``afterglow.audio.RETRY_S`` still affects the capture thread.

Imported only by platform.create_audio_source(), i.e. after afterglow.audio
(and so numpy) has been loaded the way server.load_audio_stream() wants.
"""

from __future__ import annotations

import atexit
import collections
import logging
import threading
import time
import weakref
from typing import Any

import numpy as np

from ... import audio as _audio

log = _audio.log

_live: weakref.WeakSet[LoopbackCapture] = weakref.WeakSet()


@atexit.register
def _close_all() -> None:
    for capture in list(_live):
        capture.close()


class LoopbackCapture:
    """Records the default output device's loopback on a daemon thread."""

    def __init__(self, sample_rate: int = _audio.SAMPLE_RATE) -> None:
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
        _live.add(self)
        self._thread.start()

    def stop(self) -> None:
        # Signal only: this runs on the event loop. The thread is a daemon and
        # exits by itself; start() restarts it if it is still alive.
        self._stop.set()

    def close(self, timeout_s: float = 1.0) -> None:
        """Stop and wait (briefly) for the capture thread to release WASAPI.

        Run at interpreter exit (atexit, which runs while daemon threads are
        still alive), so the recorder's COM objects are released on their own
        thread instead of being frozen mid-call during finalization."""
        self._stop.set()
        thread = self._thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout_s)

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
        cap = int(self.sample_rate * _audio.MAX_BUFFER_S)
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
                self._stop.wait(_audio.RETRY_S)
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
            next_check = time.monotonic() + _audio.DEVICE_CHECK_S
            while not self._stop.is_set():
                time.sleep(0.010)  # WASAPI packets come every ~10 ms
                if pending is None:
                    self._push(_audio.to_mono(rec.record(numframes=None)))
                else:
                    while pending() > 0:
                        self._push(_audio.to_mono(rec.record(numframes=None)))
                now = time.monotonic()
                if now >= next_check:
                    next_check = now + _audio.DEVICE_CHECK_S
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
