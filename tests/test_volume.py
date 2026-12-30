import asyncio
import threading
import time
from types import SimpleNamespace

import pytest

from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.platform.base import MediaSnapshot
from afterglow.protocol import playback_msg
from afterglow.server import handle_client_message as handle_backend_message
from mock.feed import State, handle_client_message


def test_playback_volume_shape():
    unknown = playback_msg("song", True, 0, 0)
    assert unknown["volume"] is None
    assert unknown["controls"]["volume"] is False
    known = playback_msg("song", True, 0, 0, {"volume": True}, volume=0.426)
    assert known["volume"] == 0.43
    assert known["controls"]["volume"] is True


def test_volume_poll_and_control(tmp_path):
    from afterglow.platform.windows.volume import SessionVolume

    async def go():
        entered = threading.Event()
        release = threading.Event()
        calls = []
        sent = []

        def volume(source, level, cancelled):
            calls.append((source, level))
            if len(calls) == 1:
                entered.set()
                release.wait(3)
            return 0.426 if level is None else level

        async def read():
            return MediaSnapshot("player.exe", "Song", "", "", None, 0, 0, True, None)

        async def broadcast(msg, _topic):
            sent.append(msg)

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, tmp_path, lyrics_fetcher=lyrics)
        engine.reader = SimpleNamespace(read=read, volume=SessionVolume(volume))
        try:
            await asyncio.wait_for(engine.poll_media(), 0.5)
            while not entered.is_set():
                await asyncio.sleep(0.001)
            assert engine.snapshot()[2]["volume"] is None
            assert engine.request_control("volume", level=0.2) is None
        finally:
            release.set()
        await engine._volume_task
        assert engine._wake.is_set()
        await engine.poll_media()
        assert sent[-1]["volume"] == 0.43
        assert sent[-1]["controls"]["volume"] is True
        for bad in (None, True, "0.4", float("nan"), float("inf"), []):
            assert engine.request_control("volume", level=bad) is None
        await handle_backend_message(
            engine, None, None, '{"v":1,"type":"control","action":"volume","level":1.4}')
        await engine._volume_task
        await engine.poll_media()
        assert sent[-1]["volume"] == 1.0
        await engine.request_control("volume", level=-1)
        await engine._volume_task  # the slider's value lands before the poll's message
        await engine.poll_media()
        assert sent[-1]["volume"] == 0.0
        await engine.poll_media()
        assert len(calls) == 3
        engine._volume_at -= 1
        await engine.poll_media()
        await engine._volume_task
        await engine.poll_media()
        assert sent[-1]["volume"] == 0.43
        assert calls == [("player.exe", None), ("player.exe", 1.0),
                         ("player.exe", 0.0), ("player.exe", None)]

    asyncio.run(asyncio.wait_for(go(), 5))


