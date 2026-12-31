"""Line-synced lyrics are looked up again later for word timing. Fake providers,
no network. Lyrics are made up."""

from __future__ import annotations

import asyncio
import json
import time
from types import SimpleNamespace

import httpx

from afterglow import lyrics
from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.lyrics import STATUS_SYNCED, fetch_lyrics, recheck_word_sync, word_recheck_due
from afterglow.platform.base import MediaSnapshot

DAY = 24 * 60 * 60
SONG = ("Paper Lanterns", "Made Up Band", "Imaginary", 215_000)


class FakeProvider:
    def __init__(self, name, result=None, fail=False):
        self.name, self.result, self.fail, self.calls = name, result, fail, 0

    async def fetch(self, query, client):
        self.calls += 1
        if self.fail:
            raise lyrics.LookupFailed("down")
        return self.result


def synced(source, word=False):
    line = {"start_ms": 0, "end_ms": 1000, "text": f"{source} made-up lantern line"}
    if word:
        line["words"] = [{"text": line["text"], "start_ms": 0, "end_ms": 900}]
    return lyrics.LyricsResult(STATUS_SYNCED, [line], None, word, source, 0.9)


def fetch(tmp_path, providers):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(404))) as c:
            return await fetch_lyrics(*SONG, cache_dir=tmp_path, client=c, providers=providers)
    return asyncio.run(go())


def recheck(tmp_path, providers, now):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(404))) as c:
            return await recheck_word_sync(*SONG, cache_dir=tmp_path, client=c,
                                           providers=providers, now=now)
    return asyncio.run(go())


def entry(tmp_path):
    files = list(tmp_path.glob("*.json"))
    assert len(files) == 1
    return files[0], json.loads(files[0].read_text(encoding="utf-8"))


def age_entry(tmp_path, found_days_ago, checked_days_ago, *, legacy=False):
    path, data = entry(tmp_path)
    now = time.time()
    if legacy:  # written before found_at / word_checked_at existed
        data.pop("found_at", None)
        data.pop("word_checked_at", None)
        data["saved_at"] = now - checked_days_ago * DAY
    else:
        data["found_at"] = now - found_days_ago * DAY
        data["word_checked_at"] = now - checked_days_ago * DAY
    path.write_text(json.dumps(data), encoding="utf-8")
    return now


def test_schedule():
    now = 1_000 * DAY
    assert not word_recheck_due(now - 2 * DAY, now - 0.5 * DAY, now)
    assert word_recheck_due(now - 2 * DAY, now - DAY, now)
    assert not word_recheck_due(now - 40 * DAY, now - 10 * DAY, now)
    assert word_recheck_due(now - 40 * DAY, now - 30 * DAY, now)


