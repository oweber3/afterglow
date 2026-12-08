"""The macOS platform code (afterglow/platform/macos/). Most tests are pure and
run anywhere: the reader against a fake script runner, the descriptor
conversion against fake descriptors, the monitor maths. The tests marked
`mac_only` touch the real system (PyObjC) but never launch or control Music.
Song data is made up."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from afterglow.platform import macos
from afterglow.platform.base import MediaReadError
from afterglow.platform.base import MediaReader as ReaderProtocol
from afterglow.platform.base import MediaSnapshot
from afterglow.platform.macos import applescript as A
from afterglow.platform.macos import media as M
from afterglow.platform.macos import monitors as MON

mac_only = pytest.mark.skipif(sys.platform != "darwin", reason="needs macOS (PyObjC)")


# -- descriptor conversion -----------------------------------------------------
class FakeDesc:
    def __init__(self, kind: str, value=None, items=(), type_code: str | None = None):
        self.kind, self.value, self.items, self.type_code = kind, value, list(items), type_code

    def descriptorType(self):
        return A.fourcc(self.kind)

    def numberOfItems(self):
        return len(self.items)

    def descriptorAtIndex_(self, i):
        return self.items[i - 1]

    def stringValue(self):
        return self.value

    def booleanValue(self):
        return self.value

    def int32Value(self):
        return self.value

    def doubleValue(self):
        return self.value

    def typeCodeValue(self):
        return A.fourcc(self.type_code)

    def data(self):
        return self.value


def test_to_python_converts_every_kind_the_scripts_return():
    desc = FakeDesc("list", items=[
        FakeDesc("utxt", "playing"), FakeDesc("doub", 12.345), FakeDesc("long", 7),
        FakeDesc("true", True), FakeDesc("fals", False), FakeDesc("type", type_code="msng"),
        FakeDesc("JPEG", b"\xff\xd8art"), FakeDesc("list", items=[]),
    ])
    assert A.to_python(desc) == ["playing", 12.345, 7, True, False, None, b"\xff\xd8art", []]
    assert A.to_python(None) is None


# -- the reader, against a fake runner ----------------------------------------
PID = "1A2B3C4D5E6F7788"
PLAYING = ["playing", 61.234, "Paper Lanterns", "The Made-Up Band", "Night Garden", 215.5, PID]


class FakeRunner:
    """ScriptRunner.run's stand-in: `result` for every script but the
    shuffle/repeat one, which answers `modes`."""

    def __init__(self, result=None, error: int | None = None, modes=(False, "off"), t0=1_000_000.0,
                 ms=47.0, host_failed: bool = False):
        self.result, self.error, self.modes = result, error, modes
        self.t0, self.ms, self.host_failed = t0, ms, host_failed
        self.calls = []

    async def __call__(self, source, cache=True, timed=False):
        self.calls.append((source, cache))
        if self.error is not None:
            raise A.ScriptError(self.error, "fake", host_failed=self.host_failed)
        value = list(self.modes) if source == M.MODES_SCRIPT else self.result
        return (value, self.t0, self.ms) if timed else value


def reader(runner, running=True, now=1_000_000.0):
    clock = {"now": now}
    r = M.MediaReader(run=runner, is_running=lambda: running, clock=lambda: clock["now"])
    r.test_clock = clock
    return r


def test_reader_satisfies_the_protocol():
    assert isinstance(reader(FakeRunner()), ReaderProtocol)


def test_a_playing_track_becomes_a_snapshot():
    r = reader(FakeRunner(PLAYING))
    s = asyncio.run(r.read())
    assert s is not None and r.apple_music_open is True
    assert (s.title, s.artist, s.album) == ("Paper Lanterns", "The Made-Up Band", "Night Garden")
    assert s.source_app == "com.apple.Music"
    assert s.duration_ms == 215_500 and s.position_ms == 61_234 and s.playing is True
    assert s.updated_at_ms == 1_000_000 + M.POSITION_LAG_MS  # the position is the script's first event
    assert s.thumbnail == PID and s.shuffle is False and s.repeat == "none"
    assert all(s.controls.values())


def test_the_source_is_not_read_as_apple_music_for_windows_stale_timer():
    from afterglow.clock import STALE_PLAYERS

    assert not any(m in M.SOURCE_APP.lower() for m in STALE_PLAYERS)


@pytest.mark.parametrize("state,playing", [("paused", False), ("fast forwarding", True)])
def test_player_states(state, playing):
    s = asyncio.run(reader(FakeRunner([state, *PLAYING[1:]])).read())
    assert s is not None and s.playing is playing


@pytest.mark.parametrize("rep,name", [("off", "none"), ("one", "track"), ("all", "list")])
def test_repeat_names_match_the_protocol(rep, name):
    assert asyncio.run(reader(FakeRunner(PLAYING, modes=(True, rep))).read()).repeat == name


def test_shuffle_and_repeat_are_read_every_two_seconds_and_after_their_controls():
    runner = FakeRunner(PLAYING, modes=(False, "off"))
    r = reader(runner)

    def modes_reads():
        return sum(src == M.MODES_SCRIPT for src, _ in runner.calls)

    asyncio.run(r.read())
    assert modes_reads() == 1
    r.test_clock["now"] += 500
    runner.modes = (True, "all")
    assert asyncio.run(r.read()).shuffle is False  # not due yet: last known values
    assert modes_reads() == 1
    r.test_clock["now"] += M.MODES_INTERVAL_MS
    s = asyncio.run(r.read())
    assert (s.shuffle, s.repeat, modes_reads()) == (True, "list", 2)
    runner.modes = (True, "one")
    asyncio.run(r.control("repeat"))
    assert asyncio.run(r.read()).repeat == "track" and modes_reads() == 3


def test_unknown_shuffle_turns_those_controls_off():
    s = asyncio.run(reader(FakeRunner(PLAYING, modes=(None, None))).read())
    assert s.shuffle is None and s.repeat is None
    assert s.controls["shuffle"] is False and s.controls["repeat"] is False and s.controls["next"] is True


def test_a_stream_without_duration_cannot_seek():
    values = list(PLAYING)
    values[5] = None
    s = asyncio.run(reader(FakeRunner(values)).read())  # duration missing
    assert s.duration_ms is None and s.controls["seek"] is False and s.controls["next"] is True


def test_nothing_loaded_or_no_title_is_nothing_playing():
    assert asyncio.run(reader(FakeRunner([])).read()) is None
    assert asyncio.run(reader(FakeRunner(["playing", 0.0, "  ", "", "", None, PID])).read()) is None


def test_music_closed_is_never_asked_anything():
    runner = FakeRunner(PLAYING)
    r = reader(runner, running=False)
    assert asyncio.run(r.read()) is None
    assert r.apple_music_open is False
    assert asyncio.run(r.control("play_pause")) is False
    assert asyncio.run(r.read_thumbnail(PID)) is None
    assert runner.calls == []


def test_permission_refused_reports_nothing_and_remembers(caplog):
    r = reader(FakeRunner(error=A.ERR_NOT_PERMITTED))
    assert asyncio.run(r.read()) is None
    assert r.permission_denied is True and r.apple_music_open is True
    assert "Automation" in caplog.text


def test_a_timeout_is_not_an_empty_read():
    """Music answering nothing in time says nothing about what it plays: it
    used to come back as "nothing playing" and clear the track after the grace
    period (AG19)."""
    r = reader(FakeRunner(error=A.ERR_TIMEOUT))
    with pytest.raises(MediaReadError):
        asyncio.run(r.read())
    assert asyncio.run(reader(FakeRunner(PLAYING)).read()).title == "Paper Lanterns"  # a real read still answers


def test_engine_keeps_the_track_while_reads_time_out(tmp_path):
    """Repeated timeouts must not clear a playing track, while a real "nothing
    loaded" answer still does (AG19)."""
    from afterglow.clock import PositionClock  # noqa: F401  (the engine builds one)
    from afterglow.config import Config
    from afterglow.engine import NOTHING_PLAYING_GRACE_MS, Engine, now_ms

    class Reader:
        apple_music_open = True
        mode = "ok"

        async def read(self):
            if self.mode == "timeout":
                raise MediaReadError("Music didn't answer in time")
            if self.mode == "nothing":
                return None
            return MediaSnapshot(source_app=M.SOURCE_APP, title="Paper Lanterns", artist="The Made-Up Band",
                                 album="Night Garden", duration_ms=215_000, position_ms=30_000,
                                 updated_at_ms=now_ms(), playing=True, thumbnail=PID)

        async def control(self, action, position_ms=None):
            return False

        async def read_thumbnail(self, thumbnail):
            return None

    async def go():
        async def broadcast(msg, topic=None):
            return None

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                        lyrics_fetcher=lyrics)
        engine.reader = Reader()
        await engine.poll_media()
        track = engine.track
        assert track is not None and track.title == "Paper Lanterns"
        # Well past the grace period: a read that failed says nothing.
        engine._nothing_since = now_ms() - NOTHING_PLAYING_GRACE_MS - 1
        engine.reader.mode = "timeout"
        await engine.poll_media()
        assert engine.track is track
        # The player really having nothing loaded still clears it.
        engine.reader.mode = "nothing"
        await engine.poll_media()
        assert engine.track is None
        engine._cancel_lyrics()

    asyncio.run(go())


