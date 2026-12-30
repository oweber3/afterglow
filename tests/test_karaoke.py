"""Karaoke lifecycle with a fake helper. No Core Audio capture or device I/O."""

import asyncio
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from afterglow.karaoke import AUTOMATION, Karaoke, PERMISSION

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
