"""Engine: lyrics lookup wiring and settings. Fake media reader and fake
lyrics fetcher: no network, no media session. Lyrics are made up."""

from __future__ import annotations

import asyncio
import json
import time
from types import SimpleNamespace

from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.smtc import MediaSnapshot

LINES = [
    {"start_ms": 1000, "end_ms": 4000, "text": "Made-up first line"},
    {"start_ms": 4000, "end_ms": 9000, "text": "Made-up second line"},
]
SYNCED = SimpleNamespace(status="synced", lines=LINES, plain=None)
PLAIN = SimpleNamespace(status="plain", lines=[], plain="Made-up first line\nMade-up second line")
NOT_FOUND = SimpleNamespace(status="not_found", lines=[], plain=None)


def now_ms() -> int:
    return int(time.time() * 1000)


def snap(title="Paper Lanterns", duration_ms=215_000, playing=True):
    return MediaSnapshot("app", title, "Made Up Band", "Imaginary", duration_ms,
                         1000, now_ms(), playing, None)


class FakeReader:
    def __init__(self):
        self.snap = None

    async def read(self):
        return self.snap

    async def read_thumbnail(self, thumbnail):
        return None


class FakeFetcher:
    """Each call waits until the test finishes it (or returns at once in auto mode)."""

    def __init__(self, auto=None):
        self.auto = auto  # result to return immediately, or None to hold
        self.calls = []

    async def __call__(self, title, artist, album, duration_ms, *, cache_dir, refresh=False):
        call = SimpleNamespace(title=title, artist=artist, album=album, duration_ms=duration_ms,
                               cache_dir=cache_dir, refresh=refresh, done=asyncio.Event(),
                               result=None, cancelled=False)
        self.calls.append(call)
        if self.auto is not None:
            return self.auto
        try:
            await call.done.wait()
        except asyncio.CancelledError:
            call.cancelled = True
            raise
        return call.result

    def finish(self, i, result):
        self.calls[i].result = result
        self.calls[i].done.set()


def make(tmp_path, fetcher):
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                    lyrics_fetcher=fetcher)
    engine.reader = FakeReader()
    return engine, sent


def lyrics_msgs(sent):
    return [m for m in sent if m["type"] == "lyrics"]


async def settle():
    for _ in range(5):
        await asyncio.sleep(0)


def run(coro):
    asyncio.run(asyncio.wait_for(coro, 5))


