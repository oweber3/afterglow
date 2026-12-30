"""Exercise the Mac handoff without music, permissions, speakers or a model."""

from contextlib import contextmanager
from functools import partial
from pathlib import Path
import shutil
import subprocess
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from tools.vocals import isolation, macos, mac_build
from tools.vocals.dsp import Stream, open_processor, processor


class Peer:
    def __init__(self, data):
        self.data = data
        self.sent = bytearray()

    def recv(self, size):
        n = min(997, size)  # force fragmented audio reads
        data, self.data = self.data[:n], self.data[n:]
        return data

    def sendall(self, data):
        self.sent.extend(data)


def block(tag=b"D", level=.25):
    frames = 480 if tag == b"H" else 441
    return tag + np.full((frames, 2), level, "<f4").tobytes()


@pytest.fixture
def played(monkeypatch):
    history = []

    @contextmanager
    def output():
        history.append("opened")
        try:
            yield SimpleNamespace(write=history.append)
        finally:
            history.append("closed")

    monkeypatch.setattr(macos, "output", output)
    return history


def drive(peer, level=1., running=lambda: True):
    macos.process(peer, processor("center"), lambda: level, running, lambda _: None)


@pytest.mark.parametrize("reason", [b"S", b"T", b"P", b"F", b"", b"?"])
def test_unavailable_stays_unmuted(played, reason):
    peer = Peer(reason)
    with pytest.raises(RuntimeError):
        drive(peer)
    assert not peer.sent and not played


def test_render_start_failure_never_arms_tap(monkeypatch):
    def unavailable():
        raise OSError("speaker disconnected")

    monkeypatch.setattr(macos, "output", unavailable)
    peer = Peer(b"R")
    with pytest.raises(OSError):
        drive(peer)
    assert not peer.sent


@pytest.mark.parametrize("level", [0., .25, 1.])
def test_fragmented_stereo_preroll_and_level(played, level):
    peer = Peer(b"R" + block()*5)
    drive(peer, level, lambda: len(peer.sent) < 6)
    assert peer.sent == b"G+++++"
    assert played[0] == "opened" and played[-1] == "closed"
    assert [part.shape for part in played[1:-1]] == [(1764, 2), (441, 2)]
    np.testing.assert_allclose(np.concatenate(played[1:-1]), level * .25)


def test_48k_stream_is_continuously_resampled(played):
    pytest.importorskip("soxr")
    peer = Peer(b"R" + block(b"H") * 100)
    drive(peer, running=lambda: len(peer.sent) < 101)
    y = np.concatenate(played[1:-1])
    assert 42000 < len(y) <= 44100
    assert y.shape[1] == 2
    np.testing.assert_allclose(y[500:], .25, atol=.001)
    assert peer.sent == b"G" + b"+"*100


@pytest.mark.parametrize("tag, rate", [(b"D", 44100), (b"H", 48000)])
def test_adaptive_live_output_matches_offline_processing(played, tag, rate):
    # Exercise the real packet decoder, resampler, separator and preroll.
    # Only the socket and speaker are stand-ins.
    frames = rate // 100
    count = 40
    x = np.random.default_rng(5).normal(0, .05, (frames * count, 2)).astype("<f4")
    peer = Peer(b"R" + b"".join(tag + part.tobytes() for part in np.split(x, count)))
    if rate == 48000:
        soxr = pytest.importorskip("soxr")
        resampler = soxr.ResampleStream(rate, 44100, 2, quality="HQ")
        x = resampler.resample_chunk(x)
    expected = processor("adaptive").process(x, 0.)
    macos.process(peer, processor("adaptive"), lambda: 0., lambda: len(peer.sent) <= count,
                  lambda _: None)
    assert peer.sent == b"G" + b"+" * count
    actual = np.concatenate(played[1:-1])
    np.testing.assert_allclose(actual, expected, atol=1e-6)


@pytest.mark.parametrize("failure", [b"C", b"L", b"D" + bytes(10), block(level=np.nan), block(b"H")])
def test_loss_of_capture_or_format_aborts_output(played, failure):
    peer = Peer(b"R" + block()*4 + failure)
    with pytest.raises(RuntimeError):
        drive(peer)
    assert played[-1] == "closed" and peer.sent == b"G++++"