def test_a_stuck_volume_worker_is_abandoned_so_later_operations_work(monkeypatch):
    """One hung COM call used to fail every later read and write, for every
    player, until the backend restarted (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        release = threading.Event()
        attempts = []

        def operation(source, level, cancelled):
            attempts.append((source, level))
            if source == "stuck.exe":
                release.wait(3)  # a COM call that doesn't return
                return None
            return 0.6 if level is None else level

        backend = volume.SessionVolume(operation)
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.15)  # room for a slow thread start
        try:
            with pytest.raises(volume.VolumeOperationFailed):
                await backend("stuck.exe", None)
            # The stuck worker is abandoned: another player works at once.
            assert await backend("player.exe", None) == 0.6
            assert await backend("player.exe", 0.3) == 0.3
            assert attempts == [("stuck.exe", None), ("player.exe", None), ("player.exe", 0.3)]
        finally:
            release.set()

    asyncio.run(asyncio.wait_for(go(), 3))


def test_stuck_volume_workers_are_bounded(monkeypatch):
    """Abandoning the stuck worker must not turn a wedged audio service into one
    thread per retry: at most MAX_STUCK_WORKERS are kept, and they are reclaimed
    when they answer at last."""
    from afterglow.platform.windows import volume

    async def go():
        release = threading.Event()
        started = []

        def operation(source, level, cancelled):
            started.append(source)
            release.wait(3)
            return level

        backend = volume.SessionVolume(operation)
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.15)  # room for a slow thread start
        try:
            for _ in range(volume.MAX_STUCK_WORKERS):
                with pytest.raises(volume.VolumeOperationFailed):
                    await backend("player.exe", None)
            with pytest.raises(volume.VolumeOperationFailed, match="still stuck"):
                await backend("player.exe", None)  # no third thread on a wedged service
            assert len(started) == volume.MAX_STUCK_WORKERS
            release.set()  # the audio service answers again
            for _ in range(200):
                if backend._stuck_count() == 0:  # both, not just the first to end
                    break
                await asyncio.sleep(0.01)
            assert backend._stuck_count() == 0  # the abandoned workers ended
            assert await backend("player.exe", 0.25) == 0.25  # volume works again
        finally:
            release.set()

    asyncio.run(asyncio.wait_for(go(), 5))


def test_an_abandoned_worker_that_answered_just_in_time_still_ends(monkeypatch):
    """A call that answers just as its caller gives up leaves the worker waiting
    for work nobody will send. It used to wait for good and keep a stuck slot,
    so two late answers rejected every later request, for every player, without
    reaching Core Audio (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        calls = []

        def operation(source, level, cancelled):
            calls.append((source, level))
            return 0.6 if level is None else level

        backend = volume.SessionVolume(operation)
        monkeypatch.setattr(volume, "MAX_STUCK_WORKERS", 1)
        assert await backend("player.exe", None) == 0.6
        worker = backend._worker
        time.sleep(0.05)  # it is between calls now: waiting on its own queue
        backend._abandon_worker()  # what a timeout that races the answer does
        for _ in range(200):
            if not worker.is_alive():
                break
            await asyncio.sleep(0.01)
        assert backend._stuck_count() == 0  # its slot is free again
        assert await backend("player.exe", 0.3) == 0.3  # Core Audio is reached
        assert calls == [("player.exe", None), ("player.exe", 0.3)]

    asyncio.run(asyncio.wait_for(go(), 5))


def test_a_stuck_worker_that_answers_frees_its_slot(monkeypatch):
    """Two hung calls fail fast: no third thread on a wedged service. As soon as
    one of them answers, its slot is free and the volume works again (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        gates = []
        calls = []

        def operation(source, level, cancelled):
            calls.append((source, level))
            if source == "stuck.exe":
                gate = threading.Event()
                gates.append(gate)
                gate.wait(3)  # a COM call that doesn't return
                return None
            return 0.6 if level is None else level

        backend = volume.SessionVolume(operation)
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.15)  # room for a slow thread start
        try:
            for _ in range(volume.MAX_STUCK_WORKERS):
                with pytest.raises(volume.VolumeOperationFailed):
                    await backend("stuck.exe", None)
            reached = len(calls)
            with pytest.raises(volume.VolumeOperationFailed, match="still stuck"):
                await backend("player.exe", None)  # no third thread on a wedged service
            assert len(calls) == reached  # it never reached Core Audio
            gates[0].set()  # the audio service answers one of them
            for _ in range(200):
                if backend._stuck_count() < volume.MAX_STUCK_WORKERS:
                    break
                await asyncio.sleep(0.01)
            assert backend._stuck_count() == volume.MAX_STUCK_WORKERS - 1
            assert await backend("player.exe", None) == 0.6  # Core Audio again
        finally:
            for gate in gates:
                gate.set()

    asyncio.run(asyncio.wait_for(go(), 5))


def test_jobs_queued_behind_a_stuck_call_are_never_run_by_its_worker(monkeypatch):
    """An abandoned worker used to serve the jobs queued behind its stuck call:
    after a source switch, each one blocked again and held its stuck slot, so a
    healthy request failed with "still stuck" without reaching Core Audio (AG17).
    """
    from afterglow.platform.windows import volume

    async def go():
        gates = []
        calls = []

        def operation(source, level, cancelled):
            calls.append((source, level))
            if source == "stuck.exe":
                gate = threading.Event()
                gates.append(gate)
                gate.wait(3)  # a COM call that doesn't return
                return None
            return 0.6 if level is None else level

        backend = volume.SessionVolume(operation)
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.15)  # room for a slow thread start
        monkeypatch.setattr(volume, "MAX_STUCK_WORKERS", 2)

        async def settled(predicate, count=200):
            for _ in range(count):
                if predicate():
                    return True
                await asyncio.sleep(0.01)
            return predicate()

        try:
            # Two players: each call blocks, and a drag queues behind it meanwhile.
            for stuck_calls in range(1, 3):
                stuck = asyncio.create_task(backend("stuck.exe", None))
                assert await settled(lambda: len(gates) == stuck_calls)  # it is stuck
                queued = asyncio.create_task(backend("stuck.exe", 0.5))
                await asyncio.sleep(0.01)  # it is queued behind the stuck call
                queued.cancel()  # the source switch cancelled it
                await asyncio.gather(queued, return_exceptions=True)
                with pytest.raises(volume.VolumeOperationFailed):
                    await stuck
            for gate in gates:  # the audio service answers at last
                gate.set()
            assert await settled(lambda: backend._stuck_count() == 0)  # they ended
            # A healthy request reaches Core Audio instead of "still stuck".
            assert await backend("player.exe", None) == 0.6
            # Neither queued job ever reached it.
            assert calls == [("stuck.exe", None), ("stuck.exe", None), ("player.exe", None)]
        finally:
            for gate in gates:
                gate.set()

    asyncio.run(asyncio.wait_for(go(), 10))


def _com_failure():
    """The error a wedged or restarting audio service raises."""
    import comtypes

    return comtypes.COMError(-2147023170, "The RPC server is unavailable", (None, None, None, 0))


class _FakeSessions:
    def __init__(self, controls):
        self._controls = controls

    def GetCount(self):
        return len(self._controls)

    def GetSession(self, index):
        return self._controls[index]


class _FakeManager:
    def __init__(self, controls):
        self._controls = controls

    def QueryInterface(self, iid):
        return SimpleNamespace(GetSessionEnumerator=lambda: _FakeSessions(self._controls))


class _FakeDevice:
    def __init__(self, controls):
        self._controls = controls

    def Activate(self, iid, clsctx, reserved):
        return _FakeManager(self._controls)


class _FakeEnumerator:
    """Core Audio's device enumerator; an item may be a failure to raise."""

    def __init__(self, items):
        self._items = items

    def EnumAudioEndpoints(self, kind, state):
        return self

    def GetCount(self):
        return len(self._items)

    def Item(self, index):
        item = self._items[index]
        if isinstance(item, BaseException):
            raise item
        return item


class _FakeVolume:
    def GetMasterVolume(self):
        raise _com_failure()


class _FakeControl:
    """One audio session; its volume calls fail like a wedged service's."""

    def QueryInterface(self, iid):
        from pycaw.api.audioclient import ISimpleAudioVolume

        return _FakeVolume() if iid is ISimpleAudioVolume else self

    def GetState(self):
        return 1  # active

    def GetProcessId(self):
        return 4242


APP_ID = "appleinc.applemusicwin_madeup!app"


def test_a_failing_core_audio_is_not_a_player_without_volume(monkeypatch):
    """When every Core Audio call failed, the reader answered None — "this
    player has no audio session", so the slider went away and stayed away
    (AG57). A player that really has no session still answers None."""
    pytest.importorskip("pycaw")
    import pycaw.utils as utils

    from afterglow.platform.windows import volume

    def read(enumerator, app=APP_ID):
        monkeypatch.setattr(utils.AudioUtilities, "GetDeviceEnumerator",
                            staticmethod(lambda: enumerator))
        return volume._access_sessions(app, None, threading.Event())

    monkeypatch.setattr(volume, "_app_id", lambda pid: APP_ID)
    # A device that can't be reached during enumeration.
    with pytest.raises(volume.VolumeOperationFailed):
        read(_FakeEnumerator([_com_failure(), _com_failure()]))
    # A session found, but its volume can't be read.
    with pytest.raises(volume.VolumeOperationFailed):
        read(_FakeEnumerator([_FakeDevice([_FakeControl()])]))
    # Nothing failed and nothing matched: the player has no volume, as before.
    assert read(_FakeEnumerator([])) is None
    assert read(_FakeEnumerator([_FakeDevice([])])) is None


def test_a_healthy_core_audio_still_reads_and_sets_the_level(monkeypatch):
    pytest.importorskip("pycaw")
    import pycaw.utils as utils

    from afterglow.platform.windows import volume

    class WorkingVolume(_FakeVolume):
        level = 0.6

        def GetMasterVolume(self):
            return self.level

        def SetMasterVolume(self, level, event):
            WorkingVolume.level = level

    class WorkingControl(_FakeControl):
        def QueryInterface(self, iid):
            from pycaw.api.audioclient import ISimpleAudioVolume

            return WorkingVolume() if iid is ISimpleAudioVolume else self

    monkeypatch.setattr(volume, "_app_id", lambda pid: APP_ID)
    monkeypatch.setattr(utils.AudioUtilities, "GetDeviceEnumerator",
                        staticmethod(lambda: _FakeEnumerator([_FakeDevice([WorkingControl()])])))
    assert volume._access_sessions(APP_ID, None, threading.Event()) == pytest.approx(0.6)
    # A write returns the level after it (what the slider shows).
    assert volume._access_sessions(APP_ID, 0.25, threading.Event()) == pytest.approx(0.25)
    assert WorkingVolume.level == pytest.approx(0.25)


def test_a_timed_out_volume_is_not_reported_as_no_volume(tmp_path, monkeypatch):
    """A Windows timeout and a player without volume support must not look the
    same: the slider disappeared and later drags were dropped (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        release = threading.Event()
        calls = []

        def slow(source, level, cancelled):
            calls.append(level)
            if len(calls) == 2:  # the poll after the first: the audio service hangs
                release.wait(3)
                return None
            return level if level is not None else 0.6

        async def read():
            return MediaSnapshot("player.exe", "Song", "", "", None, 0, 0, True, None)

        async def read_thumbnail(thumbnail):
            return None

        async def broadcast(msg, _topic):
            sent.append(msg)

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        sent = []
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.15)  # room for a slow thread start
        engine = Engine(Config(tmp_path / "config.json"), broadcast, tmp_path, lyrics_fetcher=lyrics)
        engine.reader = SimpleNamespace(read=read, read_thumbnail=read_thumbnail,
                                        volume=volume.SessionVolume(slow))
        try:
            await engine.poll_media()  # the first read: 0.6
            await engine._volume_task
            assert engine._volume == 0.6
            engine._volume_at -= 1  # the next poll's read is due
            await engine.poll_media()
            await engine._volume_task  # times out: not "this player has no volume"
            assert engine._volume == 0.6
            msg = engine._playback(0)
            assert msg["controls"]["volume"] is True and msg["volume"] == 0.6
            release.set()
            await asyncio.sleep(0.05)  # the stuck operation finishes and frees the worker
            engine._volume_at -= 1
            task = engine.request_control("volume", level=0.2)
            assert task is not None  # the drag is not dropped
            await task
            assert calls == [None, None, 0.2]
            assert engine._volume == 0.2
        finally:
            release.set()

    asyncio.run(asyncio.wait_for(go(), 5))


def test_no_volume_support_still_clears_the_slider(tmp_path):
    """None stays "this player has no volume": the slider goes away."""
    async def go():
        async def read():
            return MediaSnapshot("player.exe", "Song", "", "", None, 0, 0, True, None)

        async def read_thumbnail(thumbnail):
            return None

        async def volume(source, level):
            return None

        async def broadcast(msg, _topic):
            sent.append(msg)

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        sent = []
        engine = Engine(Config(tmp_path / "config.json"), broadcast, tmp_path, lyrics_fetcher=lyrics)
        engine.reader = SimpleNamespace(read=read, read_thumbnail=read_thumbnail, volume=volume)
        engine._volume = 0.4
        await engine.poll_media()
        await engine._volume_task
        await engine.poll_media()
        assert engine._volume is None
        assert engine._playback(0)["controls"]["volume"] is False

    asyncio.run(asyncio.wait_for(go(), 5))


def test_mock_volume_echo():
    async def go():
        state = State()
        await handle_client_message(state, '{"v":1,"type":"control","action":"volume","level":0.426}')
        assert state.playback_msg()["controls"]["volume"] is True
        assert state.playback_msg()["volume"] == 0.43
        await handle_client_message(state, '{"v":1,"type":"control","action":"volume","level":true}')
        assert state.playback_msg()["volume"] == 0.43

    asyncio.run(go())


def test_mac_volume_uses_music_sound_volume():
    from afterglow.platform.macos.media import MediaReader, SOURCE_APP

    async def go():
        scripts = []

        async def run(source, **kwargs):
            scripts.append(source)
            return 42

        reader = MediaReader(run=run, is_running=lambda: True)
        assert await reader.volume("another.app", 0.25) is None
        assert await reader.volume(SOURCE_APP, None) == 0.42
        assert await reader.volume(SOURCE_APP, 0.419) == 0.42
        assert len(scripts) == 2
        assert "return sound volume" in scripts[0]
        assert "set sound volume to 42" in scripts[1]

    asyncio.run(go())


def test_packaged_player_matches_its_audio_helper():
    from afterglow.platform.windows.volume import same_app
    music = "appleinc.applemusicwin_nzyj5cx40ttqa!app"
    assert same_app(music, music)
    assert same_app(music, "appleinc.applemusicwin_nzyj5cx40ttqa!libraryserver")
    assert not same_app(music, "spotifyab.spotifymusic_zpdnekdrzrea0!spotify")
    assert not same_app(music, "")
    assert not same_app("spotify.exe", "appleinc.applemusicwin_nzyj5cx40ttqa!app")
    assert not same_app("!x", "!y")


def _drag_engine(tmp_path, operation):
    """An engine on a fake player whose volume goes through a real SessionVolume."""
    from afterglow.platform.windows.volume import SessionVolume

    async def read():
        return MediaSnapshot("player.exe", "Song", "", "", None, 0, 0, True, None)

    async def read_thumbnail(thumbnail):
        return None

    async def broadcast(msg, _topic):
        return None

    async def lyrics(*args, **kwargs):
        return SimpleNamespace(status="not_found", lines=[], plain=None)

    engine = Engine(Config(tmp_path / "config.json"), broadcast, tmp_path, lyrics_fetcher=lyrics)
    engine.reader = SimpleNamespace(read=read, read_thumbnail=read_thumbnail,
                                    volume=SessionVolume(operation))
    return engine


def test_a_drag_the_player_never_took_is_dropped_when_the_level_changed_elsewhere(tmp_path, monkeypatch):
    """A drag that timed out was retried forever: minutes later it overwrote a
    volume the user had set in the Windows mixer (AG17). After a failed send,
    the level is read again first, and a change made there wins."""
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)  # short, but a slow machine answers
        state = {"level": 0.6, "stuck": False}
        reads, writes = [], []
        release = threading.Event()

        def operation(source, level, cancelled):
            (reads if level is None else writes).append(level)
            if state["stuck"]:
                release.wait(3)  # the audio service is wedged
                return None
            if level is not None:
                state["level"] = level
            return state["level"]

        engine = _drag_engine(tmp_path, operation)

        async def polls(done, count=8):
            for _ in range(count):
                engine._volume_at -= 1
                await engine.poll_media()
                await engine._volume_task
                if done():
                    return True
            return done()

        try:
            assert await polls(lambda: engine._volume == 0.6)  # a good read shows the level
            # The drag arrives while the audio service is stuck: the send fails.
            state["stuck"] = True
            task = engine.request_control("volume", level=0.2)
            assert task is not None
            await task
            assert engine._volume_pending == 0.2  # kept for the next poll
            # The player answers again, and the user moved the Windows mixer.
            release.set()
            state["stuck"] = False
            state["level"] = 0.9
            assert await polls(lambda: engine._volume == 0.9)  # the mixer's level
            assert writes == [0.2]  # the drag was never sent again
            assert state["level"] == 0.9
        finally:
            release.set()
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))


def test_a_fresh_drag_is_still_sent_after_the_player_recovers(tmp_path, monkeypatch):
    """The retry path must still work: a drag the player couldn't take is sent
    on a later poll while the level is unchanged (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)
        state = {"level": 0.6, "stuck": False}
        reads, writes = [], []
        release = threading.Event()

        def operation(source, level, cancelled):
            (reads if level is None else writes).append(level)
            if state["stuck"]:
                release.wait(3)
                return None
            if level is not None:
                state["level"] = level
            return state["level"]

        engine = _drag_engine(tmp_path, operation)

        async def polls(done, count=8):
            for _ in range(count):
                engine._volume_at -= 1
                await engine.poll_media()
                await engine._volume_task
                if done():
                    return True
            return done()

        try:
            assert await polls(lambda: engine._volume == 0.6)
            # The player stops answering right as the drag arrives, then recovers.
            state["stuck"] = True
            task = engine.request_control("volume", level=0.2)
            assert task is not None
            await task  # timed out: the drag waits
            assert engine._volume_pending == 0.2
            release.set()
            state["stuck"] = False
            assert await polls(lambda: engine._volume == 0.2)  # the drag went through
            assert writes == [0.2, 0.2]  # the failed try, then the retry
            assert state["level"] == 0.2
        finally:
            release.set()
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))