# -- lyrics --------------------------------------------------------------------
def test_new_track_sends_loading_then_result_without_blocking(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap()
        await engine.poll_media()  # returns although the lookup is still running
        assert [m["type"] for m in sent] == ["track", "lyrics", "playback"]
        tid = sent[0]["track"]["id"]
        assert sent[1] == {"v": 1, "type": "lyrics", "track_id": tid, "status": "loading",
                           "lines": [], "plain": None}
        await settle()
        assert len(fetcher.calls) == 1
        call = fetcher.calls[0]
        assert (call.title, call.artist, call.album, call.duration_ms, call.refresh) == (
            "Paper Lanterns", "Made Up Band", "Imaginary", 215_000, False)
        assert call.cache_dir == tmp_path / "cache" / "lyrics"
        for _ in range(3):  # polling carries on while the lookup runs
            await engine.poll_media()
        assert len(lyrics_msgs(sent)) == 1

        fetcher.finish(0, SYNCED)
        await settle()
        last = lyrics_msgs(sent)[-1]
        assert last["status"] == "synced" and last["track_id"] == tid
        assert last["lines"] == LINES and last["plain"] is None
        assert engine.snapshot()[1] == last  # new clients get the current state

    run(go())


def test_plain_and_instrumental_results(tmp_path):
    async def go():
        for result, check in (
            (PLAIN, lambda m: m["plain"] == PLAIN.plain and m["lines"] == []),
            (SimpleNamespace(status="instrumental", lines=[], plain=None),
             lambda m: m["lines"] == [] and m["plain"] is None),
        ):
            engine, sent = make(tmp_path, FakeFetcher(auto=result))
            engine.reader.snap = snap()
            await engine.poll_media()
            await settle()
            last = lyrics_msgs(sent)[-1]
            assert last["status"] == result.status and check(last)

    run(go())


def test_stale_lookup_is_dropped(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap("Paper Lanterns")
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap("Neon Weather")
        await engine.poll_media()
        await settle()
        assert fetcher.calls[0].cancelled  # the old lookup was stopped
        new_id = engine.track.id
        fetcher.finish(1, PLAIN)
        await settle()
        assert [(m["track_id"] == new_id, m["status"]) for m in lyrics_msgs(sent)] == [
            (False, "loading"), (True, "loading"), (True, "plain")]

        # Even a lookup that ignores cancellation is dropped when it returns late.
        before = len(sent)
        fetcher.auto = SYNCED
        await engine._lyrics_job(engine._lyrics_gen - 1, new_id, "Neon Weather", "Made Up Band",
                                 "Imaginary", 215_000, False)
        assert len(sent) == before

    run(go())


def test_nothing_playing_sends_not_found_without_lookup(tmp_path, monkeypatch):
    import afterglow.engine as engine_mod

    monkeypatch.setattr(engine_mod, "NOTHING_PLAYING_GRACE_MS", 0)

    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        engine.reader.snap = None
        await engine.poll_media()
        await settle()
        assert fetcher.calls[0].cancelled and len(fetcher.calls) == 1
        last = lyrics_msgs(sent)[-1]
        assert last == {"v": 1, "type": "lyrics", "track_id": None, "status": "not_found",
                        "lines": [], "plain": None}
        assert sent[-3]["track"] is None

    run(go())


def test_duration_correction_refetches_only_when_not_synced(tmp_path):
    async def go():
        # First result plain: a corrected duration triggers one fresh lookup.
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)  # placeholder
        await engine.poll_media()
        await settle()
        fetcher.finish(0, PLAIN)
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 2
        assert fetcher.calls[1].duration_ms == 215_000 and fetcher.calls[1].refresh
        assert lyrics_msgs(sent)[-1]["status"] == "plain"  # no flicker back to loading
        fetcher.finish(1, SYNCED)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "synced"

        # First result synced: no new lookup.
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)
        await engine.poll_media()
        await settle()
        fetcher.finish(0, SYNCED)
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 1

    run(go())


def test_refetch_that_finds_nothing_better_keeps_what_clients_have(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)
        await engine.poll_media()
        await settle()
        fetcher.finish(0, PLAIN)
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        n = len(lyrics_msgs(sent))
        fetcher.finish(1, NOT_FOUND)  # e.g. network failure on the retry
        await settle()
        assert len(lyrics_msgs(sent)) == n
        assert engine.snapshot()[1]["status"] == "plain"

    run(go())


