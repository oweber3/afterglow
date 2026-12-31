"""Causal stereo processors. All accept arbitrary packet sizes at 44.1 kHz."""

from contextlib import contextmanager

import numpy as np

from .models import vocal_graph, weights

RATE = 44100
METHODS = ("center", "mask", "specialist", "balanced")


class Center:
    delay = 0

    def process(self, x, level):
        return x - (1 - level) * x.mean(axis=1, keepdims=True)


class Mask:
    """Soft center mask in the vocal range. Overlap-add a mono estimate."""
    hop = 512
    delay = 2 * hop

    def __init__(self):
        self.window = np.sqrt(np.hanning(self.delay + 1)[:-1]).astype("f")
        f = np.fft.rfftfreq(self.delay, 1 / RATE)
        self.band = np.interp(f, [90, 220, 5900, 10000], [0, 1, 1, 0]).astype("f")
        self.previous = np.zeros((self.hop, 2), "f")
        self.tail = np.zeros(self.hop, "f")

    def estimate(self, x):
        frame = np.concatenate((self.previous, x))
        self.previous = x
        left, right = np.fft.rfft(frame.T * self.window)
        mid = (left + right) * .5
        dominance = 1 - np.minimum(1, np.abs(left-right) / (np.abs(mid)*1.8 + 1e-8))
        voice = np.fft.irfft(mid * self.band * dominance) * self.window
        result = voice[:self.hop] + self.tail
        self.tail = voice[self.hop:]
        return result[:, None]


class Neural:
    hop = 128

    def __init__(self, name):
        import onnxruntime as ort

        self.solo = name == "specialist"
        self.delay = self.hop + (128 if self.solo else 127)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        data = vocal_graph() if self.solo else weights(name)
        self.session = ort.InferenceSession(data, options, providers=["CPUExecutionProvider"])
        self.feed = {i.name: np.zeros(i.shape, "f") for i in self.session.get_inputs()}
        self.states = [i.name.removeprefix("next_") for i in self.session.get_outputs()[1:]]

    def estimate(self, x):
        self.feed["audio_chunk"] = np.ascontiguousarray(x.T[None])
        stems, *state = self.session.run(None, self.feed)
        self.feed.update(zip(self.states, state, strict=True))
        return stems[0, 0 if self.solo else 2].T


class Stream:
    """One hop of buffering lets every read return exactly as many frames as it got."""

    def __init__(self, model):
        self.model = model
        self.delay = model.delay
        self.input = np.empty((0, 2), "f")
        self.voice = np.zeros((model.hop, 2), "f")
        self.dry = np.zeros((self.delay, 2), "f")

    def process(self, x, level):
        hop = self.model.hop
        data = np.concatenate((self.input, x))
        n = len(data) // hop * hop
        self.input = data[n:]
        estimates = [self.voice]
        for i in range(0, n, hop):
            v = self.model.estimate(data[i:i+hop])
            estimates.append(np.broadcast_to(v, (hop, 2)))
        voice = np.concatenate(estimates)
        dry = np.concatenate((self.dry, x))
        self.voice, self.dry = voice[len(x):], dry[len(x):]
        return dry[:len(x)] - (1 - level) * voice[:len(x)]

    def close(self):
        close = getattr(self.model, "close", None)
        if close is not None:
            close()


def processor(name):
    if name == "center":
        return Center()
    if name == "mask":
        return Stream(Mask())
    if name == "adaptive":
        from .adaptive import Adaptive

        return Stream(Adaptive(RATE))
    if name in ("specialist", "balanced", "independent"):
        return Stream(Neural(name))
    if name == "apple":
        from .isolation import AppleVoice

        return Stream(AppleVoice())
    raise ValueError(name)


@contextmanager
def open_processor(name):
    stream = processor(name)
    try:
        yield stream
    finally:
        if isinstance(stream, Stream):
            stream.close()
