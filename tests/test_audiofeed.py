"""System audio sent in by the desktop app (macOS): afterglow/audiofeed.py and
the server's /audio-in WebSocket. Synthetic signals only, no audio device."""

from __future__ import annotations

import asyncio
import json
import math
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from afterglow import audio, audiofeed
from afterglow import platform as plat
from afterglow.audiofeed import FEED, MAX_BUFFER_S, SAMPLE_RATE, AppAudioFeed
from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.platform import macos
from afterglow.platform import windows as win
from afterglow.protocol import audio_capture_msg
from afterglow.server import Hub, create_app


def f32(x) -> bytes:
    return np.asarray(x, dtype="<f4").tobytes()


def connected_feed() -> tuple[AppAudioFeed, list[bool]]:
    feed = AppAudioFeed()
    told: list[bool] = []
    feed.attach(told.append)
    return feed, told


def kick_track(seconds: float, bpm: float = 120.0) -> np.ndarray:
    """60 Hz kicks (decaying) on every beat over quiet high-frequency noise."""
    n = int(seconds * SAMPLE_RATE)
    t = np.arange(n) / SAMPLE_RATE
    rng = np.random.default_rng(1)
    x = 0.01 * rng.standard_normal(n)
    period = 60.0 / bpm
    for start in np.arange(0.1, seconds, period):
        i = int(start * SAMPLE_RATE)
        k = np.arange(min(n - i, int(0.2 * SAMPLE_RATE))) / SAMPLE_RATE
        x[i:i + k.size] += 0.8 * np.sin(2 * math.pi * 60 * k) * np.exp(-k / 0.05)
    return x.astype(np.float32)


# -- the feed as a Source ----------------------------------------------------------
def test_no_app_means_no_device():
    feed = AppAudioFeed()
    assert feed.sample_rate == SAMPLE_RATE == 48_000
    feed.start()
    feed.push(f32([0.5] * 100))
    assert feed.read() is None
    assert not feed.available


def test_samples_come_out_as_float32_mono_in_order():
    feed, _ = connected_feed()
    feed.start()
    feed.set_state("capturing")
    feed.push(f32([0.1, 0.2]))
    feed.push(f32([0.3]))
    out = feed.read()
    assert out.dtype == np.float32 and out.flags.writeable
    assert np.allclose(out, [0.1, 0.2, 0.3])
    assert feed.read().size == 0  # nothing new: silence, not "no device"
    assert feed.received == 3


def test_a_sample_split_across_two_messages_is_joined():
    feed, _ = connected_feed()
    feed.start()
    data = f32([0.25, -0.5, 0.75])
    feed.push(data[:5])
    feed.push(data[5:])
    assert np.allclose(feed.read(), [0.25, -0.5, 0.75])


def test_samples_are_dropped_while_nobody_wants_them():
    feed, _ = connected_feed()
    feed.push(f32([1.0] * 10))  # not started
    feed.start()
    assert feed.read().size == 0
    feed.push(f32([1.0] * 10))
    feed.stop()  # stop clears what was waiting
    feed.start()
    assert feed.read().size == 0


def test_the_buffer_keeps_at_most_about_a_second():
    feed, _ = connected_feed()
    feed.start()
    block = f32(np.zeros(4800))
    for _ in range(30):  # 3 s
        feed.push(block)
    out = feed.read()
    assert out.size <= SAMPLE_RATE * MAX_BUFFER_S + 4800


def test_start_and_stop_are_passed_on_to_the_app():
    feed, told = connected_feed()
    assert told == [False]  # told the current wish on connecting
    feed.start()
    feed.start()  # no repeat
    feed.stop()
    assert told == [False, True, False]
    later: list[bool] = []
    feed.start()
    feed.attach(later.append)
    assert later == [True]  # an app connecting while audio is wanted starts at once


def test_a_refused_capture_reads_as_no_device_until_the_app_reconnects():
    feed, _ = connected_feed()
    feed.start()
    feed.set_state("denied")
    assert not feed.available
    feed.push(f32([0.5] * 10))
    assert feed.read() is None
    feed.set_state("capturing")  # the user allowed it and the capture restarted
    assert feed.available and feed.read().size == 0
    feed.set_state("nonsense")  # unknown states are ignored
    assert feed.state == "capturing"


def test_the_last_app_leaving_resets_the_feed():
    feed = AppAudioFeed()
    a = feed.attach(lambda on: None)
    b = feed.attach(lambda on: None)
    feed.set_state("denied")
    feed.detach(a)
    assert feed.state == "denied" and feed.connected
    feed.detach(b)
    feed.detach(b)  # twice is harmless
    assert feed.state == "stopped" and not feed.connected


def test_stats_count_reads_that_found_nothing():
    feed, _ = connected_feed()
    feed.start()
    feed.set_state("capturing")
    feed.read()
    feed.push(f32([0.0] * 10))
    feed.read()
    st = feed.stats()
    assert st["reads"] == 2 and st["empty_reads"] == 1 and st["max_wait_ms"] >= 0


