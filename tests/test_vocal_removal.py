"""Phase-one experiments must stay testable without a device or weights."""

from contextlib import contextmanager
from types import SimpleNamespace

import numpy as np
import pytest

from tools.vocals import live, windows
from tools.vocals.bench import quality
from tools.vocals.dsp import Stream, processor
from tools.vocals.windows import TRIM, Session, matches, packet


def test_session_selection():
    assert matches("Apple Music", "AMPLibraryAgent.exe", "AppleInc.AppleMusicWin_xyz!libraryserver")
    assert not matches("Apple Music", "AppleMusic.exe", "Other.AppleMusic_xyz!app")
    assert matches("Spotify", "SPOTIFY.EXE", "")
    assert not matches("Spotify", "SpotifyWidget.exe", "")
    assert not matches("Other", "Spotify.exe", "")


@pytest.mark.parametrize("handle", [None, 2**33 + 1])
def test_output_scopes_audio_scheduling_to_render_thread(monkeypatch, handle):
    events = []

    def join(name, index):
        events.append(name)
        assert index.contents.value == 0
        return handle

    def leave(token):
        events.append(("revert", token))
        return 1

    avrt = SimpleNamespace(AvSetMmThreadCharacteristicsW=join, AvRevertMmThreadCharacteristics=leave)
    monkeypatch.setattr(windows.ct, "WinDLL", lambda _: avrt, raising=False)
    bridge = object.__new__(windows.Bridge)
    bridge.dll = SimpleNamespace(openOutput=lambda _: events.append("open") or 0,
                                 closeOutput=lambda: events.append("close"))
    with pytest.raises(RuntimeError, match="render failed"):
        with bridge.output("device"):
            events.append("render")
            raise RuntimeError("render failed")
    expected = ["Audio", "open", "render", "close"]
    if handle:
        expected.append(("revert", handle))
    assert events == expected


def test_cancel_center_and_retain_side():
    x = np.array([[.5, .5], [.4, -.4], [.4, .2]], "f")
    p = processor("center")
    np.testing.assert_allclose(p.process(x, 0), [[0, 0], [.4, -.4], [.1, -.1]], atol=1e-7)
    np.testing.assert_allclose(p.process(x, .5), (x+p.process(x, 0))/2)
    np.testing.assert_array_equal(p.process(x, 1), x)


def test_mask_delay_slider_and_packet_boundaries():
    x = np.random.default_rng(71).normal(0, .05, (6789, 2)).astype("f")
    n = processor("mask").delay
    padded = np.pad(x, ((0, n), (0, 0)))
    np.testing.assert_array_equal(processor("mask").process(padded, 1)[n:], x)
    chunks = np.split(padded, [1, 32, 441, 512, 996, 2560, 5080])
    dsp = processor("mask")
    wet = np.concatenate([dsp.process(chunk, 0) for chunk in chunks])
    np.testing.assert_allclose(wet, processor("mask").process(padded, 0), atol=1e-7)
    np.testing.assert_allclose(processor("mask").process(padded, .5)[n:],
                               (wet[n:] + x)/2, atol=1e-7)
    assert np.isfinite(wet).all()


def test_model_delay_matches_delayed_dry_with_partial_hops():
    class Echo:
        hop = 4
        delay = 7
        history = np.zeros((3, 2), "f")

        def estimate(self, x):
            y = np.concatenate([self.history, x])
            self.history = y[-3:]
            return y[:4]

    p = Stream(Echo())
    for n in [3, 1, 1, 5, 30, 11, 2]:
        assert not p.process(np.ones((n, 2), "f"), 0).any()


def test_quality_penalizes_silencing_music():
    band = np.array([[.5, -.5], [.25, .25]])
    voice = np.array([[.25, .25], [.5, .5]])
    assert quality(band, band, voice)["band_retained_pct"] == 100
    assert quality(voice + band, band, voice)["voice_drop_db"] == 0
    assert quality(band * 0, band, voice)["backing_sdr_db"] == 0


@pytest.mark.parametrize("sample", [1., -1., 2*TRIM, np.inf, np.nan])
def test_never_compensate_dry_samples_or_discontinuities(sample):
    with pytest.raises(RuntimeError):
        packet(np.array([[.1*TRIM, sample]], "f"))


def test_compensation_keeps_the_player_gain():
    x = np.array([[.05, -.32]], "f")
    np.testing.assert_allclose(packet(x*TRIM), x)


def test_partial_restore_leaves_external_changes_alone():
    values = [TRIM, .25]
    channels = SimpleNamespace(GetChannelVolume=values.__getitem__,
                               SetChannelVolume=lambda i, v, _: values.__setitem__(i, v))
    s = Session("test", 1, None, channels)
    s.restore()
    s.restore()
    assert values == [1., .25]


def test_transient_restore_failure_still_releases_other_channel():
    pending = [TRIM, TRIM]
    attempts = []

    def set_gain(channel, gain, _):
        attempts.append(channel)
        if len(attempts) == 1:
            raise OSError("temporarily unavailable")
        pending[channel] = gain

    channels = SimpleNamespace(GetChannelVolume=pending.__getitem__, SetChannelVolume=set_gain)
    Session("test", 1, None, channels).restore()
    assert attempts == [0, 1, 0]
    assert pending == [1., 1.]


