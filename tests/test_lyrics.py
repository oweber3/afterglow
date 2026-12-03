"""Tests for afterglow.lyrics. All HTTP is faked; lyrics are made up."""
from __future__ import annotations

import asyncio
import json
import os
import time

import httpx

from afterglow import lyrics
from afterglow.lyrics import (
    STATUS_INSTRUMENTAL,
    STATUS_NOT_FOUND,
    STATUS_PLAIN,
    STATUS_SYNCED,
    clean_title,
    fetch_lyrics,
    parse_lrc,
)

LRC = """[ar:Made Up Band]
[ti:Paper Lanterns]
[length: 03:35]
[00:12.34]First made-up line
[00:15.80]
[00:21.5]Second made-up line
[00:30.123][01:00.00]Chorus made-up line
[01:10.00]Last made-up line
"""


def record(**kw):
    base = {
        "id": 1, "trackName": "Paper Lanterns", "artistName": "Made Up Band",
        "albumName": "Imaginary", "duration": 215, "instrumental": False,
        "plainLyrics": "First made-up line\nSecond made-up line",
        "syncedLyrics": LRC,
    }
    base.update(kw)
    return base


class FakeLrclib:
    """httpx.MockTransport handler that logs requests and answers from tables."""

    def __init__(self, get=None, search=None, fail=None):
        self.get = get          # dict | None (None -> 404) | callable(request)
        self.search = search or []
        self.fail = fail        # exception or status code to fail with
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if isinstance(self.fail, Exception):
            raise self.fail
        if isinstance(self.fail, int):
            return httpx.Response(self.fail, text="boom")
        path = request.url.path
        if path.endswith("/api/get"):
            if callable(self.get):
                return self.get(request)
            return httpx.Response(404, json={"message": "nope"}) if self.get is None \
                else httpx.Response(200, json=self.get)
        if path.endswith("/api/search"):
            return httpx.Response(200, json=self.search)
        return httpx.Response(500)

    @property
    def paths(self):
        return [r.url.path for r in self.requests]


def run_fetch(fake, tmp_path, title="Paper Lanterns", artist="Made Up Band",
              album="Imaginary", duration_ms=215000):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            return await fetch_lyrics(title, artist, album, duration_ms,
                                      cache_dir=tmp_path, client=client)
    return asyncio.run(go())


# ---------------------------------------------------------------- LRC parser

def test_parse_lrc_basic_and_gaps():
    lines = parse_lrc(LRC, duration_ms=215000)
    texts = [l["text"] for l in lines]
    assert texts == ["First made-up line", "", "Second made-up line",
                     "Chorus made-up line", "Chorus made-up line", "Last made-up line"]
    assert lines[0] == {"start_ms": 12340, "end_ms": 15800, "text": "First made-up line"}
    assert lines[1] == {"start_ms": 15800, "end_ms": 21500, "text": ""}
    # one-digit fraction is tenths
    assert lines[2]["start_ms"] == 21500


def test_parse_lrc_multiple_timestamps_and_sorting():
    lines = parse_lrc(LRC, duration_ms=215000)
    chorus = [l for l in lines if l["text"] == "Chorus made-up line"]
    assert [l["start_ms"] for l in chorus] == [30123, 60000]
    starts = [l["start_ms"] for l in lines]
    assert starts == sorted(starts)
    # last line ends at the duration; others end at the next start
    assert lines[-1]["end_ms"] == 215000
    for a, b in zip(lines, lines[1:]):
        assert a["end_ms"] == b["start_ms"]


def test_parse_lrc_ignores_metadata_and_junk():
    lines = parse_lrc("[ar:X]\n[offset:+100]\nno stamp here\n\n[00:01.000]hi", 5000)
    assert lines == [{"start_ms": 1000, "end_ms": 5000, "text": "hi"}]


def test_parse_lrc_three_digit_ms_and_word_tags():
    lines = parse_lrc("[00:01.005]<00:01.005>one <00:01.500>two", 3000)
    assert lines == [{"start_ms": 1005, "end_ms": 3000, "text": "one two"}]


