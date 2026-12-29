import asyncio

import numpy as np
import pytest

from afterglow import audio
from afterglow.audio import Analyzer, BeatDetector, OnsetStrength, audio_msg, audio_stream

SR = 48_000
HOP = SR // 30  # one 30 Hz tick


def frames(signal, hop=HOP):
    for i in range(0, len(signal) - hop + 1, hop):
        yield signal[i : i + hop]


def run(signal, hop=HOP):
    a = Analyzer(SR)
    return [a.process(block) for block in frames(signal, hop)]


def sine(freq, seconds, amp=0.5, fade_s=0.01):
    t = np.arange(int(SR * seconds)) / SR
    x = amp * np.sin(2 * np.pi * freq * t)
    ramp = np.minimum(1.0, t / fade_s) if fade_s else 1.0
    return (x * ramp).astype(np.float32)


def click_track(bpm=120, seconds=8.0, noise=0.01, seed=1):
    """Kick-drum-like clicks: a decaying 60 Hz burst on every beat, plus hiss."""
    n = int(SR * seconds)
    rng = np.random.default_rng(seed)
    x = noise * rng.standard_normal(n)
    kick_t = np.arange(int(SR * 0.15)) / SR
    kick = 0.8 * np.sin(2 * np.pi * 60 * kick_t) * np.exp(-kick_t / 0.05)
    step = int(SR * 60 / bpm)
    for start in range(0, n - kick.size, step):
        x[start : start + kick.size] += kick
    return x.astype(np.float32), step


def beat_times(results, hop=HOP):
    return [i * hop / SR for i, (_, beat, _) in enumerate(results) if beat]


# -- silence -----------------------------------------------------------------
def test_silence_is_zero_and_never_beats():
    results = run(np.zeros(SR * 3, dtype=np.float32))
    assert all(level == 0.0 for level, _, _ in results)
    assert not any(beat for _, beat, _ in results)


# -- sine --------------------------------------------------------------------
def test_sine_level_rises_to_full_and_holds():
    results = run(sine(440, 3.0))
    levels = [lv for lv, _, _ in results]
    assert all(0.0 <= lv <= 1.0 for lv in levels)
    assert levels[-1] > 0.95
    # Attack is fast: near full within ~150 ms.
    assert levels[5] > 0.8
    # Steady tone: no wobble once settled.
    assert max(levels[30:]) - min(levels[30:]) < 0.02


def test_sine_tone_has_no_beats():
    assert beat_times(run(sine(440, 3.0))) == []


def test_steady_bass_tone_has_no_beats_after_its_onset():
    times = beat_times(run(sine(80, 3.0)))
    assert all(t < 0.2 for t in times)  # at most the onset itself


def test_quiet_sine_is_normalized_up():
    levels = [lv for lv, _, _ in run(sine(440, 3.0, amp=0.05))]
    assert levels[-1] > 0.95


def test_near_silent_hiss_is_not_stretched_to_full():
    levels = [lv for lv, _, _ in run(sine(440, 3.0, amp=0.003))]
    assert levels[-1] < 0.2


def test_release_falls_after_tone_stops():
    sig = np.concatenate([sine(440, 2.0), np.zeros(SR, dtype=np.float32)])
    results = run(sig)
    assert results[59][0] > 0.95  # still playing
    assert results[60 + 15][0] < 0.2  # half a second after it stops
    assert results[-1][0] < 0.05  # one second after


def test_stereo_input_accepted():
    mono = sine(440, 1.0)
    stereo = np.stack([mono, mono], axis=1)
    a, b = run(mono), run(stereo)
    assert abs(a[-1][0] - b[-1][0]) < 1e-6


# -- click track -------------------------------------------------------------
def test_120_bpm_click_track_beats_every_500ms():
    sig, step = click_track(120, 8.0)
    times = beat_times(run(sig))
    expected = (len(sig) - 1) // step + 1  # 16
    assert expected - 1 <= len(times) <= expected
    gaps = np.diff(times)
    assert np.all(np.abs(gaps - 0.5) <= 0.05), gaps