def test_a_drag_is_not_written_when_the_volume_cannot_be_read_first(tmp_path, monkeypatch):
    """A retried drag whose preflight read failed was sent anyway, undoing a
    change the user made in the Windows mixer meanwhile (AG17)."""
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)
        state = {"level": 0.8, "writes_fail": False, "reads_fail": False}
        writes = []

        def operation(source, level, cancelled):
            if level is None:
                if state["reads_fail"]:
                    raise volume.VolumeOperationFailed("the audio service is stuck")
                return state["level"]
            writes.append(level)
            if state["writes_fail"]:
                raise volume.VolumeOperationFailed("the audio service is stuck")
            state["level"] = level
            return level

        engine = _drag_engine(tmp_path, operation)

        async def poll():
            engine._volume_at -= 1
            await engine.poll_media()
            await engine._volume_task

        try:
            await poll()
            assert engine._volume == 0.8
            # The drag arrives while the audio service is wedged: the send fails.
            state["writes_fail"] = True
            await engine.request_control("volume", level=0.5)
            assert engine._volume_pending == 0.5
            # The user moves the Windows mixer, and the read before the retry fails.
            state["writes_fail"], state["reads_fail"], state["level"] = False, True, 0.2
            await poll()
            assert writes == [0.5]  # the failed try, and no write over the mixer's 0.2
            assert engine._volume == 0.8
            assert engine._volume_pending == 0.5  # still fresh: it waits a poll more
            # Readable again: the mixer's change wins and the waiting drag goes.
            state["reads_fail"] = False
            await poll()
            assert writes == [0.5]
            assert engine._volume_pending is None
            assert engine._volume == 0.2
        finally:
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))