def test_parse_lrc_last_line_without_duration():
    lines = parse_lrc("[00:10.00]only", None)
    assert lines[0]["end_ms"] > lines[0]["start_ms"]
    lines = parse_lrc("[00:10.00]only", 5000)  # duration before the line
    assert lines[0]["end_ms"] > lines[0]["start_ms"]


def test_parse_lrc_empty():
    assert parse_lrc("", 1000) == []
    assert parse_lrc("[ar:X]", 1000) == []


# ------------------------------------------------------------ title cleaning

def test_clean_title():
    assert clean_title("Paper Lanterns (feat. Someone Else)") == "Paper Lanterns"
    assert clean_title("Paper Lanterns [Explicit]") == "Paper Lanterns"
    assert clean_title("Paper Lanterns - Remastered 2011") == "Paper Lanterns"
    assert clean_title("Paper Lanterns - 2011 Remaster") == "Paper Lanterns"
    assert clean_title("Paper Lanterns (2011 Remastered Version)") == "Paper Lanterns"
    assert clean_title("Paper Lanterns (ft. A) [Deluxe Edition]") == "Paper Lanterns"
    assert clean_title("Paper Lanterns (Live)") == "Paper Lanterns (Live)"
    assert clean_title("Plain Title") == "Plain Title"
    assert clean_title("(feat. Only)") == "(feat. Only)"  # never empty


# ------------------------------------------------------------------- fetching

def test_get_hit_synced(tmp_path):
    fake = FakeLrclib(get=record())
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED
    assert res.plain is None
    assert res.lines[0] == {"start_ms": 12340, "end_ms": 15800, "text": "First made-up line"}
    assert res.lines[-1]["end_ms"] == 215000
    assert fake.paths == ["/api/get"]
    req = fake.requests[0]
    assert req.headers["user-agent"] == "Afterglow"
    q = dict(req.url.params)
    assert q == {"track_name": "Paper Lanterns", "artist_name": "Made Up Band",
                 "album_name": "Imaginary", "duration": "215"}


def test_message_shape(tmp_path):
    res = run_fetch(FakeLrclib(get=record()), tmp_path)
    msg = res.to_message("abc123abc123")
    assert msg["v"] == 1 and msg["type"] == "lyrics" and msg["track_id"] == "abc123abc123"
    assert msg["status"] == "synced" and msg["plain"] is None
    assert set(msg["lines"][0]) == {"start_ms", "end_ms", "text"}
    json.dumps(msg)


