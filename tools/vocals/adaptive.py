"""Streaming stereo vocal estimate using short-time spectral masking."""

import numpy as np


class Adaptive:
    """Estimate removable mid and side energy with a causal overlap-add STFT."""

    hop = 512
    delay = 4096

    def __init__(self, rate):
        self.frame = np.zeros((self.delay, 2), "f")
        self.overlap = np.zeros_like(self.frame)
        self.window = np.sqrt(np.hanning(self.delay + 1)[:-1]).astype("f")
        # Normalize the product of the two windows across overlapping hops.
        self.window *= np.sqrt(2 * self.hop / self.delay)
        freq = np.fft.rfftfreq(self.delay, 1 / rate)
        self.center_band = np.interp(freq, [200, 230, 8500, 13000], [0, 1, 1, 0]).astype("f")
        self.wide_band = np.interp(freq, [153, 181, 8500, 13000], [0, 1, 1, 0]).astype("f")
        self.presence = (freq >= 280) & (freq < 1900)
        self.treble = freq >= 10000
        self.noise_radius = round(185 * self.delay / rate)
        self.spread = .02
        self.peak = 0.

    def estimate(self, x):
        self.frame[:-self.hop] = self.frame[self.hop:]
        self.frame[-self.hop:] = x
        left, right = np.fft.rfft(self.frame.T * self.window)
        mid = (left + right) * .5
        side = (left - right) * .5
        mid_power = np.abs(mid)**2
        side_power = np.abs(side)**2
        power = mid_power + side_power + 1e-12

        # A prominent vocal-band signal is a better candidate than a quiet,
        # wide pad or a full-band percussion hit. Use the recent peak for scale.
        presence = mid_power[self.presence].sum()
        self.peak = max(presence, .993 * self.peak)
        spread = side_power[self.presence].sum() / power[self.presence].sum()
        activity = np.clip(presence / (.07 * self.peak + .5 * power[self.treble].sum() + 1e-12), 0, 1)

        # Reflections widen a lead in the same part of the spectrum. Assess
        # spread only while a foreground signal dominates the vocal band.
        if presence > .53 * self.peak and spread < .28:
            follow = .28 if spread < self.spread else .035
            self.spread += follow * (spread - self.spread)

        # A geometric mean of neighboring bins estimates the broadband floor
        # without letting strong harmonics inflate it like an arithmetic mean.
        radius = self.noise_radius
        padded = np.pad(np.log(power), radius, mode="edge")
        prefix = np.cumsum(np.r_[0., padded], dtype="d")
        span = 2 * radius + 1
        floor = np.exp((prefix[span:] - prefix[:-span]) / span)

        # Keep the side channel for a narrow lead. For a wider lead, extend
        # the mask into the side and lower the cutoff to catch lower harmonics.
        stereo_voice = np.clip((self.spread - .035) / .03, 0, 1)
        stereo_voice *= np.clip((.82 - spread) / .43, 0, 1)
        band = self.center_band + stereo_voice * (self.wide_band - self.center_band)
        strength = max(.93 * (1 - stereo_voice), activity)
        noise_ratio = (.24 + .46 * stereo_voice) * floor / power
        mask = band * strength * (1 - np.minimum(1, noise_ratio)**4)
        side_fraction = side_power / power
        centered = 1 - .95 * np.minimum(1, 2 * side_fraction)**5
        mid *= mask * (centered + stereo_voice * (1 - centered))
        side *= mask * stereo_voice

        voice = np.fft.irfft(np.stack((mid + side, mid - side))).T
        self.overlap += voice * self.window[:, None]
        result = self.overlap[:self.hop].copy()
        self.overlap[:-self.hop] = self.overlap[self.hop:]
        self.overlap[-self.hop:] = 0
        return result