def test_repeated_read_failures_clear_a_track_that_stopped_answering(tmp_path):
    """A player that only times out kept the last song shown as playing for the
    rest of the session: every failed read just returned (AG19). A read that
    works again starts the count over, so a brief timeout changes nothing."""
    from afterglow.config import Config
    from afterglow.engine import READ_FAILURE_GRACE_MS, Engine, now_ms

    class Reader:
        apple_music_open = True
        failing = False

        async def read(self):
            if self.failing:
                raise MediaReadError("Music didn't answer in time")
            return MediaSnapshot(source_app=M.SOURCE_APP, title="Paper Lanterns", artist="The Made-Up Band",
                                 album="Night Garden", duration_ms=215_000, position_ms=30_000,
                                 updated_at_ms=now_ms(), playing=True, thumbnail=PID)

        async def control(self, action, position_ms=None):
            return False

        async def read_thumbnail(self, thumbnail):
            return None

    async def go():
        sent = []

        async def broadcast(msg, topic=None):
            sent.append(msg)

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                        lyrics_fetcher=lyrics)
        engine.reader = Reader()
        await engine.poll_media()
        track = engine.track
        assert track is not None
        # A failing read right after a good one: the song stays.
        engine.reader.failing = True
        await engine.poll_media()
        assert engine.track is track and engine._read_failed_since is not None
        # Well past the grace period of nothing but failures: the song goes.
        engine._read_failed_since = now_ms() - READ_FAILURE_GRACE_MS - 1
        await engine.poll_media()
        assert engine.track is None
        assert any(m["type"] == "track" and m["track"] is None for m in sent)
        # Reading again starts over: a brief failure later keeps the song.
        engine.reader.failing = False
        await engine.poll_media()
        assert engine.track is not None and engine._read_failed_since is None
        engine.reader.failing = True
        await engine.poll_media()
        assert engine.track is not None
        engine._cancel_lyrics()
        engine._cancel_art()

    asyncio.run(go())


