"""The platform boundary (afterglow/platform/): Windows results unchanged, the
shims at the old import paths, and a backend that starts where there is no
media reader or whose packages are missing (the fallbacks). The macOS
implementation itself is tested in tests/test_platform_macos.py."""

from __future__ import annotations

import asyncio
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

import afterglow.platform as plat
from afterglow import audio, lyrics, lyrics_amll, motion_art
from afterglow.platform import macos, windows
from afterglow.platform.base import MediaReader, MediaSnapshot, NoAudio, NullMediaReader, no_controls

ROOT = Path(__file__).resolve().parent.parent
win_only = pytest.mark.skipif(sys.platform != "win32", reason="Windows implementation")


# -- cache folders: Windows results are exactly today's paths ----------------
def test_windows_cache_dir_equals_the_old_hard_coded_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    old = tmp_path / "Afterglow" / "cache"
    assert windows.cache_dir() == old
    assert windows.cache_dir("lyrics") == old / "lyrics"
    assert windows.cache_dir("amll") == old / "amll"
    assert windows.cache_dir("motion") == old / "motion"
    assert windows.cache_dir("art") == old / "art"


def test_windows_cache_dir_without_localappdata_uses_the_home_fallback(monkeypatch, tmp_path):
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    assert windows.cache_dir("lyrics") == tmp_path / "AppData" / "Local" / "Afterglow" / "cache" / "lyrics"


@win_only
def test_every_module_cache_default_goes_through_the_boundary(monkeypatch, tmp_path):
    import afterglow.engine as engine

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    old = tmp_path / "Afterglow" / "cache"
    assert engine.default_cache_dir() == old
    assert lyrics.default_cache_dir() == old / "lyrics"
    assert lyrics_amll.default_amll_cache_dir() == old / "amll"
    assert motion_art.default_cache_dir() == old / "motion"
    assert plat.cache_dir("lyrics") == old / "lyrics"


# -- the old import paths still work -----------------------------------------
@win_only
def test_shims_are_the_moved_modules():
    import afterglow.monitors
    import afterglow.smtc
    from afterglow.platform.windows import media, monitors

    assert afterglow.smtc is media
    assert afterglow.monitors is monitors
    from afterglow.smtc import MediaReader as Reader, MediaSnapshot as Snap, Status, pick_session  # noqa: F401

    assert Snap is MediaSnapshot and Reader is media.MediaReader


def test_audio_names_still_resolve_in_the_old_module():
    from afterglow.platform.windows import audio as win_audio

    assert audio.LoopbackCapture is win_audio.LoopbackCapture
    assert audio._com_init is win_audio._com_init
    with pytest.raises(AttributeError):
        audio.NoSuchThing  # noqa: B018