def test_click_track_with_uneven_blocks():
    # Real capture hands over 10 ms packets, so ticks see 30 or 40 ms blocks.
    sig, step = click_track(120, 6.0)
    rng = np.random.default_rng(7)
    a, t, times, pos = Analyzer(SR), 0.0, [], 0
    while pos + 1920 <= len(sig):
        n = int(rng.choice([1440, 1920]))
        _, beat, _ = a.process(sig[pos : pos + n])
        pos += n
        if beat:
            times.append(pos / SR)
    assert len(times) >= 11
    assert np.all(np.abs(np.diff(times) - 0.5) <= 0.06)


def test_minimum_gap_between_beats():
    sig, _ = click_track(480, 4.0)  # clicks 125 ms apart
    times = beat_times(run(sig))
    assert len(times) >= 8
    assert np.all(np.diff(times) >= 0.25 - 1e-9)


def test_high_clicks_are_ignored():
    # Same rhythm but at 2 kHz: outside the 40-150 Hz band.
    n = SR * 4
    x = np.zeros(n)
    t = np.arange(int(SR * 0.05)) / SR
    click = 0.8 * np.sin(2 * np.pi * 2000 * t) * np.exp(-t / 0.01) * np.minimum(1, t / 0.002)
    for s in range(0, n - click.size, SR // 2):
        x[s : s + click.size] += click
    assert beat_times(run(x.astype(np.float32))) == []


def test_beat_detector_band_bins():
    d = BeatDetector(SR)
    freqs = np.fft.rfftfreq(d.n, 1 / SR)
    assert freqs[d._lo] >= 40 and freqs[d._hi - 1] <= 150


# -- onset strength (the beat clock's input) ---------------------------------
def onsets_of(signal, sr=SR, hop=HOP):
    o = OnsetStrength(sr)
    per_tick = [o.process(block) for block in frames(signal, hop)]
    return o, per_tick, np.concatenate(per_tick)


def test_onset_strength_is_100_frames_a_second_from_every_sample():
    o, per_tick, odf = onsets_of(np.zeros(SR * 2, dtype=np.float32))
    assert o.hop == 480 and o.fps == 100 and o.n == 2048
    # A 30 Hz tick completes 3 or 4 frames; none are lost between ticks.
    assert {len(f) for f in per_tick[2:]} <= {3, 4}
    # The first frame is due one hop in (the window starts out padded with silence).
    assert o.frames == odf.size == SR * 2 // o.hop
    assert not odf.any()  # silence: no rise anywhere
    # Uneven blocks give the same frames as even ones.
    sig, _ = click_track(120, 3.0)
    _, _, even = onsets_of(sig)
    o2, pos, uneven = OnsetStrength(SR), 0, []
    rng = np.random.default_rng(3)
    while pos < sig.size:
        n = int(rng.choice([1440, 1600, 1920]))
        uneven.append(o2.process(sig[pos:pos + n]))
        pos += n
    uneven = np.concatenate(uneven)[:even.size]
    assert np.allclose(uneven, even, atol=1e-5)


@pytest.mark.parametrize("gain", [1.0, 0.05])  # and 26 dB quieter: the clock reads only the shape
def test_onset_strength_peaks_on_each_kick_after_its_delay(gain):
    sig, step = click_track(120, 6.0, noise=0.002)
    o, _, odf = onsets_of(sig * gain)
    ends = (np.arange(odf.size) + 1) * o.hop / SR  # frame k covers samples up to (k + 1) * hop
    for start in range(step, sig.size - step, step):
        attack = start / SR
        near = (ends > attack - 0.1) & (ends < attack + 0.15)
        peak = ends[near][np.argmax(odf[near])] - o.delay
        assert abs(peak - attack) <= 0.012
        # Between kicks it is quiet: the peak stands far above the hiss.
        between = (ends > attack + 0.15) & (ends < attack + 0.4)
        assert odf[near].max() > 10 * odf[between].max()


def test_onset_strength_at_44_1_khz():
    o = OnsetStrength(44_100)
    assert o.hop == 441 and o.fps == pytest.approx(100) and o.n == 2048
    assert o.process(np.zeros(44_100, dtype=np.float32)).size == 44_100 // o.hop


# -- message + stream --------------------------------------------------------
def test_audio_msg_shape():
    m = audio_msg(0.123456, True)
    assert m == {"v": 1, "type": "audio", "level": 0.123, "beat": True}
    # `spectrum` (added) rides along when the stream passes one, and only then.
    m = audio_msg(0.123456, True, [0.1234, 1.0, 0.0] * 8)
    assert m["level"] == 0.123 and m["beat"] is True
    assert m["spectrum"] == [0.12, 1.0, 0.0] * 8
    assert m["spectrum"][0] == 0.12  # rounded to two places, as the README says


class FakeSource:
    def __init__(self, blocks):
        self.sample_rate = SR
        self.blocks = list(blocks)
        self.started = self.stopped = False

    def start(self):
        self.started = True

    def stop(self):
        self.stopped = True

    def read(self):
        return self.blocks.pop(0) if self.blocks else None


def collect(source, count, fps=500):
    async def go():
        out = []
        gen = audio_stream(fps=fps, source=source)
        async for msg in gen:
            out.append(msg)
            if len(out) >= count:
                break
        await gen.aclose()
        return out

    return asyncio.run(go())


def test_stream_yields_messages_from_source():
    src = FakeSource(list(frames(sine(440, 1.0))))
    msgs = collect(src, 20)
    assert len(msgs) == 20
    assert all(set(m) == {"v", "type", "level", "beat", "spectrum", "tempo", "next_beat_ms", "energy"} for m in msgs)
    assert all(m["type"] == "audio" and m["v"] == 1 for m in msgs)
    assert msgs[-1]["level"] > 0.9
    assert src.started and src.stopped


def test_stream_keeps_yielding_zero_without_device():
    src = FakeSource([sine(440, 0.1)] * 5)  # then None forever: device gone
    msgs = collect(src, 15)
    assert msgs[3]["level"] > 0
    assert all(m["level"] == 0.0 and m["beat"] is False for m in msgs[5:])
    assert all(m["spectrum"] == [0.0] * 24 for m in msgs[5:])  # silence: all zeros
    assert src.stopped


def test_stream_treats_empty_reads_as_silence():
    # WASAPI loopback sends no packets while nothing plays: the level must
    # fall, not freeze at its last value.
    empty = np.zeros(0, dtype=np.float32)
    src = FakeSource(list(frames(sine(440, 1.0))) + [empty] * 60)
    msgs = collect(src, 90, fps=30)
    assert msgs[29]["level"] > 0.9
    assert msgs[-1]["level"] < 0.05
    assert not any(m["beat"] for m in msgs[31:])


# -- capture: device following, with a fake soundcard module -----------------
class FakeSpeaker:
    def __init__(self, id, value):
        self.id = self.name = id
        self.value = value
        self.gone = False


class FakeRecorder:
    def __init__(self, spk):
        self.spk = spk
        self.ready = False

    def __enter__(self):
        if self.spk.gone:
            raise RuntimeError("device gone")
        return self

    def __exit__(self, *exc):
        return False

    def _capture_available_frames(self):
        self.ready = not self.ready  # one 10 ms packet per poll cycle
        return 480 if self.ready else 0

    def record(self, numframes=None):
        if self.spk.gone:
            raise RuntimeError("Error 0x88890004")  # AUDCLNT_E_DEVICE_INVALIDATED
        return np.full((480, 1), self.spk.value, dtype=np.float32)


class FakeSoundcard:
    class SoundcardRuntimeWarning(RuntimeWarning):
        pass

    def __init__(self):
        self.a, self.b = FakeSpeaker("A", 0.1), FakeSpeaker("B", 0.2)
        self.default = self.a

    def default_speaker(self):
        if self.default.gone:
            raise RuntimeError("no default device")
        return self.default

    def get_microphone(self, id, include_loopback=False):
        assert include_loopback
        spk = next(s for s in (self.a, self.b) if s.id == id)
        return type("Mic", (), {"recorder": lambda _s, **kw: FakeRecorder(spk)})()


def wait_for(cap, pred, timeout=3.0):
    import time

    end = time.monotonic() + timeout
    while time.monotonic() < end:
        block = cap.read()
        if pred(block):
            return True
        time.sleep(0.02)
    return False


def test_capture_follows_default_device_and_survives_it_vanishing(monkeypatch):
    import sys

    fake = FakeSoundcard()
    monkeypatch.setitem(sys.modules, "soundcard", fake)
    monkeypatch.setattr(audio, "DEVICE_CHECK_S", 0.05)
    monkeypatch.setattr(audio, "RETRY_S", 0.05)

    def playing(value):
        return lambda b: b is not None and b.size > 0 and np.allclose(b, value)

    cap = audio.LoopbackCapture()
    cap.start()
    try:
        assert wait_for(cap, playing(0.1))
        assert cap.device_name == "A"
        fake.default = fake.b  # user switches output
        assert wait_for(cap, playing(0.2))
        assert cap.device_name == "B"
        fake.b.gone = True  # unplugged
        assert wait_for(cap, lambda b: b is None)
        fake.b.gone = False  # plugged back in
        assert wait_for(cap, playing(0.2))
    finally:
        cap.stop()
    assert wait_for(cap, lambda b: b is None)  # the thread ends on its own


def test_loopback_capture_is_stopped_and_joined_at_exit(monkeypatch):
    # The capture thread must not still be inside WASAPI/COM when the
    # interpreter finalizes: an atexit hook stops and joins every capture.
    import os
    import sys

    import pytest

    if os.name != "nt":
        pytest.skip("Windows loopback capture")
    from afterglow.platform.windows import audio as win_audio

    monkeypatch.setitem(sys.modules, "soundcard", FakeSoundcard())
    cap = win_audio.LoopbackCapture()
    cap.start()
    try:
        assert wait_for(cap, lambda b: b is not None and b.size > 0)
        assert cap in set(win_audio._live)
        win_audio._close_all()  # what atexit runs
        assert not cap._thread.is_alive()
        assert cap.read() is None
    finally:
        cap.stop()


def test_module_import_needs_no_audio_device():
    # soundcard must only be imported by the capture thread.
    assert "soundcard" not in vars(audio)
    assert audio.LoopbackCapture().read() is None  # not started: no device


def test_loopback_stop_does_not_block_the_caller():
    import threading
    import time

    cap = audio.LoopbackCapture()
    release = threading.Event()
    cap._thread = threading.Thread(target=release.wait, daemon=True)
    cap._thread.start()
    t0 = time.perf_counter()
    cap.stop()
    assert time.perf_counter() - t0 < 0.5  # used to join for up to 2 s
    assert cap._stop.is_set()
    release.set()


def test_stream_releases_capture_while_inactive_and_resumes():
    state = {"on": True}
    src = FakeSource([sine(440, 0.1)] * 400)
    starts = []
    orig_start = src.start
    src.start = lambda: (starts.append(1), orig_start())[1]

    async def go():
        gen = audio_stream(fps=500, source=src, active=lambda: state["on"])
        out = []
        async for msg in gen:
            out.append(msg)
            if len(out) == 10:
                state["on"] = False
            if len(out) == 11:  # the single level-0 message on pausing
                break
        assert msg["level"] == 0.0 and src.stopped
        reads = len(src.blocks)
        # Paused: nothing is yielded and nothing is read from the source.
        nxt = asyncio.ensure_future(gen.__anext__())
        await asyncio.sleep(audio.IDLE_POLL_S * 2.5)
        assert not nxt.done() and len(src.blocks) == reads
        state["on"] = True
        got = await asyncio.wait_for(nxt, 2)
        await gen.aclose()
        return got

    got = asyncio.run(go())
    assert got["type"] == "audio"
    assert len(starts) == 2  # started, released, started again


def test_importing_audio_keeps_openblas_to_one_thread():
    # Each OpenBLAS thread pre-commits ~32 MB when numpy is imported.
    import os
    import subprocess
    import sys

    env = {k: v for k, v in os.environ.items() if k not in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS")}
    code = "import afterglow.audio, os; print(os.environ['OPENBLAS_NUM_THREADS'], os.environ['OMP_NUM_THREADS'])"
    out = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True)
    assert out.stdout.split() == ["1", "1"]
