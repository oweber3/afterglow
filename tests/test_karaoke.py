"""Karaoke lifecycle with a fake helper. No Core Audio capture or device I/O."""

import asyncio
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from afterglow.karaoke import AUTOMATION, Karaoke, PERMISSION, SingerLevel

ROOT = Path(__file__).resolve().parents[1]


async def eventually(test):
    async with asyncio.timeout(2):
        while not test():
            await asyncio.sleep(.001)


@pytest.fixture
def lab():
    messages, sessions = [], []
    result = asyncio.Queue()

    async def send(message):
        messages.append(message)

    async def available():
        return True

    async def render(on_audio):
        session = {"released": False}
        sessions.append(session)
        try:
            await on_audio(174)
            return await result.get()
        finally:
            session["released"] = True

    return Karaoke(send, available, render, retry=.005), messages, sessions, result


def test_unavailable_never_starts():
    async def scenario():
        async def unavailable():
            return False

        async def unexpected(*args):
            pytest.fail("unavailable Karaoke must stay off")

        async def send(*args):
            pass

        app = Karaoke(send, unavailable, unexpected)
        app.start()
        await app.media("one")
        await app.request(True)
        await app.close()
        assert not app.message["available"]
        assert app.message["state"] == "off"

    asyncio.run(scenario())


def test_off_by_default_and_lifecycle(lab):
    async def scenario():
        app, messages, sessions, result = lab
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        # Old settings are unrelated to the explicit session request.
        await app.request({"album_karaoke": True})
        assert not sessions and app.message["state"] == "off"

        await app.request(True)
        await eventually(lambda: app.delay == 174)
        assert app.message["track_id"] == "one"
        await app.media(None)  # pause or no player
        await eventually(lambda: sessions[0]["released"])
        assert app.delay == 0 and app.enabled

        await app.media("one")
        await eventually(lambda: len(sessions) == 2 and app.delay == 174)
        await app.media("two")
        await eventually(lambda: len(sessions) == 3 and app.delay == 174)
        assert sessions[1]["released"] and app.message["track_id"] == "two"

        await app.media("two", restart=True)  # seek
        await eventually(lambda: len(sessions) == 4)
        assert sessions[2]["released"]
        result.put_nowait("C")  # route change
        await eventually(lambda: len(sessions) == 5)
        assert sessions[3]["released"] and app.enabled

        await app.request(False)  # toggle off or macOS suspend
        await eventually(lambda: sessions[4]["released"])
        assert app.delay == 0 and app.message["state"] == "off"
        await app.request(True)
        await eventually(lambda: len(sessions) == 6)
        await app.close()  # app exit / backend shutdown
        assert all(session["released"] for session in sessions)
        assert app.delay == 0
        assert all(m["delay_ms"] == 0 for m in messages if m["state"] != "on")

    asyncio.run(scenario())


@pytest.mark.parametrize("code, reason", [("T", PERMISSION), ("error", "Karaoke stopped."),
                                           ("L", "Karaoke could not keep up")])
def test_failures_turn_the_switch_off_and_release(lab, code, reason):
    async def scenario():
        app, _, sessions, result = lab
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        await app.request(True)
        await eventually(lambda: app.delay > 0)
        result.put_nowait(code)
        await eventually(lambda: app.message["state"] == "error")
        assert not app.enabled and app.delay == 0 and sessions[0]["released"]
        assert reason in app.message["reason"]
        await app.close()

    asyncio.run(scenario())