def test_music_quitting_mid_call_is_closed():
    r = reader(FakeRunner(error=-600))
    assert asyncio.run(r.read()) is None and r.apple_music_open is False


@pytest.mark.parametrize("action,needle", [
    ("play_pause", "playpause"), ("next", "next track"), ("previous", "back track"),
    ("shuffle", "set shuffle enabled to not shuffle enabled"), ("repeat", "set song repeat to all"),
])
def test_controls_send_the_music_command(action, needle):
    runner = FakeRunner(True)
    assert asyncio.run(reader(runner).control(action)) is True
    source, cache = runner.calls[0]
    assert needle in source and 'tell application id "com.apple.Music"' in source and cache is True


def test_seek_uses_seconds_with_a_dot_whatever_the_locale():
    runner = FakeRunner(True)
    assert asyncio.run(reader(runner).control("seek", 61_234)) is True
    source, cache = runner.calls[0]
    assert "set player position to 61.234" in source and cache is False
    assert asyncio.run(reader(runner).control("seek", -5)) is True
    assert "set player position to 0.000" in runner.calls[1][0]


def test_bad_controls_are_refused_without_asking():
    runner = FakeRunner(True)
    r = reader(runner)
    assert asyncio.run(r.control("dance")) is False
    assert asyncio.run(r.control("seek")) is False  # no position
    assert runner.calls == []


