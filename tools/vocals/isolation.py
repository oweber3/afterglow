"""Host the installed Apple voice isolation effect at a fixed stereo render size."""

import ctypes as ct
import sys
from weakref import finalize

import numpy as np

from .dsp import RATE
from .mac_build import ISOLATION


class AppleVoice:
    # Fixed render boundaries keep the Audio Unit's output independent of
    # caller packet sizes, including the variable chunks from SoXR.
    hop = RATE // 100

    def __init__(self, library=ISOLATION, *, prefer_high_quality=True, mix=100.):
        if sys.platform != "darwin":
            raise RuntimeError("Apple voice isolation requires macOS.")
        try:
            lib = ct.CDLL(str(library))
        except OSError as exc:
            raise RuntimeError("Cannot load Apple voice isolation. Run tools/vocals/run-mac.sh.") from exc

        lib.vocal_isolation_open.argtypes = [
            ct.c_int, ct.c_float, ct.POINTER(ct.c_void_p), ct.POINTER(ct.c_double),
            ct.POINTER(ct.c_int), ct.POINTER(ct.c_char_p),
        ]
        lib.vocal_isolation_open.restype = ct.c_int32
        lib.vocal_isolation_render.argtypes = [ct.c_void_p, ct.c_void_p, ct.c_void_p]
        lib.vocal_isolation_render.restype = ct.c_int32
        lib.vocal_isolation_close.argtypes = [ct.c_void_p]
        lib.vocal_isolation_close.restype = None
        self.handle = ct.c_void_p()
        latency, high_quality, operation = ct.c_double(), ct.c_int(), ct.c_char_p()
        status = lib.vocal_isolation_open(prefer_high_quality, mix, ct.byref(self.handle),
                                         ct.byref(latency), ct.byref(high_quality), ct.byref(operation))
        if status:
            raise RuntimeError(f"Apple voice isolation unavailable: {operation.value.decode()} "
                               f"failed (OSStatus {status}).")
        self.close = finalize(self, lib.vocal_isolation_close, self.handle)
        self.render = lib.vocal_isolation_render
        self.high_quality = bool(high_quality.value)
        self.latency = latency.value
        # At 44.1 kHz the reported latency can include a fractional sample.
        # Cross-correlation at mix 0 and 100 confirmed nearest-frame alignment.
        self.delay = round(RATE * self.latency) + self.hop  # include Stream's input hop

    def estimate(self, x):
        if not self.close.alive:
            raise RuntimeError("Apple voice isolation has closed.")
        planes = np.ascontiguousarray(x.T)
        output = np.empty_like(planes)
        status = self.render(self.handle, planes.ctypes.data, output.ctypes.data)
        if status:
            raise RuntimeError(f"Apple voice isolation render failed (OSStatus {status}).")
        return output.T
