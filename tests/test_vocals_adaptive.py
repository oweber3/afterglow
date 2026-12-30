import numpy as np
import pytest

from tools.vocals.bench import quality
from tools.vocals.dsp import METHODS, RATE, processor


def test_adaptive_obeys_stream_delay_and_slider():
    x = np.random.default_rng(12).normal(0, .08, (13001, 2)).astype("f")
    delay = processor("adaptive").delay
    padded = np.pad(x, ((0, delay), (0, 0)))
    dry = processor("adaptive").process(padded, 1)
    np.testing.assert_array_equal(dry[:delay], 0)
    np.testing.assert_array_equal(dry[delay:], x)

    stream = processor("adaptive")
    packets = np.split(padded, [1, 26, 441, 511, 512, 993, 4433, len(x)])
    chunks = [stream.process(packet, 0) for packet in packets]
    assert [len(chunk) for chunk in chunks] == [len(packet) for packet in packets]
    wet = np.concatenate(chunks)
    np.testing.assert_array_equal(wet, processor("adaptive").process(padded, 0))
    np.testing.assert_allclose(processor("adaptive").process(padded, .4),
                               .6 * wet + .4 * dry, atol=1e-7)
    assert np.isfinite(wet).all()
    assert "adaptive" not in METHODS


@pytest.mark.parametrize("reflections", [False, True])
def test_adaptive_reduces_tonal_lead_and_keeps_sub_bass(reflections):
    t = np.arange(RATE * 2) / RATE
    phase = 2 * np.pi * 317 * t + .3 * np.sin(2 * np.pi * 4 * t)
    lead = .15 * np.minimum(1, t * 20) * (np.sin(phase) + .45 * np.sin(2 * phase))
    voice = np.column_stack((lead, lead))
    if reflections:
        voice[:, 1] *= .74
        voice[885:, 0] += .26 * lead[:-885]
        voice[1301:, 1] += .35 * lead[:-1301]
    bass = .11 * np.sin(2 * np.pi * 73 * t)
    wide = .018 * np.sin(2 * np.pi * 14600 * t)
    backing = np.column_stack((bass + wide, bass - wide))
    stream = processor("adaptive")
    padded = np.pad((backing + voice).astype("f"), ((0, stream.delay), (0, 0)))
    wet = stream.process(padded, 0)[stream.delay:]
    scores = quality(wet, backing, voice)
    assert scores["voice_drop_db"] > 22
    assert scores["band_retained_pct"] == pytest.approx(100, abs=1)
    assert scores["backing_sdr_db"] > 12