def test_hung_ui_cannot_give_another_credit(played):
    peer = Peer(b"R" + block()*10)
    drive(peer, running=lambda: len(peer.sent) < 6)
    assert peer.sent == b"G+++++" and played[-1] == "closed"


def test_native_bundle_is_background_audio_only():
    assert mac_build.INFO["LSUIElement"] and mac_build.INFO["NSAudioCaptureUsageDescription"]
    assert "NSMicrophoneUsageDescription" not in mac_build.INFO
    assert set(macos.BUNDLES) == {"Apple Music", "Spotify"}


@pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("xcrun"), reason="Mac SDK required")
def test_native_helper_build_and_ring(tmp_path):
    mac_build.build(tmp_path / "Test Tap.app")
    exe = tmp_path / "test-ring"
    source = Path(__file__).with_name("vocals_ring.cpp")
    subprocess.run(["xcrun", "clang++", "-std=c++17", str(source), "-o", str(exe)], check=True)
    subprocess.run([str(exe)], check=True)


@pytest.fixture(scope="module")
def apple_library(tmp_path_factory):
    if sys.platform != "darwin" or not shutil.which("xcrun"):
        pytest.skip("Mac SDK required")
    path = tmp_path_factory.mktemp("vocal-isolation") / "isolation.dylib"
    mac_build.build_isolation(path)
    return path


def test_apple_stream_packet_boundaries_slider_and_release(apple_library, monkeypatch):
    monkeypatch.setattr(isolation, "AppleVoice", partial(isolation.AppleVoice, apple_library))
    # Independent left/right signals also detect a dropped or duplicated channel.
    x = np.random.default_rng(71).normal(0, .05, (24112, 2)).astype("f")
    chunks = np.split(x, [1, 32, 440, 441, 512, 996, 2560, 5080, 5080, 18000])
    with open_processor("apple") as split:
        parts = [split.process(chunk, 0) for chunk in chunks]
        assert [y.shape for y in parts] == [chunk.shape for chunk in chunks]
        wet = np.concatenate(parts)
        assert np.isfinite(wet).all()
    split.close()  # stop cleanup can be called repeatedly
    with pytest.raises(RuntimeError, match="has closed"):
        split.process(x, 0)

    with open_processor("apple") as whole:
        assert whole.delay == split.delay
        np.testing.assert_allclose(whole.process(x, 0), wet, atol=1e-6)
    with open_processor("apple") as full:
        original = np.pad(x, ((full.delay, 0), (0, 0)))[:len(x)]
        np.testing.assert_array_equal(full.process(x, 1), original)
    with open_processor("apple") as half:
        np.testing.assert_allclose(half.process(x, .5), (original + wet) / 2, atol=1e-6)


@pytest.mark.parametrize("prefer_high_quality", [False, True])
def test_apple_delay_matches_unit_dry_alignment(apple_library, prefer_high_quality):
    # Mix 0 asks the AU to return its own dry path. Subtracting that path
    # from Stream's delayed dry must cancel sample for sample in each channel.
    model = isolation.AppleVoice(apple_library, mix=0., prefer_high_quality=prefer_high_quality)
    stream = Stream(model)
    x = np.random.default_rng(16).uniform(-.2, .2, (20003, 2)).astype("f")
    assert 0 < stream.delay < len(x)
    try:
        np.testing.assert_allclose(stream.process(x, 0), 0., atol=1e-6)
    finally:
        stream.close()


def test_model_warms_before_starting_helper_and_closes_on_error(monkeypatch):
    pytest.importorskip("soxr")
    events = []

    @contextmanager
    def open_processor(method):
        assert method == "apple"
        try:
            yield SimpleNamespace(process=lambda x, _: events.append(("warm", x.shape)))
        finally:
            events.append("closed")

    @contextmanager
    def fail_helper(player, running):
        events.append("helper")
        yield None
        raise RuntimeError("helper failed")

    monkeypatch.setattr(macos, "open_processor", open_processor)
    monkeypatch.setattr(macos, "helper", fail_helper)
    with pytest.raises(RuntimeError, match="helper failed"):
        macos.run("Apple Music", "apple", lambda: 0., lambda: True, lambda _: None)
    assert events == [("warm", (441, 2)), "helper", "closed"]