def test_a_drag_is_dropped_when_it_goes_stale_while_the_volume_is_read(tmp_path, monkeypatch):
    """The age check ran before the preflight read, so a drag that went stale
    while the level was being read was written over the mixer's change (AG17)."""
    import afterglow.engine as engine_mod
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)
        monkeypatch.setattr(engine_mod, "VOLUME_PENDING_TTL_S", 0.05)
        state = {"level": 0.8, "writes_fail": False, "reads_fail": False, "slow": False}
        writes = []

        def operation(source, level, cancelled):
            if state["slow"]:
                time.sleep(0.1)  # the audio service takes longer than the TTL
            if level is None:
                if state["reads_fail"]:
                    raise volume.VolumeOperationFailed("the audio service is stuck")
                return state["level"]
            writes.append(level)
            if state["writes_fail"]:
                raise volume.VolumeOperationFailed("the audio service is stuck")
            state["level"] = level
            return level

        engine = _drag_engine(tmp_path, operation)

        async def poll():
            engine._volume_at -= 1
            await engine.poll_media()
            await engine._volume_task

        try:
            await poll()
            assert engine._volume == 0.8
            state["writes_fail"] = True  # the drag the player couldn't take
            await engine.request_control("volume", level=0.8)
            assert engine._volume_pending == 0.8
            state["writes_fail"] = False
            state["level"] = 0.2  # the user moved the Windows mixer
            state["reads_fail"] = state["slow"] = True  # the preflight read is slow, then fails
            engine._volume_pending_at = time.monotonic()  # the retry starts at once
            await poll()
            assert writes == [0.8]  # only the try that failed
            assert engine._volume_pending is None  # too old by the time it failed
            assert engine._volume == 0.8
        finally:
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))