def test_duration_corrected_during_lookup(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()  # lookup still running: no second one yet
        await settle()
        assert len(fetcher.calls) == 1
        fetcher.finish(0, NOT_FOUND)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        assert len(fetcher.calls) == 2 and fetcher.calls[1].duration_ms == 215_000
        fetcher.finish(1, SYNCED)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "synced"

    run(go())


def test_fetcher_exception_is_not_found(tmp_path):
    async def boom(*args, **kwargs):
        raise RuntimeError("fake failure")

    async def go():
        engine, sent = make(tmp_path, boom)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        await engine.poll_media()  # still alive

    run(go())


# -- settings ------------------------------------------------------------------
def test_reduced_motion_is_sent_and_hot_reloaded(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        assert engine.snapshot()[3] == {"v": 1, "type": "settings", "lyrics_offset_ms": 0,
                                        "reduced_motion": False, **GLOW_DEFAULTS}
        calls = []
        engine.add_config_listener(lambda: calls.append(engine.config.audio_enabled))
        await engine.sync_monitors([])
        path = engine.config.path
        data = json.loads(path.read_text())
        data["reduced_motion"] = True
        data["audio_enabled"] = False
        path.write_text(json.dumps(data))
        engine._config_mtime = -1  # as if the file's mtime moved on
        await engine.sync_monitors([])
        settings = [m for m in sent if m["type"] == "settings"]
        assert settings[-1]["reduced_motion"] is True
        assert engine.snapshot()[3]["reduced_motion"] is True
        assert calls and calls[-1] is False  # listeners see the new config
        await engine.set_lyrics_offset(120)  # offset changes keep the flag
        assert sent[-1] == {"v": 1, "type": "settings", "lyrics_offset_ms": 120, "reduced_motion": True,
                            **GLOW_DEFAULTS}

    run(go())


GLOW_DEFAULTS = {"glow_enabled": True, "glow_style": "orbit", "glow_border_px": 6,
                 "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7}


def test_glow_settings_hot_reload(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        await engine.sync_monitors([])
        data = json.loads(engine.config.path.read_text())
        data.update(glow_style="pulse", glow_border_px=4, glow_brightness=0.25)
        engine.config.path.write_text(json.dumps(data))
        engine._config_mtime = -1
        await engine.sync_monitors([])
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["glow_style"], s["glow_border_px"], s["glow_brightness"]) == ("pulse", 4, 0.25)

    run(go())


def test_set_settings_applies_valid_keys_and_broadcasts(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        mon = {"id": "MON1-a", "name": "Desk", "primary": True, "x": 0, "y": 0, "width": 2560,
               "height": 1440, "rotation": 0, "orientation": "landscape", "scale": 1.0}
        await engine.sync_monitors([mon])
        sent.clear()
        await engine.set_settings({"glow_enabled": False, "glow_beat_sensitivity": 2,
                                   "lyrics_offset_ms": -300, "nonsense": True,
                                   "monitors": {"MON1-a": {"view": "ribbon"}}})
        assert [m["type"] for m in sent] == ["settings", "monitors"]
        s = sent[0]
        assert s["glow_enabled"] is False and s["lyrics_offset_ms"] == -300
        assert s["glow_beat_sensitivity"] == 0.7  # 2 is out of range: rejected, the rest applied
        assert sent[1]["monitors"][0]["view"] == "ribbon"
        saved = json.loads(engine.config.path.read_text())
        assert saved["glow_enabled"] is False and saved["monitors"]["MON1-a"]["view"] == "ribbon"
        assert "nonsense" not in saved
        sent.clear()
        await engine.set_settings("not an object")
        assert sent == []

    run(go())


# -- status --------------------------------------------------------------------
def test_status_on_connect_and_throttled(tmp_path):
    from afterglow import __version__

    async def go():
        engine, sent = make(tmp_path, FakeFetcher())
        first = engine.snapshot()
        assert [m["type"] for m in first][-1] == "status"
        assert first[-1] == {"v": 1, "type": "status", "source_app": None, "track_title": None,
                             "track_artist": None, "lyrics_status": "not_found", "audio": "on",
                             "version": __version__, "connected": True}
        t = 10_000_000
        await engine.maybe_send_status(t)
        assert [m["type"] for m in sent] == ["status"]
        await engine.maybe_send_status(t + 2000)  # unchanged: nothing
        assert len(sent) == 1

        engine.reader.snap = snap()
        await engine.poll_media()  # new track: title and lyrics status change
        sent.clear()
        await engine.maybe_send_status(t + 2100)
        st = [m for m in sent if m["type"] == "status"]
        assert st[-1]["track_title"] == "Paper Lanterns" and st[-1]["track_artist"] == "Made Up Band"
        assert st[-1]["lyrics_status"] == "loading" and st[-1]["source_app"] == "app"

        engine.config.data["audio_enabled"] = False  # changes within a second wait...
        await engine.maybe_send_status(t + 2500)
        await engine.maybe_send_status(t + 3000)
        assert len([m for m in sent if m["type"] == "status"]) == 1
        await engine.maybe_send_status(t + 3100)  # ...then go out once
        st = [m for m in sent if m["type"] == "status"]
        assert len(st) == 2 and st[-1]["audio"] == "off"
        engine.audio_state = lambda: "unavailable"
        await engine.maybe_send_status(t + 5000)
        assert [m for m in sent if m["type"] == "status"][-1]["audio"] == "unavailable"
        engine._cancel_lyrics()

    run(go())