def test_not_due_right_after_a_lookup(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    later = FakeProvider("a", synced("a", word=True))
    assert recheck(tmp_path, [later], time.time()) is None
    assert later.calls == 0


def test_due_recheck_finds_word_timing_and_caches_it(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    now = age_entry(tmp_path, found_days_ago=3, checked_days_ago=2)
    found_at = entry(tmp_path)[1]["found_at"]
    res = recheck(tmp_path, [FakeProvider("a", synced("a")), FakeProvider("b", synced("b", word=True))], now)
    assert res is not None and res.word_synced and res.source == "b"
    data = entry(tmp_path)[1]
    assert data["word_synced"] is True and data["found_at"] == found_at
    # The next play reads it straight from the cache.
    untouched = FakeProvider("a", synced("a"))
    assert fetch(tmp_path, [untouched]).word_synced and untouched.calls == 0


def test_still_line_synced_records_the_check(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    now = age_entry(tmp_path, found_days_ago=3, checked_days_ago=2)
    same = FakeProvider("a", synced("a"))
    assert recheck(tmp_path, [same], now) is None and same.calls == 1
    data = entry(tmp_path)[1]
    assert data["word_synced"] is False and data["word_checked_at"] == now
    assert recheck(tmp_path, [same], now + 60) is None and same.calls == 1  # not due again yet


def test_failed_recheck_is_tried_again_next_play(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    now = age_entry(tmp_path, found_days_ago=3, checked_days_ago=2)
    down = FakeProvider("a", fail=True)
    assert recheck(tmp_path, [down], now) is None
    assert recheck(tmp_path, [down], now + 60) is None and down.calls == 2


def test_older_songs_are_rechecked_monthly(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    now = age_entry(tmp_path, found_days_ago=60, checked_days_ago=10)
    word = FakeProvider("b", synced("b", word=True))
    assert recheck(tmp_path, [word], now) is None and word.calls == 0
    now = age_entry(tmp_path, found_days_ago=60, checked_days_ago=31)
    assert recheck(tmp_path, [word], now).word_synced


def test_entries_from_before_this_change_use_their_save_time(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a"))])
    now = age_entry(tmp_path, 0, checked_days_ago=2, legacy=True)
    assert recheck(tmp_path, [FakeProvider("b", synced("b", word=True))], now).word_synced


def test_word_synced_and_bleeped_results_are_left_alone(tmp_path):
    fetch(tmp_path, [FakeProvider("a", synced("a", word=True))])
    now = age_entry(tmp_path, found_days_ago=3, checked_days_ago=2)
    p = FakeProvider("b", synced("b", word=True))
    assert recheck(tmp_path, [p], now) is None and p.calls == 0

    other = tmp_path / "other"
    fetch(other, [FakeProvider("a", synced("a"))])
    now = age_entry(other, found_days_ago=3, checked_days_ago=2)
    bleeped = synced("b", word=True)
    bleeped.lines[0]["text"] = "**** the made-up lanterns"
    assert recheck(other, [FakeProvider("b", bleeped)], now) is None
    assert entry(other)[1]["word_synced"] is False


# -- engine ---------------------------------------------------------------------

LINE = SimpleNamespace(status="synced", plain=None, word_synced=False, source="netease",
                       lines=[{"start_ms": 1000, "end_ms": 4000, "text": "Made-up line"}])
WORD = SimpleNamespace(status="synced", plain=None, word_synced=True, source="kpoe", lines=[
    {"start_ms": 1000, "end_ms": 4000, "text": "Made-up line",
     "words": [{"text": "Made-up", "start_ms": 1000, "end_ms": 2000},
               {"text": "line", "start_ms": 2000, "end_ms": 3500}]}])


def snap(title="Paper Lanterns", duration_ms=215_000):
    return MediaSnapshot("app", title, "Made Up Band", "Imaginary", duration_ms,
                         1000, int(time.time() * 1000), True, None)


class FakeReader:
    def __init__(self):
        self.snap = None

    async def read(self):
        return self.snap

    async def read_thumbnail(self, thumbnail):
        return None


def make(tmp_path, first, rechecker):
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    async def fetcher(*args, **kwargs):
        return first

    engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                    lyrics_fetcher=fetcher, word_rechecker=rechecker)
    engine.reader = FakeReader()
    return engine, [m for m in sent], sent


async def settle():
    for _ in range(10):
        await asyncio.sleep(0)


def lyrics_msgs(sent):
    return [m for m in sent if m["type"] == "lyrics"]


def test_engine_upgrades_line_sync_to_word_sync(tmp_path):
    calls = []

    async def rechecker(title, artist, album, duration_ms, **kw):
        calls.append((title, kw["cache_dir"]))
        return WORD

    async def go():
        engine, _, sent = make(tmp_path, LINE, rechecker)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        statuses = [(m["status"], m.get("word_synced"), m.get("source")) for m in lyrics_msgs(sent)]
        assert statuses == [("loading", None, None), ("synced", False, "netease"),
                            ("synced", True, "kpoe")]
        assert calls == [("Paper Lanterns", tmp_path / "cache" / "lyrics")]

    asyncio.run(asyncio.wait_for(go(), 5))


def test_engine_skips_recheck_for_word_sync_and_ignores_none(tmp_path):
    calls = []

    async def rechecker(*args, **kw):
        calls.append(args)
        return None

    async def go():
        engine, _, sent = make(tmp_path, WORD, rechecker)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert calls == []
        engine2, _, sent2 = make(tmp_path / "b", LINE, rechecker)
        engine2.reader.snap = snap()
        await engine2.poll_media()
        await settle()
        assert len(calls) == 1 and lyrics_msgs(sent2)[-1]["word_synced"] is False

    asyncio.run(asyncio.wait_for(go(), 5))


def test_engine_drops_recheck_for_a_song_no_longer_playing(tmp_path):
    hold = asyncio.Event

    async def go():
        release = hold()
        cancelled = []

        async def rechecker(*args, **kw):
            try:
                await release.wait()
            except asyncio.CancelledError:
                cancelled.append(True)
                raise
            return WORD

        engine, _, sent = make(tmp_path, LINE, rechecker)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        first_id = engine.track.id
        engine.reader.snap = snap("Neon Weather", duration_ms=187_000)
        await engine.poll_media()
        await settle()
        release.set()
        await settle()
        assert cancelled == [True]
        assert not any(m.get("word_synced") for m in lyrics_msgs(sent)
                       if m["track_id"] == first_id)
        # The new song gets its own recheck.
        assert lyrics_msgs(sent)[-1]["track_id"] == engine.track.id
        assert lyrics_msgs(sent)[-1]["word_synced"] is True

    asyncio.run(asyncio.wait_for(go(), 5))