def test_refused_control_is_false():
    assert asyncio.run(reader(FakeRunner(error=-1708)).control("next")) is False


def test_artwork_is_read_for_the_same_track_only():
    runner = FakeRunner([PID, b"\x89PNG fake art"])
    r = reader(runner)
    assert asyncio.run(r.read_thumbnail(PID)) == b"\x89PNG fake art"
    source, cache = runner.calls[0]
    # One script for every song, so the helper compiles it once (AG56).
    assert source == M.ART_SCRIPT and cache is True
    runner.result = [PID, None]  # the same song, no artwork: confirmed
    assert asyncio.run(r.read_thumbnail(PID)) is None
    runner.result = ["0F1E2D3C4B5A6978", b"the next song's art"]  # the song changed meanwhile
    with pytest.raises(MediaReadError):
        asyncio.run(r.read_thumbnail(PID))
    assert asyncio.run(r.read_thumbnail(None)) is None
    assert len(runner.calls) == 3
    assert {src for src, _ in runner.calls} == {M.ART_SCRIPT}  # never a per-song source


def test_a_failed_artwork_read_is_not_a_song_without_a_cover():
    """Music timing out (or its helper dying) on the artwork used to come back
    as None, "this song has no cover", which stopped the retries for the whole
    song: the cover that arrived a second later was never shown (AG56)."""
    for error in (A.ERR_TIMEOUT, A.ERR_HOST_FAILED):
        r = reader(FakeRunner(error=error))
        with pytest.raises(MediaReadError):
            asyncio.run(r.read_thumbnail(PID))
    # A real answer for a song with no cover is still None (see above).
    assert asyncio.run(reader(FakeRunner([PID, None])).read_thumbnail(PID)) is None


def test_a_helper_that_exits_is_told_apart_from_music_timing_out():
    """The reader restarts its helper both after a timeout and after the helper
    died; only the second says the helper failed, and the log names which (AG19)."""
    async def reason(error, host_failed=False):
        r = reader(FakeRunner(error=error, host_failed=host_failed))
        with pytest.raises(MediaReadError) as caught:
            await r.read()
        return str(caught.value)

    assert "didn't answer in time" in asyncio.run(reason(A.ERR_TIMEOUT))
    assert "helper failed" in asyncio.run(reason(A.ERR_HOST_FAILED, host_failed=True))


def test_a_helper_that_cannot_be_started_is_a_failed_helper():
    """A helper that won't launch (its interpreter or module is gone) raised a
    bare OSError out of the runner, past the reader: the engine's grace never
    saw it, so the song it shows was never cleared (AG19)."""
    async def go():
        missing = str(Path(__file__).with_name("no-such-script-host"))
        runner = A.ScriptRunner(command=[missing])
        try:
            with pytest.raises(A.ScriptError) as caught:
                await runner.run("return 1")
            assert caught.value.number == A.ERR_HOST_FAILED
            assert caught.value.host_failed is True
            with pytest.raises(MediaReadError, match="helper failed"):
                await M.MediaReader(run=runner.run, is_running=lambda: True).read()
        finally:
            await runner.close()

    asyncio.run(go())


