"""Offline comparison checks using generated fixtures only."""

from contextlib import contextmanager
import json
import subprocess
import sys

import numpy as np
import pytest

from tools.vocals import compare, songs


@pytest.mark.parametrize("name", songs.SONGS)
def test_fixture_recovers_vocals_without_synthesis(name, monkeypatch):
    pytest.importorskip("soundfile")

    def fail(*args):
        pytest.fail("Fixture should not synthesize vocals")

    monkeypatch.setattr(songs, "sing", fail)
    mix, backing, voice = compare.fixture(name)
    intro = 4 * round(songs.RATE * 60 / songs.SONGS[name][1])
    assert np.max(np.abs(voice[:intro])) <= 1 / 32768 + 1e-7
    assert np.sqrt(np.mean(voice[intro:] ** 2)) > .05
    np.testing.assert_allclose(backing + voice, mix, atol=1e-7)


def test_render_flushes_and_aligns_fixed_packets(monkeypatch):
    class Delayed:
        delay = 13
        tail = np.zeros((delay, 2), "f")
        packets = 0

        def process(self, x, level):
            assert level == 0
            assert x.shape == (441, 2)
            self.packets += 1
            data = np.concatenate((self.tail, x))
            self.tail = data[-self.delay:]
            return data[:-self.delay]

    dsp = Delayed()

    @contextmanager
    def open_processor(method):
        assert method == "registered-test-method"
        yield dsp

    monkeypatch.setattr(compare, "open_processor", open_processor)
    x = np.ones((2 * 441, 2), "f")
    y, stats = compare.render("registered-test-method", x)
    np.testing.assert_array_equal(y, x)
    assert dsp.packets == 3
    assert stats["delay_samples"] == 13
    assert stats["delay_ms"] == pytest.approx(1000 * 13 / 44100)


def test_differential_catches_decorrelated_vocals(monkeypatch):
    backing = np.array([[1, 1], [1, -1], [0, 0], [0, 0]], dtype="f")
    voice = np.array([[0, 0], [0, 0], [1, 1], [-1, -1]], dtype="f")
    shifted = voice * [1, -1]

    def render(method, audio):
        if np.array_equal(audio, backing):
            return backing, {}
        return backing + shifted, {}

    monkeypatch.setattr(compare, "render", render)
    _, scores = compare.measure("phase-change", backing + voice, backing, voice)
    assert scores["voice_drop_db"] == 180
    assert scores["differential_residual"] == 1
    assert scores["backing_only_mono_pct"] == 100
    assert scores["backing_only_side_pct"] == 100


def test_relative_uses_amplitude_decibels():
    candidate = {"voice_drop_db": 32.04, "differential_residual": .1}
    reference = {"voice_drop_db": 20., "differential_residual": .4}
    result = compare.relative(candidate, reference)
    assert result["coherent_residual_ratio"] == pytest.approx(4, rel=.0002)
    assert result["coherent_improvement_db"] == pytest.approx(12.04)
    assert result["differential_residual_ratio"] == 4
    assert result["differential_improvement_db"] == pytest.approx(12.0412)


def test_cli_matches_reference_scores_and_exports(tmp_path):
    sf = pytest.importorskip("soundfile")
    run = subprocess.run([sys.executable, "-m", "tools.vocals.compare", "--method", "center",
                          "--wav-dir", str(tmp_path)], capture_output=True, text=True, check=True)
    report = json.loads(run.stdout)
    assert (report["method"], report["reference"]) == ("center", "mask")
    assert (report["sample_rate"], report["packet_frames"], report["vocal_level_pct"]) == (44100, 441, 0)
    assert set(report["songs"]) == {"glass", "paper"}
    for name, expected in (("glass", (17.75, 89.07, 10.62)), ("paper", (5.45, 84.06, 4.68))):
        result = report["songs"][name]
        reference = result["reference"]
        assert tuple(reference[key] for key in ("voice_drop_db", "band_retained_pct", "backing_sdr_db")) == (
            pytest.approx(expected, abs=.02))
        assert reference["delay_samples"] == 1024
        assert reference["p95_ms"] > 0 and reference["realtime_factor"] > 0
        assert result["candidate"]["delay_samples"] == 0
        assert result["candidate"]["backing_only_mono_pct"] < .01
        assert result["candidate"]["backing_only_side_pct"] == pytest.approx(100)
        mix, backing, _ = compare.fixture(name)
        listen, rate = sf.read(tmp_path / f"{name}-listen.wav", dtype="float32")
        assert rate == compare.RATE
        stride = len(mix) + rate // 2
        np.testing.assert_array_equal(listen[:len(mix)], mix)
        np.testing.assert_array_equal(listen[stride * 3:], backing)
        for role in ("candidate", "reference"):
            output, rate = sf.read(tmp_path / f"{name}-{role}.wav", dtype="float32")
            assert rate == compare.RATE and output.shape == mix.shape
            start = stride * (2 if role == "candidate" else 1)
            np.testing.assert_array_equal(listen[start:start + len(mix)], output)
            if role == "candidate":
                np.testing.assert_array_equal(output, mix - mix.mean(axis=1, keepdims=True))


@pytest.mark.skipif(sys.platform == "darwin", reason="Apple is a supported reference on macOS")
def test_apple_reference_requires_macos():
    with pytest.raises(RuntimeError, match="requires macOS"):
        compare.compare("mask", "apple")


def test_adaptive_vocal_reduction_preserves_the_backing():
    pytest.importorskip("soundfile")
    report = compare.compare("adaptive")
    for name, result in report["songs"].items():
        before, after = result["reference"], result["candidate"]
        assert result["coherent_residual_ratio"] >= 4, name
        assert result["differential_residual_ratio"] > 1, name
        assert after["backing_sdr_db"] >= before["backing_sdr_db"], name
        assert after["band_retained_pct"] >= 80, name