def test_only_silence_since_turning_on_asks_for_the_permission():
    async def scenario():
        answers, starts = asyncio.Queue(), []

        async def send(_):
            pass

        async def available():
            return True

        async def render(on_audio):
            starts.append(1)
            answer = await answers.get()
            if answer == "audio":
                await on_audio(174)
                answer = await answers.get()
            return answer

        app = Karaoke(send, available, render, retry=.001)
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        await app.request(True)
        for _ in range(3):
            answers.put_nowait("S")
        await eventually(lambda: app.message["state"] == "error")
        assert app.message["reason"] == PERMISSION and not app.enabled and len(starts) == 3

        # Heard once: later quiet passages only wait for the music.
        await app.request(True)
        for answer in ("audio", *"SSSSS"):
            answers.put_nowait(answer)
        await eventually(lambda: len(starts) == 9)
        assert app.enabled and app.error is None
        await app.close()

    asyncio.run(scenario())


def test_denied_music_access_fails_before_launching_the_helper(lab):
    async def scenario():
        app, _, sessions, _ = lab
        app.start()
        await eventually(lambda: app.available)
        await app.media(None, permission_denied=True)
        await app.request(True)
        assert not sessions and not app.enabled
        assert app.message["reason"] == AUTOMATION
        await app.close()

    asyncio.run(scenario())


@pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("xcrun"), reason="Mac SDK required")
def test_native_karaoke_probe_without_audio(tmp_path):
    import platform
    if tuple(map(int, platform.mac_ver()[0].split(".")[:2])) < (14, 2):
        pytest.skip("the helper needs macOS 14.2")
    exe = tmp_path / "AfterglowKaraoke"
    native = ROOT / "native/macos"
    subprocess.run(["xcrun", "clang++", "-std=c++17", "-O2", "-fobjc-arc", "-mmacosx-version-min=14.2",
                    str(native / "karaoke.mm"), str(native / "isolation.mm"),
                    "-framework", "Foundation", "-framework", "CoreAudio",
                    "-framework", "AudioToolbox", "-o", str(exe)], check=True)
    subprocess.run([exe, "--probe"], check=True, timeout=8)