def test_a_song_music_has_no_cover_for_is_asked_once(tmp_path):
    """Music won't add a cover to a streamed song later, so asking again every
    five seconds only re-read and re-compiled the artwork script (AG56)."""
    from afterglow.config import Config
    from afterglow.engine import Engine

    class Runner(FakeRunner):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.art_reads = 0

        async def __call__(self, source, cache=True, timed=False):
            if "artworks of trk" in source:
                self.art_reads += 1
                self.calls.append((source, cache))
                return [PID, None]  # Music's answer for a song it has no cover of
            return await super().__call__(source, cache, timed)

    async def go():
        async def broadcast(msg, topic=None):
            return None

        async def covers(*args, **kwargs):
            return None  # nothing found online either

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                        lyrics_fetcher=lyrics, cover_fetcher=covers)
        runner = Runner(PLAYING, t0=time.time() * 1000)
        engine.reader = reader(runner, now=time.time() * 1000)
        await engine.poll_media()  # the track and its first cover check
        for _ in range(50):
            await asyncio.sleep(0.01)
        assert runner.art_reads == 1
        for _ in range(3):  # the five-second check, three times over
            engine._next_art_check_ms = 0
            await engine.poll_media()
            for _ in range(5):
                await asyncio.sleep(0.01)
        assert runner.art_reads == 1  # asked once, not every five seconds
        engine._cancel_art()
        engine._cancel_lyrics()

    asyncio.run(go())


def _png(colour=(40, 40, 200)) -> bytes:
    """A tiny real PNG: the engine reads the cover to take its colors."""
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), colour).save(buf, "PNG")
    return buf.getvalue()


def test_a_confirmed_miss_still_gets_one_late_cover_read(tmp_path):
    """A confirmed "no artwork" stopped every further read for the song, so a
    streaming cover that arrived half a minute later was never shown (AG56).
    The late read is made once, not every five seconds."""
    from afterglow.config import Config
    from afterglow.engine import ART_LATE_RETRY_S, Engine

    class Runner(FakeRunner):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.art_reads = 0
            self.art = None  # Music has no cover for this song until it does

        async def __call__(self, source, cache=True, timed=False):
            if "artworks of trk" in source:
                self.art_reads += 1
                self.calls.append((source, cache))
                return [PID, self.art]
            return await super().__call__(source, cache, timed)

    async def go():
        async def broadcast(msg, topic=None):
            return None

        async def covers(*args, **kwargs):
            return None  # nothing found online either

        async def lyrics(*args, **kwargs):
            return SimpleNamespace(status="not_found", lines=[], plain=None)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                        lyrics_fetcher=lyrics, cover_fetcher=covers)
        runner = Runner(PLAYING, t0=time.time() * 1000)
        engine.reader = reader(runner, now=time.time() * 1000)
        await engine.poll_media()
        for _ in range(50):
            await asyncio.sleep(0.01)
        assert runner.art_reads == 1  # Music's confirmed "no artwork"
        # The one late read is scheduled, not taken (ART_LATE_RETRY_S away).
        assert engine._art_late_for == engine.track.id
        assert engine._art_late_at > time.monotonic() + ART_LATE_RETRY_S / 2
        for _ in range(3):  # the five-second checks: not asked again
            engine._next_art_check_ms = 0
            await engine.poll_media()
            for _ in range(5):
                await asyncio.sleep(0.01)
        assert runner.art_reads == 1
        engine._art_late_at = 0  # that late read is due
        runner.art = _png()
        for _ in range(3):
            engine._next_art_check_ms = 0
            await engine.poll_media()
            for _ in range(5):
                await asyncio.sleep(0.01)
        assert runner.art_reads == 2  # the one late read, which found the cover
        assert engine.track.art_url and engine.track.art_url.startswith("/art/")
        engine._cancel_art()
        engine._cancel_lyrics()

    asyncio.run(go())