def test_monitors_module_runs_as_a_script_on_windows():
    if sys.platform != "win32":
        pytest.skip("Windows only")
    out = subprocess.run([sys.executable, "-m", "afterglow.monitors"], cwd=ROOT, capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.lstrip().startswith("[")


# -- the interface ------------------------------------------------------------
def test_null_reader_and_no_audio_satisfy_the_interfaces():
    reader = NullMediaReader()
    assert isinstance(reader, MediaReader)
    assert asyncio.run(reader.read()) is None
    assert asyncio.run(reader.control("play_pause")) is False
    assert asyncio.run(reader.read_thumbnail(object())) is None
    src = NoAudio()
    src.start()
    assert src.read() is None  # "no device"
    src.stop()


@win_only
def test_the_windows_reader_satisfies_the_protocol():
    assert isinstance(plat.create_media_reader(), MediaReader)


def test_media_snapshot_is_platform_neutral():
    s = MediaSnapshot("app", "T", "A", "B", 1000, 0, 5, True, None)
    assert s.controls == no_controls() and s.shuffle is None and s.repeat is None


def test_audio_stream_without_a_device_yields_silence():
    async def first():
        gen = audio.audio_stream(source=NoAudio())
        try:
            return await gen.__anext__()
        finally:
            await gen.aclose()

    msg = asyncio.run(first())
    assert msg["type"] == "audio" and msg["level"] == 0.0 and msg["beat"] is False


# -- other platforms ------------------------------------------------------------
def test_implementation_is_chosen_by_sys_platform():
    assert plat.implementation_name("win32") == "windows"
    assert plat.implementation_name("darwin") == "macos"
    assert plat.implementation_name("linux") == "macos"  # stubs -> fallbacks


def test_macos_audio_comes_from_the_desktop_app():
    from afterglow.audiofeed import FEED

    assert macos.create_audio_source() is FEED  # tests/test_audiofeed.py has the rest


class _Unwritten:
    """A platform implementation with nothing written (what Linux gets in effect)."""

    def __getattr__(self, name):
        def stub(*args):
            raise NotImplementedError(f"{name}: not written")
        return stub


class _NoPackages:
    """A platform implementation whose packages aren't installed (PyObjC missing)."""

    def __getattr__(self, name):
        def stub(*args):
            raise ImportError("No module named 'AppKit'")
        return stub


@pytest.mark.parametrize("impl", [_Unwritten(), _NoPackages()])
def test_the_fallbacks_when_the_platform_has_no_implementation(monkeypatch, tmp_path, impl):
    monkeypatch.setattr(plat, "_impl", lambda: impl)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert isinstance(plat.create_media_reader(), NullMediaReader)
    assert plat.apple_music_installed() is None
    assert plat.detect_monitors() == []
    assert plat.enable_dpi_awareness() is None
    assert isinstance(plat.create_audio_source(), NoAudio)
    assert plat.audio_from_app() is False
    assert plat.stdin_read_pending(0.01) is False
    assert plat.cache_dir("lyrics") == tmp_path / "Afterglow" / "cache" / "lyrics"  # the pre-boundary path


_NO_WINRT = textwrap.dedent('''
    import asyncio, importlib.abc, sys, tempfile
    from pathlib import Path

    # winrt, and PyObjC too (so on a real Mac this is the "packages missing" fallback).
    BLOCKED = ("winrt", "objc", "AppKit", "Foundation", "Quartz", "CoreFoundation")

    class Block(importlib.abc.MetaPathFinder):
        def find_spec(self, name, path=None, target=None):
            if name.split(".")[0] in BLOCKED:
                raise ImportError(f"{name} blocked for this test")

    sys.meta_path.insert(0, Block())
    import afterglow.engine, afterglow.server, afterglow.__main__  # noqa: F401
    assert not any(m == "winrt" or m.startswith("winrt.") for m in sys.modules), "winrt was imported"
    assert "afterglow.platform.windows.media" not in sys.modules

    sys.platform = "darwin"   # from here on this is "a Mac" as far as afterglow is concerned
    from afterglow.config import Config
    from afterglow.engine import Engine

    async def main():
        tmp = Path(tempfile.mkdtemp())
        sent = []

        async def broadcast(msg, topic=None):
            sent.append(msg["type"])

        engine = Engine(Config(tmp / "config.json"), broadcast, cache_dir=tmp / "cache")
        task = asyncio.create_task(engine.run())
        await asyncio.sleep(1.0)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        assert engine.track is None and engine.monitors == []
        assert engine._status_msg()["apple_music_installed"] is None
        assert engine._status_msg()["apple_music_open"] is None

    asyncio.run(main())
    assert not any(m == "winrt" or m.startswith("winrt.") for m in sys.modules)
    print("ok")
''')


def test_engine_imports_and_runs_with_winrt_unavailable():
    out = subprocess.run([sys.executable, "-c", _NO_WINRT], cwd=ROOT, capture_output=True, text=True,
                         timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stderr[-2000:]


def test_audio_stream_says_unavailable_where_the_platform_cannot_capture(monkeypatch):
    """The server then reports audio "unavailable" instead of streaming silence."""
    from afterglow.platform.base import AudioUnavailable
    from afterglow.server import AudioUnavailable as ServerAudioUnavailable

    monkeypatch.setattr(plat, "_impl", lambda: _Unwritten())

    async def first():
        gen = audio.audio_stream()
        try:
            return await gen.__anext__()
        finally:
            await gen.aclose()

    with pytest.raises(AudioUnavailable):
        asyncio.run(first())
    assert ServerAudioUnavailable is AudioUnavailable
