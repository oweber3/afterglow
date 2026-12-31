"""Server: audio broadcasting (fake audio source) and the slow-client rule."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.protocol import audio_msg
from afterglow.server import DEV_ORIGINS_ENV, Hub, create_app, origin_allowed


class FakeAudio:
    """Stream factory: yields audio frames quickly; records starts and stops."""

    def __init__(self, fail=False):
        self.fail = fail
        self.starts = 0
        self.stops = 0
        self.lock = threading.Lock()

    def __call__(self):
        return self._stream()

    async def _stream(self):
        with self.lock:
            self.starts += 1
        try:
            n = 0
            while True:
                await asyncio.sleep(0.01)
                if self.fail:
                    raise RuntimeError("fake capture failure")
                n += 1
                yield audio_msg((n % 10) / 10, n % 15 == 0)
        finally:
            with self.lock:
                self.stops += 1


def wait_until(pred, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.01)
    return False


def make_app(tmp_path, audio, audio_enabled=True):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": audio_enabled}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    return create_app(engine, hub, "127.0.0.1", 8765, audio_stream_factory=audio), engine


def recv(ws):
    return json.loads(ws.receive_text())


def test_audio_flows_only_while_clients_are_connected(tmp_path):
    audio = FakeAudio()
    app, _ = make_app(tmp_path, audio)
    with TestClient(app) as client:
        time.sleep(0.1)
        assert audio.starts == 0  # nobody connected: no capture
        with client.websocket_connect("/ws") as a, client.websocket_connect("/ws") as b:
            for ws in (a, b):
                types = [recv(ws)["type"] for _ in range(7)]
                assert types == ["track", "lyrics", "playback", "settings", "monitors", "status", "playback"]
            for ws in (a, b):
                frames = [recv(ws) for _ in range(10)]
                assert all(f["type"] == "audio" and f["v"] == 1 for f in frames)
                assert all(set(f) == {"v", "type", "level", "beat"} for f in frames)
            assert audio.starts == 1  # one capture shared by every client
        assert wait_until(lambda: audio.stops == 1)  # last client gone: stopped
        assert not app.state.audio.running
        with client.websocket_connect("/ws") as c:  # and starts again
            for _ in range(7):
                recv(c)
            assert recv(c)["type"] == "audio"
            assert audio.starts == 2
    assert wait_until(lambda: audio.stops == 2)


def test_ws_catch_up_always_sends_fresh_playback(tmp_path):
    app, engine = make_app(tmp_path, FakeAudio())
    real = engine.snapshot
    calls = []

    def snapshot():
        msgs = real()
        calls.append(1)
        if len(calls) == 2:  # something happened while the first was being sent
            msgs[2] = {**msgs[2], "marker": "fresh"}
        return msgs

    engine.snapshot = snapshot
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            got = [recv(ws) for _ in range(7)]
            assert [m["type"] for m in got[:6]] == ["track", "lyrics", "playback", "settings", "monitors", "status"]
            assert got[6]["type"] == "playback" and got[6].get("marker") == "fresh"


def test_audio_enabled_false_sends_no_audio(tmp_path):
    audio = FakeAudio()
    app, _ = make_app(tmp_path, audio, audio_enabled=False)
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            for _ in range(7):
                recv(ws)
            time.sleep(0.2)
            assert audio.starts == 0


def test_audio_enabled_hot_reload(tmp_path):
    audio = FakeAudio()
    app, engine = make_app(tmp_path, audio, audio_enabled=True)
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            for _ in range(7):
                recv(ws)
            assert recv(ws)["type"] == "audio"
            engine.config.path.write_text(json.dumps({"audio_enabled": False}))
            engine._config_mtime = -1
            client.portal.call(engine.sync_monitors, [])
            assert wait_until(lambda: audio.stops == 1)


def test_capture_failure_never_takes_the_server_down(tmp_path, caplog, monkeypatch):
    from afterglow import server as S

    monkeypatch.setattr(S, "AUDIO_RETRY_MIN_S", 3600.0)  # one attempt during the test
    audio = FakeAudio(fail=True)
    app, _ = make_app(tmp_path, audio)
    with caplog.at_level(logging.ERROR, logger="afterglow.server"):
        with TestClient(app) as client:
            with client.websocket_connect("/ws") as ws:
                for _ in range(7):
                    recv(ws)
                assert wait_until(lambda: app.state.audio.failed)
            with client.websocket_connect("/ws") as ws:  # still serving, no retry storm
                assert [recv(ws)["type"] for _ in range(6)][0] == "track"
            assert client.get("/shared/client.js").status_code == 200
    # A new client is a fresh attempt (the second still fails, so nothing runs on):
    # the failure is no longer latched for the lifetime of the backend (AG16).
    assert audio.starts == 2
    # Logged once at error level; the retry's own line is a debug one.
    assert len([r for r in caplog.records if "audio capture failed" in r.getMessage()]) == 1
    assert app.state.audio.reason and "beat" in app.state.audio.reason  # the user is told why


def test_a_failed_audio_stream_is_retried_with_a_growing_wait(monkeypatch, caplog):
    """A transient capture failure used to disable the beat effects until the
    backend restarted (AG16)."""
    from afterglow import server as S

    monkeypatch.setattr(S, "AUDIO_RETRY_MIN_S", 0.02)
    monkeypatch.setattr(S, "AUDIO_RETRY_MAX_S", 0.05)

    async def go():
        attempts = []
        sent = []

        async def factory():
            attempts.append(len(attempts))
            if len(attempts) == 1:
                raise RuntimeError("the device went away")
            yield audio_msg(0.5, True)

        hub = Hub()
        hub.send_stream = sent.append  # what the pump broadcasts with
        pump = S.AudioPump(hub, lambda: True, factory)
        assert pump._retry_delay == S.AUDIO_RETRY_MIN_S
        with caplog.at_level(logging.ERROR, logger="afterglow.server"):
            task = asyncio.create_task(pump._run())
            try:
                for _ in range(300):
                    if len(attempts) >= 2 and not pump.failed:
                        break
                    await asyncio.sleep(0.01)
            finally:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        assert len(attempts) >= 2  # it tried again, without a restart
        assert pump.failed is False and pump.reason is None  # and it works again
        assert sent and sent[0]["type"] == "audio"
        # One error line for the failure; the retry says nothing at error level.
        assert len([r for r in caplog.records if "audio capture failed" in r.getMessage()]) == 1

    asyncio.run(asyncio.wait_for(go(), 5))


def test_missing_system_audio_says_why_in_the_status(tmp_path):
    """The Mac refusing (or failing) system audio was explained only in the log
    and the docs (AG20)."""
    from afterglow.audiofeed import AppAudioFeed

    feed = AppAudioFeed()
    handle = feed.attach(lambda on: None)  # the desktop app is connected
    feed.set_state("denied")
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": True}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    create_app(engine, hub, "127.0.0.1", 8765, audio_from_app=True, audio_feed=feed)
    assert engine.audio_state() == "unavailable"
    st = engine._status_msg()
    assert "Screen & System Audio Recording" in st["audio_reason"]
    assert "System Settings" in st["audio_reason"]
    feed.set_state("failed")
    assert "failed" in engine._status_msg()["audio_reason"]
    feed.set_state("capturing")
    assert engine.audio_state() == "on" and engine._status_msg()["audio_reason"] is None
    feed.detach(handle)  # no app: the reason names the app
    assert engine.audio_state() == "unavailable"
    assert "Afterglow app" in engine._status_msg()["audio_reason"]
    engine.config.data["audio_enabled"] = False
    assert engine.audio_state() == "off" and engine._status_msg()["audio_reason"] is None


def test_audio_module_is_loaded_off_the_event_loop(monkeypatch):
    import sys
    import types

    from afterglow import audio, server

    assert asyncio.run(server.load_audio_stream()) is audio.audio_stream

    class SlowModule(types.ModuleType):  # an import that never finishes in time
        def __getattr__(self, name):
            time.sleep(1.0)
            raise AttributeError(name)

    monkeypatch.setitem(sys.modules, "afterglow.audio", SlowModule("afterglow.audio"))
    # The successful load above is remembered (a stuck one is shared, see
    # AudioImport): this is a fresh attempt to time out on.
    monkeypatch.setattr(server, "_AUDIO_IMPORT", server.AudioImport())

    async def go():
        t0 = time.monotonic()
        ticks = 0

        async def ticker():  # the loop keeps running meanwhile
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1

        tick_task = asyncio.create_task(ticker())
        try:
            await server.load_audio_stream(timeout_s=0.3)
        except server.AudioUnavailable as e:
            assert "took over" in str(e)
        else:
            raise AssertionError("expected AudioUnavailable")
        finally:
            tick_task.cancel()
        assert time.monotonic() - t0 < 1.5 and ticks >= 10

    asyncio.run(go())


def test_a_hung_audio_import_keeps_one_thread_however_often_it_is_retried(monkeypatch):
    """Every retry of a load that hangs started its own thread, so a slow import
    plus four fault injections left four blocked workers (AG16)."""
    import pytest

    from afterglow import server as S

    def import_threads() -> set:
        return {t for t in threading.enumerate() if t.name == "afterglow-audio-import"}

    gate = threading.Event()
    imports = []

    def hang():
        imports.append(1)
        gate.wait(5)  # a DLL or COM load that never returns
        return "the audio stream factory"

    async def go():
        before = set(import_threads())  # another test's import may still be running
        monkeypatch.setattr(S, "stdin_read_pending", lambda *a: False)
        monkeypatch.setattr(S, "_AUDIO_IMPORT", S.AudioImport(hang))
        for _ in range(4):  # four timed-out attempts
            with pytest.raises(S.AudioUnavailable):
                await S.load_audio_stream(timeout_s=0.05)
            assert len(imports) == 1  # the same import, waited on again
            assert len(import_threads() - before) == 1
        gate.set()  # the stuck import finishes at last
        for _ in range(200):
            if not S._AUDIO_IMPORT.loading:
                break
            await asyncio.sleep(0.01)
        # The finished import serves the retry: nothing is imported again.
        assert await S.load_audio_stream(timeout_s=0.01) == "the audio stream factory"
        assert len(imports) == 1
        assert not import_threads() - before  # nothing left blocked

    asyncio.run(go())


# The reader uses os.read, not sys.stdin: a daemon thread still blocked inside
# sys.stdin.buffer.read() holds the BufferedReader's lock, and closing stdin at
# interpreter shutdown then dies with "Fatal Python error: _enter_buffered_busy"
# (a python.exe Application Error dialog, exit code 0xC0000005). The child also
# waits for its reader (and the probe) to see EOF before it exits.
PROBE_CHILD = r"""
import os, sys, threading, time
from afterglow.server import stdin_read_pending
reader = None
if sys.argv[1] == "reader":
    def read():
        try:
            while os.read(0, 4096):
                pass
        except OSError:
            pass
    # Non-daemon: Python waits for it at exit; os.read returns EOF when the parent closes the pipe.
    reader = threading.Thread(target=read)
    reader.start()
    time.sleep(0.3)