def test_a_song_music_has_no_artwork_for_gets_the_online_cover_at_once(tmp_path):
    """Music answers `count of artworks` = 0 (ART_SCRIPT: missing value) for many
    streamed songs; the engine looks the cover up online without waiting."""
    import io

    from PIL import Image

    from afterglow.config import Config
    from afterglow.engine import Engine

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (40, 40, 200)).save(buf, "PNG")
    online = buf.getvalue()

    class Runner(FakeRunner):
        async def __call__(self, source, cache=True, timed=False):
            if "artworks of trk" in source:
                self.calls.append((source, cache))
                return [PID, None]  # no artwork in Music's cache: a confirmed miss
            return await super().__call__(source, cache, timed)

    asked = []

    async def covers(key, title, artist, album, duration_ms):
        asked.append((title, artist, album))
        return online

    async def go():
        sent = []

        async def broadcast(msg, topic=None):
            sent.append(msg)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                        lyrics_fetcher=lambda *a, **k: asyncio.sleep(0), cover_fetcher=covers)
        runner = Runner(PLAYING, t0=__import__("time").time() * 1000)
        engine.reader = reader(runner)
        assert engine.reader.art_fallback_wait_ms == 0
        await engine.poll_media()
        for _ in range(1000):  # up to 10 s: slow CI runners
            if engine.track.art_url:
                break
            await asyncio.sleep(0.01)
        assert asked == [("Paper Lanterns", "The Made-Up Band", "Night Garden")]
        assert engine.track.art_url and engine.track.art_url.startswith("/art/")
        assert any(m["type"] == "track" and m["track"]["art_url"] == engine.track.art_url for m in sent)

    asyncio.run(go())


# -- monitors -----------------------------------------------------------------
def test_edid_maker_letters():
    assert MON.edid_maker(0x0610) == "APP"
    assert MON.edid_maker(0x10AC) == "DEL"
    assert MON.edid_maker(0) == "UNK"


def test_monitor_ids_are_stable_and_tell_twins_apart():
    a = MON.monitor_id(0x10AC, 0xA0C4, 12345, 1)
    assert a == MON.monitor_id(0x10AC, 0xA0C4, 12345, 7)  # serial known: the port doesn't matter
    assert a.startswith("DELA0C4-")
    assert MON.monitor_id(0x10AC, 0xA0C4, 0, 1) != MON.monitor_id(0x10AC, 0xA0C4, 0, 2)


def test_monitor_entry_is_points_times_its_own_scale():
    """Matches electron/lib/match.js's non-Windows rule: bounds x scaleFactor."""
    m = MON.monitor_entry(vendor=0x0610, model=0xA055, serial=0, unit=0, name="Built-in Retina Display",
                          main=True, x=0, y=0, width=1512, height=982, scale=2.0, rotation=0.0)
    assert (m["x"], m["y"], m["width"], m["height"], m["scale"]) == (0, 0, 3024, 1964, 2.0)
    assert m["primary"] is True and m["orientation"] == "landscape" and m["rotation"] == 0
    side = MON.monitor_entry(vendor=0x10AC, model=1, serial=9, unit=1, name="Side", main=False,
                             x=-1080, y=-200, width=1080, height=1920, scale=1.0, rotation=90.0)
    assert (side["x"], side["y"], side["orientation"], side["rotation"]) == (-1080, -200, "portrait", 90)
    assert set(m) == {"id", "name", "primary", "x", "y", "width", "height", "rotation", "orientation", "scale"}