def test_a_drag_a_newer_one_replaced_is_not_written_when_it_is_retried(tmp_path, monkeypatch):
    """The retry's age check read the timestamp of whatever drag was pending by
    then, so the level it held looked fresh as soon as a newer slider event
    arrived during the preflight read: the old level was written over two seconds
    after it was dragged, undoing what the user asked for since (AG17)."""
    import afterglow.engine as engine_mod
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)
        monkeypatch.setattr(engine_mod, "VOLUME_PENDING_TTL_S", 0.05)
        state = {"level": 0.8, "writes_fail": False, "slow_read": False}
        writes = []
        reading, read_done = threading.Event(), threading.Event()

        def operation(source, level, cancelled):
            if level is None:
                if state["slow_read"]:
                    reading.set()
                    read_done.wait(3)  # the level is slow to read
                return state["level"]
            writes.append(level)
            if state["writes_fail"]:
                raise volume.VolumeOperationFailed("the audio service is stuck")
            state["level"] = level
            return level

        engine = _drag_engine(tmp_path, operation)

        async def poll():
            engine._volume_at -= 1
            await engine.poll_media()
            await engine._volume_task

        try:
            await poll()
            assert engine._volume == 0.8
            # The drag arrives while the audio service is wedged: the send fails.
            state["writes_fail"] = True
            await engine.request_control("volume", level=0.4)
            assert engine._volume_pending == 0.4
            # The player answers again, the read before the retry is slow, and a
            # newer drag arrives while it runs.
            state["writes_fail"] = False
            state["slow_read"] = True
            engine._volume_pending_at = time.monotonic()  # the retry starts now
            task = asyncio.create_task(poll())
            for _ in range(100):
                if reading.is_set():
                    break
                await asyncio.sleep(0.005)
            assert reading.is_set()  # the retry holds the 0.4 it was given
            await asyncio.sleep(0.08)  # the drag goes stale while the level is read
            assert engine.request_control("volume", level=0.9) is not None  # a newer one
            read_done.set()
            await task
            assert writes == [0.4, 0.9]  # the stale level was never sent again
            assert engine._volume == 0.9
            assert engine._volume_pending is None
            assert state["level"] == 0.9
        finally:
            read_done.set()
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))