def test_plain_only(tmp_path):
    fake = FakeLrclib(get=record(syncedLyrics=None, plainLyrics="Line a\r\nLine b\n"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_PLAIN
    assert res.lines == []
    assert res.plain == "Line a\nLine b"
    msg = res.to_message("t")
    assert msg["plain"] == "Line a\nLine b" and msg["lines"] == []


def test_instrumental(tmp_path):
    fake = FakeLrclib(get=record(instrumental=True, plainLyrics=None, syncedLyrics=None))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_INSTRUMENTAL
    assert res.lines == [] and res.plain is None


def test_synced_with_only_empty_text_falls_back_to_plain(tmp_path):
    fake = FakeLrclib(get=record(syncedLyrics="[00:01.00]\n[00:02.00]", plainLyrics="Words"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_PLAIN and res.plain == "Words"


def test_404_falls_back_to_search_best_match(tmp_path):
    hits = [
        # synced but a different song: must be rejected
        record(id=1, trackName="Something Else Entirely", artistName="Other Person"),
        # right song, plain only
        record(id=2, syncedLyrics=None, plainLyrics="plain only"),
        # right song, synced, wrong duration
        record(id=3, duration=260, syncedLyrics="[00:01.00]far version"),
        # right song, synced, duration within 3 s
        record(id=4, duration=217, syncedLyrics="[00:01.00]good version"),
    ]
    fake = FakeLrclib(get=None, search=hits)
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED
    assert res.lines[0]["text"] == "good version"
    assert fake.paths == ["/api/get", "/api/search"]


def test_search_prefers_synced_over_plain_even_if_plain_duration_matches(tmp_path):
    hits = [
        record(id=1, duration=215, syncedLyrics=None, plainLyrics="plain exact"),
        record(id=2, duration=240, syncedLyrics="[00:01.00]synced far"),
    ]
    res = run_fetch(FakeLrclib(search=hits), tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "synced far"


def test_search_similarity_breaks_ties(tmp_path):
    hits = [
        record(id=1, trackName="Paper Lanterns (Live)", syncedLyrics="[00:01.00]live"),
        record(id=2, trackName="Paper Lanterns", syncedLyrics="[00:01.00]studio"),
    ]
    res = run_fetch(FakeLrclib(search=hits), tmp_path)
    assert res.lines[0]["text"] == "studio"


def test_search_nothing_usable_is_not_found(tmp_path):
    hits = [record(trackName="Totally Different", artistName="Nobody")]
    fake = FakeLrclib(search=hits)
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert res.lines == [] and res.plain is None


def test_cleaned_title_retry(tmp_path):
    def get(request):
        if request.url.params["track_name"] == "Paper Lanterns":
            return httpx.Response(200, json=record())
        return httpx.Response(404, json={})
    fake = FakeLrclib(get=get)
    res = run_fetch(fake, tmp_path, title="Paper Lanterns (feat. Guest) - Remastered 2015")
    assert res.status == STATUS_SYNCED
    names = [r.url.params.get("track_name") for r in fake.requests if r.url.path.endswith("/get")]
    assert names == ["Paper Lanterns (feat. Guest) - Remastered 2015", "Paper Lanterns"]


def test_missing_duration_and_album_are_omitted(tmp_path):
    fake = FakeLrclib(get=record())
    run_fetch(fake, tmp_path, album="", duration_ms=None)
    q = dict(fake.requests[0].url.params)
    assert "duration" not in q and "album_name" not in q


def test_last_line_uses_record_duration_when_player_has_none(tmp_path):
    res = run_fetch(FakeLrclib(get=record(duration=200)), tmp_path, duration_ms=None)
    assert res.lines[-1]["end_ms"] == 200000


# ------------------------------------------------------------------ failures

def test_network_error_returns_not_found_and_is_not_cached(tmp_path):
    fake = FakeLrclib(fail=httpx.ConnectError("no network"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert list(tmp_path.glob("*.json")) == []


def test_timeout_returns_not_found(tmp_path):
    res = run_fetch(FakeLrclib(fail=httpx.ReadTimeout("slow")), tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert list(tmp_path.glob("*.json")) == []


def test_server_error_not_cached(tmp_path):
    res = run_fetch(FakeLrclib(fail=503), tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert list(tmp_path.glob("*.json")) == []


def test_bad_json_not_cached(tmp_path):
    fake = FakeLrclib(get=lambda r: httpx.Response(200, text="<html>"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert list(tmp_path.glob("*.json")) == []


def test_error_on_first_title_still_tries_cleaned_title(tmp_path):
    def get(request):
        if request.url.params["track_name"].endswith("[Explicit]"):
            raise httpx.ConnectError("flaky")
        return httpx.Response(200, json=record())
    res = run_fetch(FakeLrclib(get=get), tmp_path, title="Paper Lanterns [Explicit]")
    assert res.status == STATUS_SYNCED


def test_empty_title_is_not_found_without_requests(tmp_path):
    fake = FakeLrclib(get=record())
    res = run_fetch(fake, tmp_path, title="  ")
    assert res.status == STATUS_NOT_FOUND and fake.requests == []


# --------------------------------------------------------------------- cache

def test_cache_hit_skips_network(tmp_path):
    fake = FakeLrclib(get=record())
    first = run_fetch(fake, tmp_path)
    assert len(fake.requests) == 1
    second_fake = FakeLrclib(fail=httpx.ConnectError("offline"))
    second = run_fetch(second_fake, tmp_path)
    assert second_fake.requests == []
    assert second.to_dict() == first.to_dict()


def test_refresh_skips_cache_read_but_never_overwrites_a_find_with_not_found(tmp_path):
    def fetch(fake, refresh):
        async def go():
            async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
                return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                                          cache_dir=tmp_path, client=client, refresh=refresh)
        return asyncio.run(go())

    plain = FakeLrclib(get=record(syncedLyrics=None))
    assert fetch(plain, False).status == STATUS_PLAIN
    nothing = FakeLrclib(get=None, search=[])
    assert fetch(nothing, True).status == STATUS_NOT_FOUND  # asked LRCLIB again
    assert nothing.requests
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert fetch(offline, False).status == STATUS_PLAIN  # the plain find is still cached
    synced = FakeLrclib(get=record())
    assert fetch(synced, True).status == STATUS_SYNCED
    assert fetch(offline, False).status == STATUS_SYNCED  # a better find replaces it


def test_cache_key_is_normalized_and_ignores_title_noise(tmp_path):
    run_fetch(FakeLrclib(get=record()), tmp_path)
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res = run_fetch(offline, tmp_path, title="  PAPER lanterns - Remastered 2011 ",
                    artist="made up  BAND")
    assert res.status == STATUS_SYNCED and offline.requests == []


def test_cache_stores_plain_and_instrumental(tmp_path):
    run_fetch(FakeLrclib(get=record(syncedLyrics=None, plainLyrics="abc")), tmp_path,
              title="Song P", artist="Art")
    run_fetch(FakeLrclib(get=record(instrumental=True)), tmp_path, title="Song I", artist="Art")
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, title="Song P", artist="Art").plain == "abc"
    assert run_fetch(offline, tmp_path, title="Song I", artist="Art").status == STATUS_INSTRUMENTAL
    assert offline.requests == []


def test_not_found_cached_for_24h_only(tmp_path):
    fake = FakeLrclib(get=None, search=[])
    assert run_fetch(fake, tmp_path).status == STATUS_NOT_FOUND
    n = len(fake.requests)
    assert n > 0
    # within 24 h: served from cache
    assert run_fetch(fake, tmp_path).status == STATUS_NOT_FOUND
    assert len(fake.requests) == n
    # age the entry past 24 h
    (path,) = list(tmp_path.glob("*.json"))
    data = json.loads(path.read_text(encoding="utf-8"))
    data["saved_at"] = time.time() - 24 * 3600 - 60
    path.write_text(json.dumps(data), encoding="utf-8")
    # now it is looked up again, and can be found
    found = FakeLrclib(get=record())
    assert run_fetch(found, tmp_path).status == STATUS_SYNCED
    assert len(found.requests) == 1


def test_corrupt_cache_file_is_ignored(tmp_path):
    run_fetch(FakeLrclib(get=record()), tmp_path)
    (path,) = list(tmp_path.glob("*.json"))
    path.write_text("{not json", encoding="utf-8")
    fake = FakeLrclib(get=record())
    assert run_fetch(fake, tmp_path).status == STATUS_SYNCED
    assert len(fake.requests) == 1


def test_default_cache_dir_uses_localappdata(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert lyrics.default_cache_dir() == tmp_path / "Afterglow" / "cache" / "lyrics"


def test_unwritable_cache_dir_does_not_raise(tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("x")
    res = run_fetch(FakeLrclib(get=record()), blocker / "sub")
    assert res.status == STATUS_SYNCED


def test_tests_do_not_touch_real_cache(tmp_path, monkeypatch):
    real = lyrics.default_cache_dir()
    before = sorted(os.listdir(real)) if real.exists() else None
    run_fetch(FakeLrclib(get=record()), tmp_path)
    after = sorted(os.listdir(real)) if real.exists() else None
    assert before == after