print(stdin_read_pending(0.5), flush=True)
if reader is not None:
    reader.join(10)  # the parent closes our stdin after reading the line above
    time.sleep(0.1)  # and the probe's PeekNamedPipe returns with it
"""


def test_stdin_probe_detects_a_blocked_reader_on_a_stdin_pipe():
    import os
    import subprocess
    import sys

    import pytest

    if os.name != "nt":
        pytest.skip("Windows only")
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    results = {}
    for mode in ("reader", "none"):
        p = subprocess.Popen([sys.executable, "-X", "faulthandler", "-c", PROBE_CHILD, mode], cwd=root,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        line = p.stdout.readline().decode().strip()  # stdin stays open meanwhile
        p.stdin.close()
        try:
            code = p.wait(20)
        finally:
            if p.poll() is None:
                p.kill()
        err = p.stderr.read().decode(errors="replace")
        p.stdout.close()
        p.stderr.close()
        # A clean exit, not a crash at shutdown (0xC0000005 / Fatal Python error)
        assert code == 0 and "Fatal Python error" not in err, (mode, code, err)
        results[mode] = line
    assert results == {"reader": "True", "none": "False"}


def test_audio_is_skipped_when_stdin_is_being_read(monkeypatch):
    from afterglow import server

    monkeypatch.setattr(server, "stdin_read_pending", lambda timeout_s=0: True)

    async def go():
        try:
            await server.load_audio_stream()
        except server.AudioUnavailable as e:
            assert "backend_guard" in str(e)
        else:
            raise AssertionError("expected AudioUnavailable")

    asyncio.run(go())


def test_audio_that_cannot_load_is_skipped_and_the_server_keeps_going(tmp_path, monkeypatch, caplog):
    from afterglow import server

    async def never(timeout_s=0):
        raise server.AudioUnavailable("loading the audio module took too long")

    monkeypatch.setattr(server, "load_audio_stream", never)
    app, _ = make_app(tmp_path, None)
    with caplog.at_level(logging.ERROR, logger="afterglow.server"):
        with TestClient(app) as client:
            for _ in range(2):
                with client.websocket_connect("/ws") as ws:
                    assert [recv(ws)["type"] for _ in range(6)][-1] == "status"
                    assert wait_until(lambda: app.state.audio.failed)
    assert len([r for r in caplog.records if "audio unavailable" in r.getMessage()]) == 1


class FakeWS:
    def __init__(self, slow=False):
        self.slow = slow
        self.got = []
        self.release = asyncio.Event()

    async def send_text(self, text):
        if self.slow:
            await self.release.wait()
        self.got.append(json.loads(text))


async def wait_loop_until(pred, timeout=5.0):
    """Run the event loop until `pred` holds, without sleeping a fixed time.

    The stream sends are tasks (Hub.send_stream), so "it has arrived" is a condition on those
    tasks finishing, not a number of milliseconds: the frame is in `got` before `_busy` is
    cleared, so waiting for the client to be free from `_busy` is enough, however loaded the
    machine is."""
    end = time.monotonic() + timeout
    while not pred():
        assert time.monotonic() < end, "a stream frame never went out"
        await asyncio.sleep(0)


def test_slow_client_drops_audio_frames_and_does_not_stall_others():
    async def go():
        hub = Hub()
        fast, slow = FakeWS(), FakeWS(slow=True)
        hub.add(fast)
        hub.add(slow)
        for i in range(10):
            hub.send_stream(audio_msg(i / 10, False))
            await wait_loop_until(lambda: fast not in hub._busy)  # this frame reached it
        assert [m["level"] for m in fast.got] == [round(i / 10, 3) for i in range(10)]
        assert slow.got == []  # the slow one is stuck on frame 0...
        slow.release.set()
        await wait_loop_until(lambda: slow not in hub._busy)
        assert [m["level"] for m in slow.got] == [0.0]  # ...and nothing queued behind it
        hub.send_stream(audio_msg(0.5, True))
        await wait_loop_until(lambda: slow not in hub._busy and fast not in hub._busy)
        assert slow.got[-1]["level"] == 0.5 and fast.got[-1]["level"] == 0.5

    asyncio.run(go())


def test_broadcast_drops_a_client_that_stopped_reading(monkeypatch):
    from afterglow import server

    monkeypatch.setattr(server, "SEND_TIMEOUT_S", 0.1)

    class Stuck(FakeWS):
        closed = False

        async def close(self, code=1000):
            self.closed = True

    async def go():
        hub = Hub()
        fast, stuck = FakeWS(), Stuck(slow=True)
        hub.add(fast)
        hub.add(stuck)
        t0 = time.monotonic()
        await hub.broadcast({"v": 1, "type": "settings"})
        # It gives up on the stuck one after SEND_TIMEOUT_S instead of waiting for it: the only
        # slow thing in here is that timer, so a loaded machine cannot change the outcome.
        assert time.monotonic() - t0 < 3.0
        assert fast.got and stuck not in hub.clients
        await wait_loop_until(lambda: stuck.closed)
        await hub.broadcast({"v": 1, "type": "track"})  # no longer waits on it
        assert len(fast.got) == 2

    asyncio.run(go())


def test_failed_stream_send_removes_client():
    class Broken:
        async def send_text(self, text):
            raise RuntimeError("closed")

    async def go():
        hub = Hub()
        changes = []
        hub.on_clients_changed(lambda: changes.append(len(hub.clients)))
        hub.add(Broken())
        hub.send_stream(audio_msg(0.1, False))
        await wait_loop_until(lambda: changes == [1, 0])
        assert hub.clients == {}

    asyncio.run(go())


def test_ws_protocol_ignores_a_client_already_closing_at_shutdown(monkeypatch):
    from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol
    from websockets.exceptions import InvalidState

    from afterglow.server import ws_protocol

    cls = ws_protocol()
    assert issubclass(cls, WebSocketsSansIOProtocol)
    calls = []

    def closing(self):
        calls.append(self)
        raise InvalidState("connection is closing")

    monkeypatch.setattr(WebSocketsSansIOProtocol, "shutdown", closing)
    conn = object.__new__(cls)
    conn.transport = type("T", (), {"closed": False, "close": lambda self: setattr(self, "closed", True)})()
    conn.shutdown()  # used to abort uvicorn's shutdown half-way
    assert calls == [conn] and conn.transport.closed


def test_web_files_revalidate_and_art_stays_immutable(tmp_path):
    app, engine = make_app(tmp_path, FakeAudio(), audio_enabled=False)
    (engine.art_dir / "0123456789ab.jpg").write_bytes(b"\xff\xd8made-up\xff\xd9")
    with TestClient(app) as client:
        for url in ("/views/album/album.js", "/views/album/", "/shared/client.js"):
            r = client.get(url)
            assert r.status_code == 200 and r.headers["cache-control"] == "no-cache", url
        etag = client.get("/views/album/album.js").headers["etag"]
        r = client.get("/views/album/album.js", headers={"If-None-Match": etag})
        assert r.status_code == 304  # revalidation stays cheap
        r = client.get("/art/0123456789ab.jpg")
        assert r.status_code == 200
        assert r.headers["cache-control"] == "public, max-age=31536000, immutable"


# -- motion artwork (unofficial) -------------------------------------------------
def make_motion_app(tmp_path, on=True):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": False, "motion_artwork": on, "motion_backgrounds": True}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    motion = tmp_path / "cache" / "motion"
    motion.mkdir(parents=True)
    video = bytes(range(256)) * 40  # 10240 made-up bytes
    (motion / "123-square.mp4").write_bytes(video)
    (motion / "999-square.mp4").write_bytes(video)  # on disk, not in the index
    (motion / "index.json").write_text(json.dumps({"version": 1, "queries": {}, "albums": {
        "123": {"name": "Made Up", "artist": "Nobody", "variants": {"square": "123-square.mp4"},
                "fetched_at": 1}}}))
    (motion / "token.json").write_text('{"token": "not-a-real-token", "exp": 1}')
    return create_app(engine, hub, "127.0.0.1", 8765), engine, video


def test_motion_files_served_with_range(tmp_path):
    app, _, video = make_motion_app(tmp_path)
    with TestClient(app) as client:
        r = client.get("/motion/123-square.mp4")
        assert r.status_code == 200 and r.content == video
        assert r.headers["content-type"] == "video/mp4"
        assert "max-age=31536000" in r.headers["cache-control"]
        assert r.headers.get("accept-ranges") == "bytes"
        r = client.get("/motion/123-square.mp4", headers={"Range": "bytes=100-199"})
        assert r.status_code == 206 and r.content == video[100:200]
        assert r.headers["content-range"] == f"bytes 100-199/{len(video)}"


def test_motion_rejects_unknown_names_and_traversal(tmp_path):
    app, _, _ = make_motion_app(tmp_path)
    with TestClient(app) as client:
        for bad in ("999-square.mp4", "index.json", "token.json", "..%2Findex.json",
                    "..%5C123-square.mp4", "%2E%2E%2Fconfig.json", "123-square.MP4", "x.mp4"):
            assert client.get(f"/motion/{bad}").status_code == 404, bad
        assert client.get("/motion/../config.json").status_code == 404


def test_motion_not_served_while_the_setting_is_off(tmp_path):
    app, _, _ = make_motion_app(tmp_path, on=False)
    with TestClient(app) as client:
        assert client.get("/motion/123-square.mp4").status_code == 404


def test_audio_pump_passes_active_only_to_factories_that_take_it():
    from afterglow.server import AudioPump

    seen = []

    async def with_active(active=None):
        seen.append(("with", active() if active else None))
        if False:
            yield {}

    async def without_active():
        seen.append(("without", None))
        if False:
            yield {}

    async def run(factory, active):
        hub = Hub()
        pump = AudioPump(hub, lambda: True, factory, active=active)
        await pump._run()

    asyncio.run(run(with_active, lambda: False))
    asyncio.run(run(without_active, lambda: False))
    asyncio.run(run(with_active, None))
    assert seen == [("with", False), ("without", None), ("with", None)]


def test_audio_capture_is_active_only_while_a_track_is_loaded(tmp_path):
    from afterglow import server as S

    captured = {}
    real = S.AudioPump.__init__

    def spy(self, hub, enabled, stream_factory=None, active=None, **kwargs):
        captured["active"] = active
        captured.update(kwargs)
        real(self, hub, enabled, stream_factory, active, **kwargs)

    S.AudioPump.__init__ = spy
    try:
        engine = Engine(Config(tmp_path / "config.json"), lambda msg: None, cache_dir=tmp_path / "cache")
        create_app(engine, Hub(), "127.0.0.1", 0)
    finally:
        S.AudioPump.__init__ = real
    assert captured["active"] is not None
    # The lights get every frame and can keep the audio running.
    assert callable(captured["listener"]) and captured["wanted"]() is False
    engine.track = None
    assert captured["active"]() is False
    engine.track = object()
    assert captured["active"]() is True


def test_health_identifies_afterglow(tmp_path, monkeypatch):
    from afterglow import __version__

    # The desktop app reuses a server on its port only if its app and build match.
    monkeypatch.delenv("AFTERGLOW_BUILD_ID", raising=False)
    app, _ = make_app(tmp_path, FakeAudio(), audio_enabled=False)
    with TestClient(app) as client:
        r = client.get("/health")
        body = r.json()
        assert r.status_code == 200
        assert body["app"] == "afterglow"
        assert body["version"] == __version__
        assert isinstance(body["build"], str) and body["build"].startswith(f"source:{__version__}:")

    monkeypatch.setenv("AFTERGLOW_BUILD_ID", "packaged:0.9.0:123")
    app, _ = make_app(tmp_path, FakeAudio(), audio_enabled=False)
    with TestClient(app) as client:
        r = client.get("/health")
        assert r.status_code == 200
        assert r.json() == {"app": "afterglow", "version": __version__, "build": "packaged:0.9.0:123"}


# -- origin check: only this backend's own pages (plus clients with no Origin) --
def test_origin_own_pages_allowed_in_every_spelling():
    for o in ("http://127.0.0.1:8765", "http://localhost:8765", "http://[::1]:8765"):
        assert origin_allowed(o, "127.0.0.1", 8765, extra="")
    assert origin_allowed("http://192.168.1.5:8765", "192.168.1.5", 8765, extra="")
    assert origin_allowed("http://[::1]:9000", "::1", 9000, extra="")


def test_origin_other_local_ports_refused():
    for o in ("http://127.0.0.1:8000", "http://localhost:3000", "http://[::1]:5173",
              "http://127.0.0.1", "http://localhost", "https://127.0.0.1:8765",
              "http://127.0.0.1:87650"):
        assert not origin_allowed(o, "127.0.0.1", 8765, extra=""), o


def test_origin_internet_and_null_refused():
    for o in ("https://evil.example", "http://evil.example:8765", "http://127.0.0.1.evil.example",
              "http://127.0.0.1:8765.evil.example", "null", "file://", ""):
        assert not origin_allowed(o, "127.0.0.1", 8765, extra=""), o


def test_origin_none_allowed():
    assert origin_allowed(None, "127.0.0.1", 8765, extra="")


def test_dev_origins_opt_in(monkeypatch):
    monkeypatch.delenv(DEV_ORIGINS_ENV, raising=False)
    assert not origin_allowed("http://127.0.0.1:5173", "127.0.0.1", 8765)
    monkeypatch.setenv(DEV_ORIGINS_ENV, " http://127.0.0.1:5173/ , http://localhost:3000")
    assert origin_allowed("http://127.0.0.1:5173", "127.0.0.1", 8765)
    assert origin_allowed("http://localhost:3000", "127.0.0.1", 8765)
    assert not origin_allowed("http://localhost:3001", "127.0.0.1", 8765)
    assert not origin_allowed("null", "127.0.0.1", 8765)


def _ws_accepted(app, path, origin):
    headers = {"origin": origin} if origin is not None else {}
    with TestClient(app) as client:
        try:
            with client.websocket_connect(path, headers=headers) as ws:
                if path == "/ws":
                    ws.receive_text()
            return True
        except WebSocketDisconnect:
            return False


def test_ws_and_audio_in_enforce_the_origin_rule(tmp_path, monkeypatch):
    monkeypatch.delenv(DEV_ORIGINS_ENV, raising=False)
    app, _ = make_app(tmp_path, FakeAudio(), audio_enabled=False)
    for path in ("/ws", "/audio-in"):
        assert _ws_accepted(app, path, None)
        assert _ws_accepted(app, path, "http://127.0.0.1:8765")
        assert _ws_accepted(app, path, "http://localhost:8765")
        assert not _ws_accepted(app, path, "http://localhost:3000")
        assert not _ws_accepted(app, path, "https://evil.example")
        assert not _ws_accepted(app, path, "null")


def test_the_audio_stream_is_given_the_songs_tempo_hint(tmp_path):
    from afterglow.server import AudioPump

    got = {}

    async def stream(active=None, tempo_hint=None):
        got["hint"] = tempo_hint
        yield {"v": 1, "type": "audio", "level": 0.0, "beat": False}

    async def run():
        pump = AudioPump(Hub(), lambda: True, stream, tempo_hint=lambda: 123.0)
        await pump._stream()

    asyncio.run(run())
    assert got["hint"]() == 123.0

def test_manual_launch_reports_the_same_source_stamp_as_electron(monkeypatch):
    from pathlib import Path
    from afterglow import server

    monkeypatch.delenv(server.BUILD_ID_ENV, raising=False)
    directory = Path(server.__file__).resolve().parent
    latest = max(p.stat().st_mtime_ns for p in directory.rglob("*.py")) // 1_000_000
    assert server._build_id().endswith(f":{latest}")
