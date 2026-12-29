"""Exercise the Mac handoff without music, permissions, speakers or a model."""

from contextlib import contextmanager
from pathlib import Path
import shutil
import subprocess
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from tools.vocals import macos, mac_build
from tools.vocals.dsp import processor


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
