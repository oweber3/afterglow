import asyncio
import threading
from types import SimpleNamespace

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


def test_stuck_volume_worker_times_out_without_starting_another(monkeypatch):
    from afterglow.platform.windows import volume

    async def go():
        release = threading.Event()
        attempts = []

        def stuck(source, level, cancelled):
            attempts.append(cancelled)
            release.wait(3)

        backend = volume.SessionVolume(stuck)
        monkeypatch.setattr(volume, "TIMEOUT_S", 0.05)
        try:
            assert await backend("player.exe", None) is None
            assert await backend("player.exe", 0.5) is None
            assert len(attempts) == 1 and attempts[0].is_set()
        finally:
            release.set()

    asyncio.run(asyncio.wait_for(go(), 2))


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