def test_a_drag_older_than_the_ttl_is_dropped(tmp_path, monkeypatch):
    """A drag waiting past VOLUME_PENDING_TTL_S must not be sent any more: it
    would undo whatever the user did in the meantime (AG17)."""
    import afterglow.engine as engine_mod
    from afterglow.platform.windows import volume

    async def go():
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.25)
        monkeypatch.setattr(engine_mod, "VOLUME_PENDING_TTL_S", 0.05)
        state = {"level": 0.6, "stuck": False}
        reads, writes = [], []
        release = threading.Event()

        def operation(source, level, cancelled):
            (reads if level is None else writes).append(level)
            if state["stuck"]:
                release.wait(3)
                return None
            if level is not None:
                state["level"] = level
            return state["level"]

        engine = _drag_engine(tmp_path, operation)

        async def polls(done, count=8):
            for _ in range(count):
                engine._volume_at -= 1
                await engine.poll_media()
                await engine._volume_task
                if done():
                    return True
            return done()

        try:
            assert await polls(lambda: engine._volume == 0.6)
            state["stuck"] = True
            task = engine.request_control("volume", level=0.2)
            assert task is not None
            await task  # timed out: the drag waits
            assert engine._volume_pending == 0.2
            await asyncio.sleep(0.08)  # past the TTL
            release.set()
            state["stuck"] = False
            assert await polls(lambda: engine._volume_pending is None and engine._volume == 0.6)
            assert writes == [0.2]  # only the try that timed out
            assert state["level"] == 0.6
        finally:
            release.set()
            engine._cancel_lyrics()
            engine._cancel_art()

    asyncio.run(asyncio.wait_for(go(), 10))
