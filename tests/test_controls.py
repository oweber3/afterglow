"""Playback control: the real MediaReader and Engine against a fake SMTC
session manager. No real media session is used or touched. Song data is made up."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import sys

import pytest

if sys.platform != "win32":
    pytest.skip("the Windows SMTC reader (afterglow/platform/windows/media.py)", allow_module_level=True)

from fastapi.testclient import TestClient  # noqa: E402

import afterglow.engine as engine_mod
from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.server import Hub, create_app
from afterglow.smtc import MediaReader, Status

import afterglow.platform.windows.media as media_mod  # noqa: E402

ALL = ("play_pause", "next", "previous", "seek", "shuffle", "repeat")
NO_PLAYBACK_CONTROLS = dict.fromkeys((*ALL, "volume"), False)


class FakeSeeker:
    """Stands in for scrubber.AppleMusicSeeker (Apple Music's progress slider).
    No test may reach the real one: it would move the real Apple Music."""

    def __init__(self, found=False, accepts=True):
        self.found = found
        self.accepts = accepts
        self.seeks = []
        self.closed = False

    def available(self):
        return self.found

    async def seek(self, position_ms):
        self.seeks.append(position_ms)
        return self.found and self.accepts

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def no_real_slider(monkeypatch):
    """Every reader in this file gets a FakeSeeker (slider not found unless a
    test says so), never the real UI Automation one."""
    seekers = []

    def make():
        seekers.append(FakeSeeker())
        return seekers[-1]

    monkeypatch.setattr(media_mod, "make_seeker", make)
    return seekers
DURATION_MS = 215_000


class FakeSession:
    """Behaves like GlobalSystemMediaTransportControlsSession for what the
    backend uses. `supported` controls are enabled and accepted; others are
    reported disabled and refused (False). `mode` "raise" / "hang" makes
    every control call fail / never finish."""

    def __init__(self, supported=ALL, shuffle=False, repeat=0, playing=True, mode="ok"):
        self.source_app_user_model_id = "AppleInc.AppleMusicWin_madeup!App"
        self.supported = set(supported)
        self.shuffle = shuffle
        self.repeat = repeat
        self.playing = playing
        self.position_ms = 30_000
        self.updated = datetime.now(timezone.utc)
        self.mode = mode
        self.calls = []

    # -- reading ----------------------------------------------------------
    async def try_get_media_properties_async(self):
        return SimpleNamespace(title="Paper Lanterns", artist="The Quiet Engines",
                               album_title="Static Gardens", thumbnail=None)

    def get_timeline_properties(self):
        return SimpleNamespace(start_time=timedelta(0), end_time=timedelta(milliseconds=DURATION_MS),
                               position=timedelta(milliseconds=self.position_ms),
                               last_updated_time=self.updated)

    def get_playback_info(self):
        on = lambda name: name in self.supported  # noqa: E731
        controls = SimpleNamespace(
            is_play_pause_toggle_enabled=on("play_pause"), is_next_enabled=on("next"),
            is_previous_enabled=on("previous"), is_playback_position_enabled=on("seek"),
            is_shuffle_enabled=on("shuffle"), is_repeat_enabled=on("repeat"))
        return SimpleNamespace(
            controls=controls,
            playback_status=Status.PLAYING if self.playing else Status.PAUSED,
            is_shuffle_active=self.shuffle if "shuffle" in self.supported else None,
            auto_repeat_mode=self.repeat if "repeat" in self.supported else None)

    # -- controls -----------------------------------------------------------
    async def _do(self, action, arg, effect):
        self.calls.append((action, arg))
        if self.mode == "raise":
            raise OSError("fake WinRT failure")
        if self.mode == "hang":
            await asyncio.Event().wait()
        if action not in self.supported:
            return False
        effect()
        self.updated = datetime.now(timezone.utc)
        return True

    def try_toggle_play_pause_async(self):
        def effect():
            self.playing = not self.playing
        return self._do("play_pause", None, effect)

    def try_skip_next_async(self):
        return self._do("next", None, lambda: None)

    def try_skip_previous_async(self):
        return self._do("previous", None, lambda: None)

    def try_change_playback_position_async(self, ticks):
        def effect():
            self.position_ms = ticks // 10_000
        return self._do("seek", ticks, effect)

    def try_change_shuffle_active_async(self, active):
        def effect():
            self.shuffle = active
        return self._do("shuffle", active, effect)

    def try_change_auto_repeat_mode_async(self, mode):
        def effect():
            self.repeat = mode
        return self._do("repeat", mode, effect)


class FakeManager:
    def __init__(self, session):
        self.session = session

    def get_sessions(self):
        return [self.session] if self.session else []

    def get_current_session(self):
        return self.session


def test_untimestamped_position_is_not_reused_across_tracks(monkeypatch):
    # Read the media properties on every poll (AG57 reuses them for a second):
    # this is about the stamp of a player that gives no time of its own.
    monkeypatch.setattr(media_mod, "PROPS_INTERVAL_MS", 0)
    session = FakeSession()
    session.updated = None  # this player gives no last-updated time
    session.position_ms = 0
    reader = MediaReader()
    reader._mgr = FakeManager(session)

    async def go():
        first = await reader.read()
        await asyncio.sleep(0.05)
        same = await reader.read()
        assert same.updated_at_ms == first.updated_at_ms  # unchanged position: same stamp
        session.try_get_media_properties_async = lambda: _props("Another Song")
        return first, await reader.read()

    async def _props(title):
        return SimpleNamespace(title=title, artist="The Quiet Engines", album_title="Static Gardens",
                               thumbnail=None)

    first, second = asyncio.run(go())
    assert second.updated_at_ms > first.updated_at_ms  # new track at position 0: fresh stamp


def test_a_poll_without_a_timeline_is_skipped_not_a_crash():
    session = FakeSession()
    reader = MediaReader()
    reader._mgr = FakeManager(session)
    session.get_timeline_properties = lambda: None  # seen once mid-song from Apple Music

    async def go():
        missing = await reader.read()
        del session.get_timeline_properties  # back to the class method
        return missing, await reader.read()

    missing, back = asyncio.run(go())
    assert missing is None
    assert back is not None and back.position_ms == session.position_ms


def test_a_winrt_failure_releases_its_session_manager(monkeypatch):
    """A manager that has gone bad fails every read (seen after sleep):
    release it so the next read asks for a fresh one instead of failing for the
    rest of the run (AG18)."""
    session = FakeSession()
    reader = MediaReader()
    reader._mgr = FakeManager(session)

    def boom():
        raise OSError("the media session went away")

    session.get_timeline_properties = boom

    async def go():
        with pytest.raises(OSError):
            await reader.read()
        assert reader._mgr is None
        del session.get_timeline_properties  # a healthy session again
        started = []

        async def start():
            started.append(True)
            reader._mgr = FakeManager(session)

        monkeypatch.setattr(reader, "start", start)
        snap = await reader.read()
        assert started == [True] and snap is not None and snap.title == "Paper Lanterns"

    asyncio.run(go())


def test_media_properties_are_not_reread_on_every_poll(monkeypatch):
    """The full metadata read is one WinRT round trip; the timeline and the
    playback info are cheap local properties, so the properties are reused
    while the track stands and read at once when it changes (AG57)."""
    session = FakeSession()
    reads = []
    titles = ["Paper Lanterns"]

    async def counted():
        reads.append(len(titles))
        return SimpleNamespace(title=titles[-1], artist="The Quiet Engines",
                               album_title="Static Gardens", thumbnail=None)

    def timeline():
        return SimpleNamespace(start_time=timedelta(0), end_time=timedelta(milliseconds=DURATION_MS),
                               position=timedelta(milliseconds=session.position_ms),
                               last_updated_time=session.updated)

    session.try_get_media_properties_async = counted
    session.get_timeline_properties = timeline
    reader = MediaReader()
    reader._mgr = FakeManager(session)

    async def go():
        await reader.read()
        assert len(reads) == 1  # the first read has nothing to reuse
        for _ in range(3):  # the four polls a second the engine does
            session.position_ms += 250
            await reader.read()
        assert len(reads) == 1  # ... and one metadata read, not four
        # A new track: its position starts over, so the properties are re-read
        # in the same poll that first sees it (no stale title or cover).
        titles.append("Another Song")
        session.position_ms = 0
        snap = await reader.read()
        assert snap.title == "Another Song" and len(reads) == 2
        # Long-lived track: the properties are refreshed now and then anyway.
        monkeypatch.setattr(media_mod, "PROPS_INTERVAL_MS", 0)
        session.position_ms += 250
        snap = await reader.read()
        assert snap.title == "Another Song" and len(reads) == 3

    asyncio.run(go())


def test_the_properties_are_reread_when_the_timeline_stops_being_continuous():
    """The one-second cache paired the old song's title and cover with the new
    timeline when a skip left the same position and length, or when the position
    jumped ahead: a change continuous playback can't explain must re-read
    (AG57)."""
    session = FakeSession()
    reads = []
    titles = ["Paper Lanterns"]

    async def counted():
        reads.append(len(titles))
        return SimpleNamespace(title=titles[-1], artist="The Quiet Engines",
                               album_title="Static Gardens", thumbnail=None)

    def timeline():
        return SimpleNamespace(start_time=timedelta(0), end_time=timedelta(milliseconds=DURATION_MS),
                               position=timedelta(milliseconds=session.position_ms),
                               last_updated_time=session.updated)

    session.try_get_media_properties_async = counted
    session.get_timeline_properties = timeline
    reader = MediaReader()
    reader._mgr = FakeManager(session)

    async def go():
        await reader.read()
        assert len(reads) == 1
        # Continuous playback, however fast the polls come: one read.
        for _ in range(3):
            session.position_ms += 250
            session.updated += timedelta(milliseconds=250)  # the timeline's own time moves with it
            await reader.read()
        assert len(reads) == 1
        # A same-position skip: the new song starts where the old one was, with
        # the same length, and the timeline is reported again.
        titles.append("Another Song")
        session.updated += timedelta(milliseconds=250)
        snap = await reader.read()
        assert snap.title == "Another Song" and len(reads) == 2
        # A forward jump (the user dragged the slider): the position moved far
        # more than the timeline's own timestamp did.
        titles.append("A Third Song")
        session.position_ms += 30_000
        snap = await reader.read()
        assert snap.title == "A Third Song" and len(reads) == 3
        # A play/pause toggles the status, so the properties are read again too.
        titles.append("Still The Third Song")
        session.playing = False
        session.position_ms += 250
        session.updated += timedelta(milliseconds=250)
        snap = await reader.read()
        assert snap.title == "Still The Third Song" and len(reads) == 4

    asyncio.run(go())


def make(tmp_path, session):
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    async def no_lyrics(*args, **kwargs):
        return SimpleNamespace(status="not_found", lines=[], plain=None)

    engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                    lyrics_fetcher=no_lyrics)
    engine.reader = MediaReader()
    engine.reader._mgr = FakeManager(session)
    return engine, sent


def run(coro):
    asyncio.run(asyncio.wait_for(coro, 10))


def playbacks(sent):
    return [m for m in sent if m["type"] == "playback"]


# -- reading what the player supports ---------------------------------------
def test_playback_reports_controls_shuffle_and_repeat(tmp_path):
    async def go():
        session = FakeSession(supported=("play_pause", "next", "shuffle", "repeat"), shuffle=True, repeat=2)
        engine, sent = make(tmp_path, session)
        await engine.poll_media()
        pb = playbacks(sent)[-1]
        assert pb["controls"] == {"play_pause": True, "next": True, "previous": False,
                                  "seek": False, "shuffle": True, "repeat": True, "volume": False}
        assert pb["shuffle"] is True and pb["repeat"] == "list"
        # A change of what's supported or of the state is pushed at once, not at the heartbeat.
        session.supported.add("seek")
        session.repeat = 1
        n = len(playbacks(sent))
        await engine.poll_media()
        assert len(playbacks(sent)) == n + 1
        pb = playbacks(sent)[-1]
        assert pb["controls"]["seek"] is True and pb["repeat"] == "track"

    run(go())


def test_unreported_shuffle_and_repeat_are_null(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeSession(supported=("play_pause",)))
        await engine.poll_media()
        pb = playbacks(sent)[-1]
        assert pb["shuffle"] is None and pb["repeat"] is None
        assert pb["controls"]["play_pause"] and not pb["controls"]["seek"]

    run(go())


def test_no_session_means_no_controls(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "NOTHING_PLAYING_GRACE_MS", 0)

    async def go():
        session = FakeSession(shuffle=True, repeat=1)
        engine, sent = make(tmp_path, session)
        await engine.poll_media()
        assert playbacks(sent)[-1]["controls"]["seek"] is True
        engine.reader._mgr.session = None  # the player closed
        await engine.poll_media()
        pb = playbacks(sent)[-1]
        assert pb["track_id"] is None and pb["playing"] is False
        assert pb["controls"] == NO_PLAYBACK_CONTROLS
        assert pb["shuffle"] is None and pb["repeat"] is None
        assert engine.snapshot()[2]["controls"] == NO_PLAYBACK_CONTROLS
        # A fresh engine with no session at all.
        engine2, _ = make(tmp_path, None)
        snap = engine2.snapshot()[2]
        assert snap["controls"] == NO_PLAYBACK_CONTROLS and snap["shuffle"] is None
        assert await engine2.reader.control("play_pause") is False

    run(go())


# -- every action -------------------------------------------------------------
@pytest.mark.parametrize("action,position,expected", [
    ("play_pause", None, ("play_pause", None)),
    ("next", None, ("next", None)),
    ("previous", None, ("previous", None)),
    ("seek", 61_234, ("seek", 61_234 * 10_000)),  # 100 ns ticks
    ("shuffle", None, ("shuffle", True)),  # off -> on
    ("repeat", None, ("repeat", 2)),  # none -> list
])
def test_each_action_calls_the_session(tmp_path, action, position, expected):
    async def go():
        session = FakeSession()
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        task = engine.request_control(action, position)
        assert task is not None
        await task
        assert session.calls == [expected]

    run(go())


def test_shuffle_toggles_and_repeat_cycles(tmp_path):
    async def go():
        session = FakeSession(shuffle=False, repeat=0)
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        for _ in range(2):
            await engine.request_control("shuffle")
        assert [a for _, a in session.calls] == [True, False]
        session.calls.clear()
        for _ in range(3):
            await engine.request_control("repeat")
        assert [a for _, a in session.calls] == [2, 1, 0]  # none -> list -> track -> none
        assert session.repeat == 0

    run(go())


def test_seek_is_clamped_and_bad_requests_are_ignored(tmp_path):
    async def go():
        session = FakeSession()
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        await engine.request_control("seek", 10_000_000)
        await engine.request_control("seek", -5000)
        await engine.request_control("seek", 1500.7)
        assert [t for _, t in session.calls] == [DURATION_MS * 10_000, 0, 1500 * 10_000]
        for action, pos in (("seek", None), ("seek", "soon"), ("seek", True), ("seek", float("nan")),
                            ("rewind", None), (None, None), (["play_pause"], None)):
            assert engine.request_control(action, pos) is None, (action, pos)
        await asyncio.sleep(0.01)
        assert len(session.calls) == 3

    run(go())


# -- results ----------------------------------------------------------------------
def test_play_pause_pushes_playback_promptly(tmp_path):
    """With the real polling loop: the new state is out well before the 2 s heartbeat."""
    async def go():
        session = FakeSession(playing=True)
        engine, sent = make(tmp_path, session)
        loop_task = asyncio.create_task(engine._media_loop())
        try:
            for _ in range(100):
                await asyncio.sleep(0.01)
                if playbacks(sent):
                    break
            assert playbacks(sent)[-1]["playing"] is True
            engine._last_playback_sent_ms = engine_mod.now_ms()  # heartbeat just went out
            for want in (False, True):
                t0 = time.monotonic()
                await engine.request_control("play_pause")
                while not (playbacks(sent) and playbacks(sent)[-1]["playing"] is want):
                    await asyncio.sleep(0.005)
                    assert time.monotonic() - t0 < 0.5, "playback not pushed promptly"
            # seek: the new position goes out promptly too
            t0 = time.monotonic()
            await engine.request_control("seek", 120_000)
            while not (playbacks(sent) and abs(playbacks(sent)[-1]["position_ms"] - 120_000) < 700):
                await asyncio.sleep(0.005)
                assert time.monotonic() - t0 < 0.5, "seek not pushed promptly"
        finally:
            loop_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await loop_task

    run(go())


def test_unsupported_failing_and_hanging_controls_are_ignored(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(engine_mod, "CONTROL_TIMEOUT_S", 0.1)

    async def go():
        for session in (FakeSession(supported=("play_pause",)), FakeSession(mode="raise"),
                        FakeSession(mode="hang")):
            engine, sent = make(tmp_path, session)
            await engine.poll_media()
            await asyncio.sleep(0.01)  # the lyrics lookup finishes
            n = len(sent)
            for action in ("next", "previous", "seek", "shuffle", "repeat"):
                await engine.request_control(action, 1000)  # never raises
            assert len(sent) == n  # nothing pushed
            assert not engine._force_playback and engine._fast_poll_until == 0
            assert len(session.calls) == 5
            await engine.poll_media()  # the engine carries on

    with caplog.at_level(logging.DEBUG, logger="afterglow.engine"):
        run(go())
    msgs = [r.getMessage() for r in caplog.records if r.name == "afterglow.engine"]
    assert any("not accepted" in m for m in msgs)
    assert any("failed" in m and "fake WinRT failure" in m for m in msgs)
    assert any("failed" in m and "TimeoutError" in m for m in msgs)
    assert all(r.levelno == logging.DEBUG for r in caplog.records
               if r.name == "afterglow.engine" and "control" in r.getMessage())


def test_control_does_not_block_polling(tmp_path):
    async def go():
        session = FakeSession(mode="hang")
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        task = engine.request_control("play_pause")  # returns at once
        t0 = time.monotonic()
        for _ in range(5):
            await engine.poll_media()
        assert time.monotonic() - t0 < 0.5 and not task.done()
        task.cancel()

    run(go())


# -- over the WebSocket ---------------------------------------------------------------
def test_control_and_set_settings_over_websocket(tmp_path):
    session = FakeSession(playing=True)
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"audio_enabled": False}))
    hub = Hub()

    async def broadcast(msg, topic=None):
        await hub.broadcast(msg, topic)

    engine = Engine(Config(path), broadcast, cache_dir=tmp_path / "cache")
    engine.reader = MediaReader()
    engine.reader._mgr = FakeManager(session)
    app = create_app(engine, hub, "127.0.0.1", 8765)

    def recv_until(ws, pred):
        for _ in range(50):
            m = json.loads(ws.receive_text())
            if pred(m):
                return m
        raise AssertionError("message not received")

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            first = [json.loads(ws.receive_text()) for _ in range(6)]
            assert [m["type"] for m in first] == ["track", "lyrics", "playback", "settings", "monitors", "status"]
            assert first[5]["audio"] == "off"
            ws.send_text(json.dumps({"v": 1, "type": "control", "action": "play_pause"}))
            ws.send_text(json.dumps({"v": 1, "type": "control", "action": "explode"}))
            ws.send_text(json.dumps({"v": 1, "type": "set_settings",
                                     "settings": {"glow_style": "pulse", "glow_border_px": "wide"}}))
            s = recv_until(ws, lambda m: m["type"] == "settings")
            assert s["glow_style"] == "pulse" and s["glow_border_px"] == 6
            assert recv_until(ws, lambda m: m["type"] == "monitors")["type"] == "monitors"
            for _ in range(100):  # the control ran in the background
                if session.calls:
                    break
                time.sleep(0.01)
            assert session.calls == [("play_pause", None)] and session.playing is False
            ws.send_text(json.dumps({"v": 1, "type": "set_offset", "lyrics_offset_ms": 40}))
            assert recv_until(ws, lambda m: m["type"] == "settings")["lyrics_offset_ms"] == 40
    assert json.loads(path.read_text())["glow_style"] == "pulse"


def test_unreadable_repeat_or_shuffle_never_breaks_reading(tmp_path):
    """auto_repeat_mode's type lives in a winrt package we don't install: a
    player that reports it could make the read raise."""
    class Unreadable(FakeSession):
        def get_playback_info(self):
            info = super().get_playback_info()

            class Info:
                controls = info.controls
                playback_status = info.playback_status

                @property
                def auto_repeat_mode(self):
                    raise ModuleNotFoundError("No module named 'winrt.windows.media'")

                @property
                def is_shuffle_active(self):
                    raise OSError("fake")

            return Info()

    async def go():
        session = Unreadable()
        engine, sent = make(tmp_path, session)
        await engine.poll_media()
        pb = playbacks(sent)[-1]
        assert pb["track_id"] is not None and pb["playing"] is True
        assert pb["shuffle"] is None and pb["repeat"] is None and pb["controls"]["repeat"] is True
        await engine.request_control("repeat")
        await engine.request_control("shuffle")
        assert session.calls == [("repeat", 2), ("shuffle", True)]  # from unknown: none / off

    run(go())


def test_config_save_failure_still_answers_clients(tmp_path, monkeypatch):
    import afterglow.config as config_mod

    async def go():
        engine, sent = make(tmp_path, FakeSession())
        monkeypatch.setattr(config_mod, "REPLACE_RETRY_S", 0.001)

        def locked(src, dst):
            raise PermissionError("in use")

        monkeypatch.setattr(config_mod.os, "replace", locked)
        await engine.set_settings({"glow_style": "pulse"})
        await engine.set_lyrics_offset(300)
        assert [m["type"] for m in sent] == ["settings", "monitors", "settings"]
        assert sent[0]["glow_style"] == "orbit" and sent[2]["lyrics_offset_ms"] == 0  # not saved

    run(go())


def test_config_save_retries_while_the_file_is_locked(tmp_path, monkeypatch):
    import afterglow.config as config_mod

    cfg = Config(tmp_path / "config.json")
    real = config_mod.os.replace
    fails = [PermissionError("in use")] * 3

    def flaky(src, dst):
        if fails:
            raise fails.pop()
        real(src, dst)

    monkeypatch.setattr(config_mod, "REPLACE_RETRY_S", 0.001)
    monkeypatch.setattr(config_mod.os, "replace", flaky)
    assert cfg.apply_settings({"glow_style": "pulse"}) == []
    assert json.loads((tmp_path / "config.json").read_text())["glow_style"] == "pulse"


# -- picking the session, and tools.probe_controls ----------------------------
def test_pick_session_prefers_apple_music_over_windows_current():
    from afterglow.smtc import pick_session

    other = FakeSession()
    other.source_app_user_model_id = "SomeOtherPlayer.madeup"
    apple = FakeSession()
    mgr = SimpleNamespace(get_sessions=lambda: [other, apple], get_current_session=lambda: other)
    assert pick_session(mgr) is apple
    mgr = SimpleNamespace(get_sessions=lambda: [other], get_current_session=lambda: other)
    assert pick_session(mgr) is other
    mgr = SimpleNamespace(get_sessions=lambda: [], get_current_session=lambda: None)
    assert pick_session(mgr) is None


def test_probe_describe_reports_every_flag_and_the_timeline():
    from tools import probe_controls as probe

    data = probe.describe(FakeSession(supported=("play_pause", "next"), playing=False))
    assert data["status"] == "PAUSED"
    assert data["controls"]["is_play_pause_toggle_enabled"] is True
    assert data["controls"]["is_playback_position_enabled"] is False
    assert len(data["controls"]) == 6
    assert data["timeline"]["position_ms"] == 30_000 and data["timeline"]["end_ms"] == DURATION_MS
    assert data["timeline"]["min_seek_ms"] is None  # not reported: None, not a crash


def test_probe_watch_prints_changes_and_unsubscribes(capsys):
    from tools import probe_controls as probe

    session = FakeSession(supported=("play_pause",), playing=False)
    handlers, removed = {}, []
    for ev in ("playback_info", "timeline_properties", "media_properties"):
        setattr(session, f"add_{ev}_changed", lambda h, ev=ev: handlers.setdefault(ev, h) and ev)
        setattr(session, f"remove_{ev}_changed", removed.append)

    async def go():
        task = asyncio.create_task(probe.watch(None, session, 0.6, as_json=True))
        await asyncio.sleep(0.2)
        session.supported.add("seek")
        handlers["playback_info"](session, None)  # as WinRT would, from another thread's view
        await task

    asyncio.run(go())
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len(lines) == 2  # first state, then the change (an unchanged poll prints nothing)
    assert lines[1]["why"] == "playback_info"
    assert lines[1]["controls"]["is_playback_position_enabled"] is True
    assert sorted(removed) == ["media_properties", "playback_info", "timeline_properties"]


def _probe_try_seek(monkeypatch, session, capsys):
    from tools import probe_controls as probe

    monkeypatch.setattr(probe, "SETTLE_S", 0)
    asyncio.run(probe.try_seek(session, as_json=True))
    return [json.loads(line) for line in capsys.readouterr().out.splitlines()]


def test_probe_try_seek_never_touches_a_playing_session(monkeypatch, capsys):
    session = FakeSession(playing=True)
    lines = _probe_try_seek(monkeypatch, session, capsys)
    assert session.calls == []
    assert lines[-1]["skipped"] is True


def test_probe_try_seek_never_touches_other_players(monkeypatch, capsys):
    session = FakeSession(playing=False)
    session.source_app_user_model_id = "SomeOtherPlayer.madeup"
    lines = _probe_try_seek(monkeypatch, session, capsys)
    assert session.calls == [] and lines[-1]["skipped"] is True


def test_probe_try_seek_goes_away_and_back_while_paused(monkeypatch, capsys):
    session = FakeSession(playing=False)
    lines = _probe_try_seek(monkeypatch, session, capsys)
    # Only seeks, forward 5 s then back to the exact original position; never play/pause/skip.
    assert session.calls == [("seek", 35_000 * 10_000), ("seek", 30_000 * 10_000)]
    steps = {line["step"]: line for line in lines}
    assert steps["seek_away"]["returned"] is True and steps["seek_away"]["moved"] is True
    assert steps["seek_back"]["at_original"] is True
    assert session.playing is False


def test_probe_try_seek_stops_if_playback_starts_between_calls(monkeypatch, capsys):
    session = FakeSession(playing=False)
    real = session.try_change_playback_position_async

    def seek_then_someone_presses_play(ticks):
        session.playing = True
        return real(ticks)

    session.try_change_playback_position_async = seek_then_someone_presses_play
    lines = _probe_try_seek(monkeypatch, session, capsys)
    assert len(session.calls) == 1  # the way back is not attempted while playing
    assert lines[-1]["step"] == "seek_back" and lines[-1]["skipped"] is True


def test_probe_try_seek_goes_backward_near_the_end(monkeypatch, capsys):
    session = FakeSession(playing=False)
    session.position_ms = DURATION_MS - 2_000
    _probe_try_seek(monkeypatch, session, capsys)
    assert session.calls[0] == ("seek", (DURATION_MS - 7_000) * 10_000)


def test_reader_reports_whether_apple_music_has_a_session():
    async def go():
        reader = MediaReader()
        assert reader.apple_music_open is None  # not read yet
        apple = FakeSession()
        other = FakeSession()
        other.source_app_user_model_id = "Spotify.exe"
        reader._mgr = SimpleNamespace(get_sessions=lambda: [other, apple], get_current_session=lambda: other)
        assert (await reader.read()).source_app == apple.source_app_user_model_id
        assert reader.apple_music_open is True
        reader._mgr = SimpleNamespace(get_sessions=lambda: [other], get_current_session=lambda: other)
        assert (await reader.read()).source_app == "Spotify.exe"
        assert reader.apple_music_open is False
        reader._mgr = SimpleNamespace(get_sessions=lambda: [], get_current_session=lambda: None)
        assert await reader.read() is None
        assert reader.apple_music_open is False

    run(go())


# -- Apple Music's own slider (UI Automation) ----------------------------------------
def _with_slider(monkeypatch, found=True, accepts=True):
    seeker = FakeSeeker(found=found, accepts=accepts)
    monkeypatch.setattr(media_mod, "make_seeker", lambda: seeker)
    return seeker


def test_apple_music_reports_seek_when_its_slider_is_found(tmp_path, monkeypatch):
    _with_slider(monkeypatch, found=True)

    async def go():
        engine, sent = make(tmp_path, FakeSession(supported=("play_pause", "next", "previous")))
        await engine.poll_media()
        assert playbacks(sent)[-1]["controls"]["seek"] is True

    run(go())


def test_apple_music_reports_no_seek_without_its_slider(tmp_path, monkeypatch):
    _with_slider(monkeypatch, found=False)

    async def go():
        engine, sent = make(tmp_path, FakeSession(supported=("play_pause", "next", "previous")))
        await engine.poll_media()
        assert playbacks(sent)[-1]["controls"]["seek"] is False

    run(go())


def test_other_players_never_use_the_slider(tmp_path, monkeypatch):
    seeker = _with_slider(monkeypatch, found=True)

    async def go():
        session = FakeSession(supported=("play_pause",))
        session.source_app_user_model_id = "SomeOtherPlayer.madeup"
        engine, sent = make(tmp_path, session)
        await engine.poll_media()
        assert playbacks(sent)[-1]["controls"]["seek"] is False
        session.supported.add("seek")
        await engine.request_control("seek", 42_000)
        assert seeker.seeks == []
        assert session.calls == [("seek", 42_000 * 10_000)]

    run(go())


def test_apple_music_seek_goes_to_the_slider_clamped(tmp_path, monkeypatch):
    seeker = _with_slider(monkeypatch, found=True)

    async def go():
        session = FakeSession(supported=("play_pause",))
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        await engine.request_control("seek", 61_234)
        await engine.request_control("seek", 10_000_000)
        await engine.request_control("seek", -5)
        assert seeker.seeks == [61_234, DURATION_MS, 0]
        assert session.calls == []  # SMTC isn't asked: Apple Music ignores it
        assert engine._fast_poll_until > 0  # accepted: fresh playback pushed promptly

    run(go())


def test_apple_music_seek_falls_back_to_smtc_without_the_slider(tmp_path, monkeypatch):
    seeker = _with_slider(monkeypatch, found=False)

    async def go():
        session = FakeSession()
        engine, _ = make(tmp_path, session)
        await engine.poll_media()
        await engine.request_control("seek", 5_000)
        assert seeker.seeks == [5_000]
        assert session.calls == [("seek", 5_000 * 10_000)]

    run(go())


def test_a_broken_seek_helper_never_breaks_reading_or_controls(tmp_path, monkeypatch):
    def boom():
        raise OSError("no UI Automation here")

    monkeypatch.setattr(media_mod, "make_seeker", boom)

    async def go():
        session = FakeSession(supported=("play_pause",))
        engine, sent = make(tmp_path, session)
        await engine.poll_media()
        assert playbacks(sent)[-1]["controls"]["seek"] is False
        await engine.request_control("seek", 5_000)
        assert session.calls == [("seek", 5_000 * 10_000)]  # refused by the fake, but tried

    run(go())


def test_reader_close_closes_the_seek_helper(no_real_slider):
    async def go():
        reader = MediaReader()
        reader._mgr = FakeManager(FakeSession(supported=()))
        await reader.read()
        reader.close()

    run(go())
    assert no_real_slider and no_real_slider[0].closed is True


# -- the probe's UI Automation options (fake slider; never the real one) --------------
class ProbeSlider:
    automation_id = "LCDScrubber"

    def __init__(self, session):
        self.session = session
        self.sets = []

    def value(self):
        return self.session.position_ms / 1000

    def maximum(self):
        return DURATION_MS / 1000

    def read_only(self):
        return False

    def set_value(self, seconds):
        self.sets.append(seconds)
        self.session.position_ms = int(seconds * 1000)


def _probe_uia_seek(monkeypatch, session, capsys, slider):
    from tools import probe_controls as probe

    monkeypatch.setattr(probe, "SETTLE_S", 0)
    auto = SimpleNamespace(find_slider=lambda: slider)
    asyncio.run(probe.try_uia_seek(session, as_json=True, automation=auto))
    return [json.loads(line) for line in capsys.readouterr().out.splitlines()]


def test_probe_uia_reports_the_slider_read_only(capsys):
    from tools import probe_controls as probe

    session = FakeSession()
    slider = ProbeSlider(session)
    probe.probe_uia(True, SimpleNamespace(find_slider=lambda: slider), windows=lambda: [])
    line = json.loads(capsys.readouterr().out)
    assert line["found"] is True and line["slider"] == "LCDScrubber"
    assert line["value_s"] == 30.0 and line["max_s"] == DURATION_MS / 1000
    assert slider.sets == [] and session.calls == []


def test_probe_try_uia_seek_never_touches_a_playing_session(monkeypatch, capsys):
    session = FakeSession(playing=True)
    slider = ProbeSlider(session)
    lines = _probe_uia_seek(monkeypatch, session, capsys, slider)
    assert slider.sets == [] and lines[-1]["skipped"] is True


def test_probe_try_uia_seek_goes_away_and_back_while_paused(monkeypatch, capsys):
    session = FakeSession(playing=False)
    slider = ProbeSlider(session)
    lines = _probe_uia_seek(monkeypatch, session, capsys, slider)
    assert slider.sets == [35.0, 30.0]
    assert session.calls == []  # nothing through SMTC, no play/pause/skip
    assert lines[-1]["step"] == "seek_back" and lines[-1]["position_ms"] == 30_000