# -- the small entry points ------------------------------------------------------
def test_cache_dir_is_library_caches(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    assert macos.cache_dir() == tmp_path / "Library" / "Caches" / "Afterglow"
    assert macos.cache_dir("lyrics") == tmp_path / "Library" / "Caches" / "Afterglow" / "lyrics"


def test_stdin_probe_and_dpi_are_no_ops():
    assert macos.stdin_read_pending(0.5) is False
    assert macos.enable_dpi_awareness() is None


# -- the real system (never launches or controls Music) -----------------------
@mac_only
def test_every_script_compiles():
    from Foundation import NSAppleScript

    sources = [M.READ_SCRIPT, M.MODES_SCRIPT, M.ART_SCRIPT, M.seek_script(1000)]
    sources += [M._wrap(body) for body in M.CONTROL_SCRIPTS.values()]
    for src in sources:
        ok, err = NSAppleScript.alloc().initWithSource_(src).compileAndReturnError_(None)
        assert ok, (err, src)


@mac_only
def test_real_monitors_have_the_expected_shape():
    mons = macos.detect_monitors()
    assert mons, "a Mac always has at least one active display"
    assert sum(m["primary"] for m in mons) == 1
    for m in mons:
        assert m["width"] > 0 and m["height"] > 0 and m["scale"] >= 1
    assert mons == macos.detect_monitors()  # same ids every time


@mac_only
def test_music_app_lookup_needs_no_permission():
    assert macos.apple_music_installed() in (True, False)
    assert isinstance(M.music_running(), bool)


@mac_only
def test_runner_runs_scripts_in_the_helper_process_and_restarts_it():
    """No Apple events are sent: the scripts only build values or raise."""
    async def go():
        runner = A.ScriptRunner()
        try:
            assert await runner.run('return {"a", 1.5, 2, true, missing value}') == ["a", 1.5, 2, True, None]
            value, t0, ms = await runner.run('return "x"', timed=True)
            assert value == "x" and t0 > 1e12 and ms >= 0
            with pytest.raises(A.ScriptError) as e:
                await runner.run('error "nope" number -1743')
            assert e.value.number == A.ERR_NOT_PERMITTED
            data = await runner.run('return «data rdat0102FF»', cache=False)
            assert data == b"\x01\x02\xff"
            first = runner._proc
            first.kill()
            await first.wait()
            assert await runner.run("return 3") == 3  # a new helper
            assert runner._proc is not first
        finally:
            await runner.close()

    asyncio.run(go())


def test_helper_process_round_trip_without_pyobjc(monkeypatch):
    """script_host.serve over in-memory pipes, with run_script faked."""
    import io
    import json

    from afterglow.platform.macos import script_host

    def fake_run(source, compiled):
        if source == "boom":
            raise A.ScriptError(-1728, "can't get that")
        return ["ok", b"\x00art", 1.5]

    monkeypatch.setattr(A, "run_script", fake_run)
    out = io.StringIO()
    script_host.serve(io.StringIO('{"id": 1, "source": "go"}\n\nnot json\n{"id": 2, "source": "boom"}\n'), out)
    first, second = [json.loads(line) for line in out.getvalue().splitlines()]
    assert first["id"] == 1 and first["ok"] and script_host.decode(first["value"]) == ["ok", b"\x00art", 1.5]
    assert second == {"id": 2, "ok": False, "number": -1728, "message": "AppleScript error -1728: can't get that"}


def test_frozen_builds_start_the_helper_through_the_backend_executable(monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert A.host_command() == [sys.executable, "--macos-script-host"]
    monkeypatch.setattr(sys, "frozen", False)
    assert A.host_command()[1:] == ["-m", "afterglow.platform.macos.script_host"]


def test_helper_process_stops_quietly_when_the_backend_goes_away(monkeypatch):
    import io

    from afterglow.platform.macos import script_host

    class Gone(io.StringIO):
        def write(self, s):
            raise BrokenPipeError(32, "Broken pipe")

    monkeypatch.setattr(A, "run_script", lambda source, compiled: 1)
    script_host.serve(io.StringIO('{"id": 1, "source": "x"}\n{"id": 2, "source": "y"}\n'), Gone())  # no raise