@pytest.mark.skipif(sys.platform == "win32", reason="private Unix socket")
def test_helper_cancellation_revokes_its_socket_lease(monkeypatch, tmp_path):
    from afterglow.karaoke import run_helper

    async def scenario():
        heard = asyncio.Event()
        released = asyncio.Event()

        async def fake_helper(path):
            reader, writer = await asyncio.open_unix_connection(path)
            try:
                writer.write(b"R\n")
                await writer.drain()
                assert await reader.readexactly(1) == b"G"
                assert await reader.readexactly(1) == bytes((0x80,))  # the level, before any audio
                writer.write(b"D 174\n")
                await writer.drain()
                assert await reader.readexactly(1) == b"+"
                heard.set()
                await reader.read()
                released.set()
            finally:
                writer.close()
                await writer.wait_closed()

        async def launch(*args, **options):
            task = asyncio.create_task(fake_helper(args[-1]))

            class Process:
                async def wait(self):
                    return await task

                def terminate(self):
                    task.cancel()
            return Process()

        async def playing(delay):
            assert delay == 174

        monkeypatch.setattr(asyncio, "create_subprocess_exec", launch)
        task = asyncio.create_task(run_helper(tmp_path, playing))
        await asyncio.wait_for(heard.wait(), 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert released.is_set()

    asyncio.run(scenario())


def test_saved_legacy_view_key_is_published_without_enabling_karaoke(lab, tmp_path):
    import json

    from afterglow.config import Config
    from afterglow.engine import Engine
    from afterglow.server import Hub, handle_client_message

    async def scenario():
        app, _, sessions, _ = lab
        path = tmp_path / "config.json"
        path.write_text(json.dumps({"album_karaoke": True}))
        hub = Hub()
        engine = Engine(Config(path), hub.broadcast, cache_dir=tmp_path)
        engine.karaoke = app
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        settings = next(msg for msg in engine.snapshot() if msg["type"] == "settings")
        assert settings["album_karaoke"] is True
        await handle_client_message(engine, hub, None, '{"type":"set_settings","settings":{"map_karaoke":true}}')
        assert engine.config.settings["map_karaoke"] is True
        assert app.message["state"] == "off" and not sessions
        await handle_client_message(engine, hub, None, '{"type":"set_karaoke","enabled":true}')
        await eventually(lambda: app.message["state"] == "on")
        await app.close()

    asyncio.run(scenario())


def test_level_defaults_to_zero_and_is_always_in_the_message(lab):
    app, _, _, _ = lab
    assert app.message["singer_level"] == 0
    assert app.message["enabled"] is False


@pytest.mark.parametrize("sent, kept", [
    (0, 0), (37, 37), (100, 100), (-5, 0), (101, 100), (10 ** 30, 100),
    (True, 40), (False, 40), (50.0, 40), (12.5, 40), ("60", 40), (None, 40), ([60], 40),
])
def test_level_takes_whole_numbers_only_and_clamps(sent, kept):
    async def scenario():
        async def send(_):
            pass

        app = Karaoke(send, None, None, level=SingerLevel(40))
        await app.request(singer_level=sent)
        assert app.message["singer_level"] == kept

    asyncio.run(scenario())


def test_a_level_on_its_own_never_touches_the_switch_or_the_audio(lab):
    async def scenario():
        app, messages, sessions, result = lab
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        await app.request(singer_level=20)  # while off
        assert not app.enabled and not sessions and messages[-1]["singer_level"] == 20

        await app.request(True)
        await eventually(lambda: app.delay == 174)
        await app.request(singer_level=70)
        assert app.enabled and app.delay == 174 and messages[-1]["singer_level"] == 70
        assert len(sessions) == 1 and not sessions[0]["released"]
        count = len(messages)
        await app.request(singer_level=70)  # unchanged: nothing to publish
        await app.request({"not": "a bool"}, "loud")
        assert len(messages) == count and app.enabled

        # Kept over a track change, a helper restart and off and on again.
        await app.media("two")
        await eventually(lambda: len(sessions) == 2 and app.delay == 174)
        result.put_nowait("C")
        await eventually(lambda: len(sessions) == 3 and app.delay == 174)
        await app.request(False)
        await eventually(lambda: sessions[2]["released"])
        await app.request(True, 30)  # both at once
        await eventually(lambda: len(sessions) == 4 and app.delay == 174)
        assert app.message["singer_level"] == 30
        assert all(m["singer_level"] in (0, 20, 70, 30) for m in messages)
        await app.close()

    asyncio.run(scenario())


def test_a_level_does_not_reset_an_error(lab):
    async def scenario():
        app, _, sessions, result = lab
        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        await app.request(True)
        await eventually(lambda: app.delay > 0)
        result.put_nowait("L")
        await eventually(lambda: app.message["state"] == "error")
        await app.request(singer_level=55)
        assert app.message["state"] == "error" and app.message["singer_level"] == 55
        assert not app.enabled and len(sessions) == 1
        await app.close()

    asyncio.run(scenario())


def saving_app(save, delay, level=0):
    async def send(_):
        pass

    return Karaoke(send, None, None, level=SingerLevel(level), save=save, save_delay=delay)


def test_a_dragged_slider_is_saved_once(lab):
    async def scenario():
        saved = []
        app = saving_app(saved.append, .05)
        for level in range(1, 41):
            await app.request(singer_level=level)
        assert not saved
        await eventually(lambda: saved == [40] and app._saver is None)
        await app.request(singer_level=12)
        await eventually(lambda: saved == [40, 12])
        await app.close()
        assert saved == [40, 12]

    asyncio.run(scenario())


def test_shutdown_saves_a_level_still_waiting():
    async def scenario():
        saved = []
        app = saving_app(saved.append, 60)
        await app.request(singer_level=65)
        async with asyncio.timeout(2):
            await app.close()
        assert saved == [65]

    asyncio.run(scenario())


def test_the_live_level_works_when_it_cannot_be_saved():
    async def scenario():
        tries = []

        def save(level):
            tries.append(level)
            raise OSError("read-only")

        app = saving_app(save, .001)
        await app.request(singer_level=80)
        await eventually(lambda: tries == [80] and app._saver is None)
        assert app.message["singer_level"] == 80
        await app.close()  # one more try, and no crash
        assert tries == [80, 80]

    asyncio.run(scenario())


def test_level_is_saved_in_config_and_not_in_settings(tmp_path):
    import json

    from afterglow.config import SETTABLE_KEYS, Config

    path = tmp_path / "config.json"
    config = Config(path)
    assert config.data["karaoke_singer_level"] == 0
    config.set_karaoke_singer_level(45)
    assert Config(path).data["karaoke_singer_level"] == 45
    assert "karaoke_singer_level" not in config.settings and "karaoke_singer_level" not in SETTABLE_KEYS
    for stored, read in ((250, 100), (-1, 0), ("50", 0), (True, 0), (1.5, 0), (None, 0)):
        path.write_text(json.dumps({"karaoke_singer_level": stored}))
        assert Config(path).data["karaoke_singer_level"] == read


def test_set_karaoke_messages_reach_the_level(lab, tmp_path):
    from afterglow.config import Config
    from afterglow.engine import Engine
    from afterglow.server import Hub, handle_client_message

    async def scenario():
        app, messages, sessions, _ = lab
        hub = Hub()
        engine = Engine(Config(tmp_path / "config.json"), hub.broadcast, cache_dir=tmp_path)
        engine.karaoke = app

        async def client(body):
            await handle_client_message(engine, hub, None, '{"type":"set_karaoke",%s}' % body)

        app.start()
        await eventually(lambda: app.available)
        await app.media("one")
        await client('"singer_level":15')
        assert not app.enabled and not sessions and app.singer_level == 15
        await client('"enabled":true,"singer_level":60')
        await eventually(lambda: app.message["state"] == "on")
        await client('"singer_level":true')
        assert app.singer_level == 60 and app.enabled
        assert engine.snapshot()[-1]["singer_level"] == 60
        await client('"enabled":false')
        assert not app.enabled and messages[-1]["singer_level"] == 60
        await app.close()

    asyncio.run(scenario())


@pytest.mark.skipif(sys.platform == "win32", reason="private Unix socket")
def test_helper_gets_level_changes_at_once_and_after_a_restart(monkeypatch, tmp_path):
    from afterglow.karaoke import run_helper

    level = SingerLevel(25)

    async def session(first, changes):
        heard = []
        ready = asyncio.Event()
        done = asyncio.Event()

        async def fake_helper(path):
            reader, writer = await asyncio.open_unix_connection(path)
            try:
                writer.write(b"R\n")
                await writer.drain()
                assert await reader.readexactly(2) == b"G" + bytes((0x80 | first,))
                writer.write(b"D 174\n")
                await writer.drain()
                ready.set()
                while len(heard) < len(changes):
                    byte = await reader.readexactly(1)
                    if byte != b"+":
                        heard.append(byte[0] - 0x80)
                        done.set()
                writer.write(b"S\n")
                await writer.drain()
                await reader.read()
            finally:
                writer.close()

        async def launch(*args, **options):
            task = asyncio.create_task(fake_helper(args[-1]))

            class Process:
                async def wait(self):
                    return await task

                def terminate(self):
                    task.cancel()
            return Process()

        async def playing(delay):
            pass

        monkeypatch.setattr(asyncio, "create_subprocess_exec", launch)
        task = asyncio.create_task(run_helper(tmp_path, playing, level))
        await asyncio.wait_for(ready.wait(), 2)
        for value in changes:
            done.clear()
            level.set(value)
            await asyncio.wait_for(done.wait(), 2)
        assert await asyncio.wait_for(task, 2) == "S"
        assert heard == changes and level.on_change is None

    async def scenario():
        await session(25, [0, 100, 60])
        await session(60, [61])

    asyncio.run(scenario())
