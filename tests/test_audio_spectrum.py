"""The `audio` message's `spectrum` (added): 24 bands, bass to treble."""

import asyncio

import numpy as np

from afterglow.audio import Analyzer, BeatDetector, LevelMeter, SpectrumBands, audio_msg, audio_stream

SR = 48_000
HOP = SR // 30  # one 30 Hz tick
BANDS = 24


def tone(freq, seconds, amp=0.5, fade_s=0.01):
    t = np.arange(int(SR * seconds)) / SR
    x = amp * np.sin(2 * np.pi * freq * t)
    return (x * (np.minimum(1.0, t / fade_s) if fade_s else 1.0)).astype(np.float32)


def run(samples, analyzer=None, hop=HOP):
    a = analyzer or Analyzer(SR)
    return [a.process(samples[i : i + hop]) for i in range(0, len(samples) - hop + 1, hop)]


def band_of(freq):
    """The band a pure tone lands in."""
    b = SpectrumBands(SR)
    freqs = np.fft.rfftfreq(b.n, 1.0 / SR)
    return int(np.searchsorted(b._starts, np.searchsorted(freqs, freq), side="right") - 1)


# -- shape --------------------------------------------------------------------
def test_24_bands_from_0_to_1_lowest_frequency_first():
    spectrum = run(tone(80, 0.5) + tone(1000, 0.5) + tone(8000, 0.5))[-1][2]
    assert len(spectrum) == BANDS
    assert all(0.0 <= v <= 1.0 for v in spectrum)
    assert band_of(80) < band_of(1000) < band_of(8000)
    assert max(spectrum) > 0.5


def test_bands_are_log_spaced_from_40_hz_to_16_khz():
    b = SpectrumBands(SR)
    freqs = np.fft.rfftfreq(b.n, 1.0 / SR)
    lows = freqs[b._starts]
    assert 40 <= lows[0] <= 60
    assert 15_000 <= freqs[b._stops[-1] - 1] <= 16_000  # the last band reaches 16 kHz
    assert np.all(np.diff(lows) > 0)
    wide = lows[lows > 1000]  # above 1 kHz the bins are fine enough for true log spacing
    ratios = wide[1:] / wide[:-1]
    assert ratios.min() > 1.2 and ratios.max() < 1.35


# -- a tone lights its own bars and not the others ----------------------------
def test_80_hz_lights_the_low_bars_and_not_the_high_ones():
    spectrum = run(tone(80, 1.5))[-1][2]
    low, high = spectrum[: BANDS // 3], spectrum[BANDS * 2 // 3 :]
    assert spectrum[band_of(80)] > 0.8
    assert np.mean(low) > 0.5
    assert max(high) < 0.05


def test_6_khz_lights_the_high_bars_and_not_the_low_ones():
    spectrum = run(tone(6000, 1.5))[-1][2]
    low, high = spectrum[: BANDS // 3], spectrum[BANDS * 2 // 3 :]
    assert spectrum[band_of(6000)] == max(spectrum) > 0.8
    assert max(low) < 0.05


# -- silence ------------------------------------------------------------------
def test_silence_is_all_zeros():
    a = Analyzer(SR)
    assert max(run(tone(440, 0.5), analyzer=a)[-1][2]) > 0.5  # something to fall from
    assert run(np.zeros(SR * 2, dtype=np.float32), analyzer=a)[-1][2] == [0.0] * BANDS


def test_a_silent_stream_sends_a_zero_spectrum():
    class Silent:
        sample_rate = SR

        def __init__(self):
            self.left = 12

        def start(self):
            pass

        def stop(self):
            pass

        def read(self):
            if not self.left:
                return None  # no device, from here on
            self.left -= 1
            return np.zeros(HOP, dtype=np.float32)

    async def go():
        out = []
        gen = audio_stream(fps=500, source=Silent())
        async for msg in gen:
            out.append(msg)
            if len(out) >= 14:
                break
        await gen.aclose()
        return out

    msgs = asyncio.run(go())
    assert all(m["level"] == 0.0 for m in msgs)
    assert all(m["spectrum"] == [0.0] * BANDS for m in msgs)


# -- smoothing ---------------------------------------------------------------
def test_rise_is_faster_than_fall():
    hop_s = HOP / SR
    up = SpectrumBands(SR)
    for _ in range(10):
        up.process(np.zeros(HOP, dtype=np.float32), hop_s)
    blocks = [tone(440, 0.5)[i : i + HOP] for i in range(0, tone(440, 0.5).size - HOP + 1, HOP)]
    rising = [max(up.process(block, hop_s)) for block in blocks]
    ticks_up = next(i for i, v in enumerate(rising) if v >= 0.5)

    down = SpectrumBands(SR)
    flat = tone(440, 1.0)
    for i in range(0, flat.size - HOP + 1, HOP):
        assert max(down.process(flat[i : i + HOP], hop_s)) > 0.5
    falling = [max(down.process(np.zeros(HOP, dtype=np.float32), hop_s)) for _ in range(60)]
    ticks_down = next(i for i, v in enumerate(falling) if v < 0.5)

    assert ticks_up * 2 < ticks_down, (ticks_up, ticks_down)  # ~30 ms up, ~200 ms down
    assert rising[: ticks_up + 1] == sorted(rising[: ticks_up + 1])  # no bounce on the way up
    assert falling == sorted(falling, reverse=True)  # and none on the way down


def test_reset_clears_the_bands():
    b = SpectrumBands(SR)
    block = tone(1000, 0.5)
    for i in range(0, block.size - HOP + 1, HOP):
        b.process(block[i : i + HOP], HOP / SR)
    assert max(b._vals) > 0.5
    b.reset()
    assert max(b._vals) == 0.0
    assert b.process(np.zeros(HOP, dtype=np.float32), HOP / SR) == [0.0] * BANDS


# -- the message --------------------------------------------------------------
def test_the_message_keeps_level_and_beat_and_adds_spectrum():
    level, beat, spectrum = Analyzer(SR).process(tone(440, 0.1)[:HOP])
    msg = audio_msg(level, beat, spectrum)
    assert msg["v"] == 1 and msg["type"] == "audio"
    assert msg["level"] == round(float(level), 3)
    assert msg["beat"] is bool(beat)
    assert len(msg["spectrum"]) == BANDS
    assert all(v == round(v, 2) and 0.0 <= v <= 1.0 for v in msg["spectrum"])


def test_the_spectrum_does_not_change_level_or_beat():
    a, level, beat = Analyzer(SR), LevelMeter(), BeatDetector(SR)
    block = tone(440, 0.4)
    for i in range(0, block.size - HOP + 1, HOP):
        chunk = block[i : i + HOP]
        got_level, got_beat, _ = a.process(chunk)
        assert got_level == level.process(chunk, HOP / SR)
        assert got_beat is beat.process(chunk)


def test_audio_sent_in_by_the_app_gets_a_spectrum():
    """The Mac path: the same analysis runs on samples from /audio-in."""
    from afterglow.audiofeed import AppAudioFeed

    feed = AppAudioFeed()
    feed.attach(lambda on: None)
    feed.start()
    samples = tone(3000, 0.5)
    feed.push(samples.astype("<f4").tobytes())
    feed.set_state("capturing")

    async def go():
        gen = audio_stream(fps=500, source=feed)
        msg = await gen.__anext__()
        await gen.aclose()
        return msg

    msg = asyncio.run(go())
    assert len(msg["spectrum"]) == BANDS
    assert msg["spectrum"][band_of(3000)] == max(msg["spectrum"]) > 0.3