def test_only_abandoned_matching_session_is_recovered(tmp_path, monkeypatch):
    monkeypatch.setattr(windows, "CACHE", tmp_path)
    control = SimpleNamespace(GetSessionIdentifier=lambda: "private-path")
    values = [TRIM, .7]
    channels = SimpleNamespace(GetChannelCount=lambda: 2, GetChannelVolume=values.__getitem__,
                               SetChannelVolume=lambda i, v, _: values.__setitem__(i, v))
    s = Session("device", 1, control, channels)
    monkeypatch.setattr(windows, "sessions", lambda **_: [s])
    assert windows.recover() == 0
    assert "private-path" not in s.marker.name
    s.marker.write_bytes(b"1")

    @contextmanager
    def busy(path):
        raise PermissionError("guard still running")
        yield

    monkeypatch.setattr(windows, "marker_lock", busy)
    assert windows.recover() == 0
    assert values == [TRIM, .7]
    monkeypatch.setattr(windows, "marker_lock", lambda path: path.open("rb"))
    assert windows.recover() == 1
    assert values == [1., .7]
    assert not s.marker.exists()


def test_worker_failure_closes_output_before_untrim(monkeypatch):
    events = []
    clock = iter(i*.025 for i in range(50))
    monkeypatch.setattr(live, "time", SimpleNamespace(monotonic=lambda: next(clock)))

    class Fake:
        @contextmanager
        def capture(self, pid):
            yield

        @contextmanager
        def output(self, device):
            try:
                yield
            finally:
                events.append("closed")

        def read(self):
            return np.ones((441, 2), "f") * (.1*TRIM if events else .1)

        def write(self, x):
            raise RuntimeError("device removed")

    @contextmanager
    def protected(session):
        try:
            events.append("trim")
            yield SimpleNamespace(poll=lambda: None, stdin=SimpleNamespace(write=len)), 7
        finally:
            events.append("restore")

    monkeypatch.setattr(live, "Bridge", Fake)
    monkeypatch.setattr(live, "protected", protected)
    master = SimpleNamespace(GetMute=lambda: False, GetMasterVolume=lambda: 1.)
    Fake.dll = SimpleNamespace(captureGaps=lambda: 0)
    session = SimpleNamespace(pid=1, device="lab", check=lambda: None, master=lambda: master)
    with pytest.raises(RuntimeError, match="device removed"):
        live.run(session, "center", lambda: .5, lambda: True, lambda _: None)
    assert events == ["trim", "closed", "restore"]


def test_silence_never_arms_the_guard(monkeypatch):
    clock = iter([0, 1, 2, 3, 4])
    monkeypatch.setattr(live, "time", SimpleNamespace(monotonic=lambda: next(clock), sleep=lambda _: None))
    with pytest.raises(RuntimeError, match="No player audio"):
        live.wait_for_music(SimpleNamespace(read=lambda: np.zeros((441, 2))), lambda: True)


@pytest.mark.parametrize("method,level", [("mask", 1.), ("adaptive", 1.), ("adaptive", 0.)])
def test_windows_render_keeps_delayed_audio_across_short_packets(monkeypatch, method, level):
    # A transient followed by silence must still pass the safety ceiling
    # when its delayed output arrives, even dozens of packets later.
    x = np.zeros((441 * 20, 2), "f")
    x[:70] = [.12, -.12]
    blocks = np.split(x, 126)
    written = []
    clock = iter(i * .001 for i in range(500))
    monkeypatch.setattr(live, "time", SimpleNamespace(monotonic=lambda: next(clock)))

    @contextmanager
    def opened(_):
        yield

    @contextmanager
    def guarded(_):
        yield SimpleNamespace(poll=lambda: None, stdin=SimpleNamespace(write=len)), 7

    reads = iter([blocks[0]])  # initial untrimmed signal check
    bridge = SimpleNamespace(capture=opened, output=opened, write=written.append,
                             read=lambda: next(reads, blocks[len(written)] * TRIM),
                             dll=SimpleNamespace(captureGaps=lambda: 0))
    monkeypatch.setattr(live, "Bridge", lambda: bridge)
    monkeypatch.setattr(live, "protected", guarded)
    master = SimpleNamespace(GetMute=lambda: False, GetMasterVolume=lambda: 1.)
    session = SimpleNamespace(pid=1, device="lab", check=lambda: None, master=lambda: master)
    live.run(session, method, lambda: level, lambda: len(written) < len(blocks), lambda _: None)
    expected = processor(method).process(x, level)
    np.testing.assert_allclose(np.concatenate(written), expected, atol=1e-6)


def test_presentation_delay_applies_once_to_lyrics_and_predicted_lights():
    """Timing rehearsal only. No backend, user offsets, network or real lights."""
    from afterglow.audio import Analyzer
    from afterglow.clock import PositionClock
    from afterglow.lights.show import Beat

    # Predict from the unprocessed signal. Center cancellation can remove the
    # whole rhythm section, so a mono analysis of its output would be silent.
    source = np.zeros(48_000 * 15, "f")
    t = np.arange(4800) / 48000
    for start in range(0, len(source), 24000):
        source[start:start+len(t)] = np.exp(-t*35) * np.sin(2*np.pi*75*t)
    assert not processor("center").process(np.column_stack([source, source]), 0).any()
    analyzer = Analyzer()
    analyzer.clock.set_hint(120.)
    for block in np.split(source, 450):
        frame = analyzer.frame(block)
    assert frame["tempo"] == pytest.approx(120., abs=2)
    now_ms = 15_000
    clock = PositionClock(tolerance_ms=25)
    clock.reset(321, 0, True, 0)
    lights = Beat(clock=lambda: now_ms/1000)
    for delay in (0, 68, 95, 0):  # off, two observed paths, emergency restore
        lights.update({**frame, "next_beat_ms": frame["next_beat_ms"] + delay})
        heard_at = round(1000*lights.next_beat)
        assert clock.position(heard_at - delay) == clock.position(now_ms + round(frame["next_beat_ms"]))