def test_a_broken_listener_does_not_stop_the_others():
    feed = AppAudioFeed()
    got: list[bool] = []

    def bad(on):
        if on:
            raise RuntimeError("boom")

    feed.attach(bad)
    feed.attach(got.append)
    feed.start()
    assert got == [False, True]


def test_audio_stream_reads_level_and_beats_from_the_feed():
    """The same analysis as on Windows, fed by the app in 512-sample blocks."""
    feed, _ = connected_feed()
    track = kick_track(4.0)

    async def run():
        msgs = []
        stream = audio.audio_stream(fps=30, source=feed)

        async def app():
            await asyncio.sleep(0.05)
            feed.set_state("capturing")
            block = 512
            t0 = time.monotonic()
            for i in range(0, track.size, block):
                feed.push(f32(track[i:i + block]))
                delay = t0 + (i + block) / SAMPLE_RATE - time.monotonic()
                if delay > 0:
                    await asyncio.sleep(delay)

        sender = asyncio.create_task(app())
        async for msg in stream:
            msgs.append(msg)
            if sender.done():
                break
        await stream.aclose()
        return msgs

    msgs = asyncio.run(run())
    assert all(m["type"] == "audio" for m in msgs)
    assert max(m["level"] for m in msgs) > 0.5
    beats = sum(m["beat"] for m in msgs)
    assert 5 <= beats <= 9  # 8 kicks in 4 s at 120 bpm
    assert not feed.wanted  # the stream stopped the capture when it ended


# -- the platform boundary -----------------------------------------------------------
def test_macos_audio_comes_from_the_app():
    assert macos.create_audio_source() is FEED is audiofeed.FEED
    assert macos.audio_from_app() is True
    assert win.audio_from_app() is False


def test_the_boundary_says_where_audio_comes_from(monkeypatch):
    monkeypatch.setattr(plat, "_impl", lambda: macos)
    assert plat.audio_from_app() is True
    monkeypatch.setattr(plat, "_impl", lambda: win)
    assert plat.audio_from_app() is False


# -- the /audio-in WebSocket ---------------------------------------------------------
def make_app(tmp_path, feed, audio_enabled=True):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": audio_enabled}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    # Always active (no track needed): the factory takes no `active`.
    app = create_app(engine, hub, "127.0.0.1", 8931,
                     audio_stream_factory=lambda: audio.audio_stream(source=feed),
                     audio_feed=feed, audio_from_app=True)
    return app, engine


def recv(ws):
    return json.loads(ws.receive_text())


def skip_snapshot(ws):
    for _ in range(7):
        recv(ws)


def test_audio_in_drives_the_audio_messages(tmp_path):
    feed = AppAudioFeed()
    app, engine = make_app(tmp_path, feed)
    tone = 0.5 * np.sin(2 * math.pi * 440 * np.arange(1600) / SAMPLE_RATE)
    with TestClient(app) as client:
        assert engine.audio_state() == "unavailable"  # no app feeding audio
        with client.websocket_connect("/audio-in") as app_ws:
            assert recv(app_ws) == audio_capture_msg(False)  # no view connected yet
            assert engine.audio_state() == "on"
            with client.websocket_connect("/ws") as view:
                skip_snapshot(view)
                assert recv(app_ws) == {"v": 1, "type": "audio_capture", "on": True}
                app_ws.send_text(json.dumps({"v": 1, "type": "audio_capture_state", "state": "capturing"}))
                levels = []
                for _ in range(60):
                    app_ws.send_bytes(f32(tone))
                    msg = recv(view)
                    if msg["type"] == "audio":
                        levels.append(msg["level"])
                        if msg["level"] > 0.5:
                            break
                assert levels and max(levels) > 0.5
            assert recv(app_ws) == audio_capture_msg(False)  # last view gone: stop capturing
            app_ws.send_text(json.dumps({"v": 1, "type": "audio_capture_state", "state": "denied"}))
            app_ws.send_text("not json")  # ignored
            deadline = time.monotonic() + 2
            while feed.state != "denied" and time.monotonic() < deadline:
                time.sleep(0.01)
            assert engine.audio_state() == "unavailable"
        deadline = time.monotonic() + 2
        while feed.connected and time.monotonic() < deadline:
            time.sleep(0.01)
        assert not feed.connected


def test_audio_in_refuses_web_pages(tmp_path):
    app, _ = make_app(tmp_path, AppAudioFeed())
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/audio-in", headers={"origin": "https://example.com"}) as ws:
                ws.receive_text()


def test_audio_off_wins_over_the_feed(tmp_path):
    feed = AppAudioFeed()
    feed.attach(lambda on: None)
    app, engine = make_app(tmp_path, feed, audio_enabled=False)
    assert engine.audio_state() == "off"


def test_platforms_that_capture_themselves_ignore_the_feed(tmp_path):
    path = tmp_path / "config.json"
    path.write_text("{}")
    engine = Engine(Config(path), lambda msg: None, cache_dir=tmp_path / "cache")
    create_app(engine, Hub(), "127.0.0.1", 8931, audio_stream_factory=lambda: None,
               audio_feed=AppAudioFeed(), audio_from_app=False)
    assert engine.audio_state() == "on"  # Windows: no app needed
