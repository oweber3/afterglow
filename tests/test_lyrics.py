"""Tests for afterglow.lyrics. All HTTP is faked; lyrics are made up."""
from __future__ import annotations

import asyncio
import json
import os
import time
import unicodedata
from pathlib import Path

import httpx
import yaml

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

import sys

import pytest


@pytest.fixture(autouse=True)
def lrclib_only(monkeypatch):
    """These tests fake LRCLIB only: keep the default chain off the AMLL
    provider (which would download its index from the real network)."""
    monkeypatch.setenv(lyrics.SOURCES_ENV, "lrclib")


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


def test_parse_lrc_hour_timestamps():
    # Long files (a live set, an audiobook chapter) write hours: [h:mm:ss.xx].
    # A dot fraction with a two-digit middle field is what makes it one.
    lrc = "[1:00:05.50]made-up first line\n[1:02:03.45]made-up last line"
    lines = parse_lrc(lrc, None)
    assert [l["start_ms"] for l in lines] == [3_605_500, 3_723_450]
    assert [l["text"] for l in lines] == ["made-up first line", "made-up last line"]
    assert lines[0]["end_ms"] == 3_723_450
    # A zero hour is still hours: 2 min 3.45 s, not 2.03 s.
    assert parse_lrc("[0:02:03.45]x", None)[0]["start_ms"] == 123_450
    assert parse_lrc("[0:59:50.00]x", None)[0]["start_ms"] == 3_590_000


def test_parse_lrc_three_fields_without_a_leading_hour_stay_mm_ss_cc():
    # "[00:03:50]" is how files have always written 3.50 s (mm:ss:cc), and
    # "[1:02:10]" is ambiguous without a dot fraction: both keep that meaning.
    lines = parse_lrc("[00:03:50]first\n[0:59:50]second\n[1:02:10]third", None)
    assert [l["start_ms"] for l in lines] == [3_500, 59_500, 62_100]
    # A dot fraction on two fields is still tenths/hundredths/milliseconds.
    assert parse_lrc("[00:03.5]x", None)[0]["start_ms"] == 3_500
    assert parse_lrc("[00:03.50]x", None)[0]["start_ms"] == 3_500
    assert parse_lrc("[03:50.500]x", None)[0]["start_ms"] == 230_500


def test_parse_lrc_three_fields_without_a_dot_stay_mm_ss_cc():
    # "Song [1:02:10]" is minutes, seconds and centiseconds: without a dot it is
    # not an hour stamp, and a two-field dot fraction keeps its old meaning.
    lines = parse_lrc("[1:02:10]first\n[03:50.500]second", None)
    assert [l["start_ms"] for l in lines] == [62_100, 230_500]
    assert parse_lrc("[00:03.5]x", None)[0]["start_ms"] == 3_500
    assert parse_lrc("[00:03.50]x", None)[0]["start_ms"] == 3_500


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
    assert res.plain is None and res.word_synced is False and res.source == "lrclib"
    assert res.lines[0] == {"start_ms": 12340, "end_ms": 15800, "text": "First made-up line"}
    assert res.lines[-1]["end_ms"] == 215000
    # line-synced from /api/get: /api/search is checked for word sync once
    assert fake.paths == ["/api/get", "/api/search"]
    req = fake.requests[0]
    assert req.headers["user-agent"] == "Afterglow"
    q = dict(req.url.params)
    assert q == {"track_name": "Paper Lanterns", "artist_name": "Made Up Band",
                 "album_name": "Imaginary", "duration": "215"}
    assert dict(fake.requests[1].url.params) == {"track_name": "Paper Lanterns",
                                                  "artist_name": "Made Up Band"}


def test_message_shape(tmp_path):
    res = run_fetch(FakeLrclib(get=record()), tmp_path)
    msg = res.to_message("abc123abc123")
    assert msg["v"] == 1 and msg["type"] == "lyrics" and msg["track_id"] == "abc123abc123"
    assert msg["status"] == "synced" and msg["plain"] is None
    assert msg["word_synced"] is False and msg["source"] == "lrclib"
    assert set(msg["lines"][0]) == {"start_ms", "end_ms", "text"}
    json.dumps(msg)
    nf = lyrics.LyricsResult().to_message("t")
    assert "word_synced" not in nf and "source" not in nf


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


def test_search_rejects_synced_more_than_2s_off(tmp_path):
    hits = [
        record(id=1, duration=215, syncedLyrics=None, plainLyrics="plain exact"),
        record(id=2, duration=218, syncedLyrics="[00:01.00]synced 3 s off"),
    ]
    res = run_fetch(FakeLrclib(search=hits), tmp_path)
    assert res.status == STATUS_PLAIN and res.plain == "plain exact"


def test_search_prefers_synced_over_plain_when_both_match(tmp_path):
    hits = [
        record(id=1, duration=215, syncedLyrics=None, plainLyrics="plain exact"),
        record(id=2, duration=217, syncedLyrics="[00:01.00]synced near"),
    ]
    res = run_fetch(FakeLrclib(search=hits), tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "synced near"


def test_get_record_for_another_song_is_not_used(tmp_path):
    fake = FakeLrclib(get=record(trackName="Some Other Song", artistName="Someone Else"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert fake.paths == ["/api/get", "/api/search", "/api/search"]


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
    assert fake.requests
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
    run_fetch(FakeLrclib(get=record(syncedLyrics=None, plainLyrics="abc", trackName="Song P",
                                    artistName="Art")), tmp_path, title="Song P", artist="Art")
    run_fetch(FakeLrclib(get=record(instrumental=True, trackName="Song I", artistName="Art")),
              tmp_path, title="Song I", artist="Art")
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, title="Song P", artist="Art").plain == "abc"
    assert run_fetch(offline, tmp_path, title="Song I", artist="Art").status == STATUS_INSTRUMENTAL
    assert offline.requests == []


def test_each_album_keeps_its_own_cache_entry(tmp_path):
    first = FakeLrclib(get=record(albumName="Imaginary", syncedLyrics="[00:01.00]First made-up recording"))
    other = FakeLrclib(get=record(albumName="Paper Annex", syncedLyrics="[00:02.00]Other made-up recording"))
    assert run_fetch(first, tmp_path, album="Imaginary").lines[0]["text"] == "First made-up recording"
    assert run_fetch(other, tmp_path, album="Paper Annex").lines[0]["text"] == "Other made-up recording"
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album="Imaginary").lines[0]["text"] == "First made-up recording"
    assert run_fetch(offline, tmp_path, album="Paper Annex").lines[0]["text"] == "Other made-up recording"
    assert offline.requests == []


def test_a_cached_miss_does_not_hide_a_find_on_another_album(tmp_path):
    missing = FakeLrclib(get=None, search=[])
    assert run_fetch(missing, tmp_path, album="Imaginary").status == STATUS_NOT_FOUND
    found = FakeLrclib(get=record(albumName="Paper Annex"))
    assert run_fetch(found, tmp_path, album="Paper Annex").status == STATUS_SYNCED


def age_entry(directory, seconds):
    """Move the (only) cache entry's save time back by `seconds`."""
    (path,) = directory.glob("*.json")
    data = json.loads(path.read_text(encoding="utf-8"))
    data["saved_at"] = time.time() - seconds
    path.write_text(json.dumps(data), encoding="utf-8")


def test_aged_plain_entry_is_looked_up_again_for_timed_lyrics(tmp_path):
    plain = FakeLrclib(get=record(syncedLyrics=None, plainLyrics="First made-up line"))
    assert run_fetch(plain, tmp_path).status == STATUS_PLAIN
    synced = FakeLrclib(get=record())
    # Within PLAIN_REFRESH_S the entry is fresh: no requests at all.
    assert run_fetch(synced, tmp_path).status == STATUS_PLAIN and synced.requests == []
    # After it, the providers are asked again and the timing surfaces.
    age_entry(tmp_path, lyrics.PLAIN_REFRESH_S + 60)
    assert run_fetch(synced, tmp_path).status == STATUS_SYNCED
    assert synced.paths == ["/api/get", "/api/search"]
    # The timed answer is what the cache keeps now.
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path).status == STATUS_SYNCED and offline.requests == []


def test_aged_instrumental_entry_is_looked_up_again(tmp_path):
    assert run_fetch(FakeLrclib(get=record(instrumental=True)), tmp_path).status == STATUS_INSTRUMENTAL
    age_entry(tmp_path, lyrics.PLAIN_REFRESH_S + 60)
    assert run_fetch(FakeLrclib(get=record()), tmp_path).status == STATUS_SYNCED


def test_aged_plain_entry_is_kept_when_the_lookup_finds_nothing(tmp_path):
    plain = record(syncedLyrics=None, plainLyrics="First made-up line")
    assert run_fetch(FakeLrclib(get=plain), tmp_path).status == STATUS_PLAIN
    age_entry(tmp_path, lyrics.PLAIN_REFRESH_S + 60)
    nothing = FakeLrclib(get=None, search=[])
    res = run_fetch(nothing, tmp_path)
    assert res.status == STATUS_PLAIN and res.plain == "First made-up line"
    assert nothing.requests  # it did look again


def test_a_cached_synced_entry_without_lines_is_looked_up_again(tmp_path):
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    path = lyrics._cache_path(tmp_path, key)

    def write(lines):
        path.write_text(json.dumps({"v": lyrics.CACHE_VERSION, "key": key,
                                    "saved_at": time.time(), "status": "synced",
                                    "lines": lines, "plain": None, "word_synced": False,
                                    "source": "lrclib", "score": 0.9, "duration_ms": 215000}),
                        encoding="utf-8")

    for lines in ([], [{"start_ms": 1000, "end_ms": 2000, "text": ""}], ["oops"]):
        write(lines)
        fake = FakeLrclib(get=record())
        res = run_fetch(fake, tmp_path)
        assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "First made-up line"
        assert fake.requests


def test_cache_keys_keep_editions_and_symbol_titles_apart():
    clean = lyrics.cache_key("Paper Lanterns (Clean)", "Made Up Band", "Imaginary", with_edition=True)
    explicit = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    assert clean != explicit
    # The per-song offset key stays album-less and edition-less.
    assert lyrics.cache_key("Paper Lanterns (Clean)", "Made Up Band") == "made up band\npaper lanterns"
    # Two titles (or artists) of only symbols are different songs.
    assert lyrics.cache_key("!!!", "Made Up Band", with_edition=True) != \
        lyrics.cache_key("???", "Made Up Band", with_edition=True)
    assert lyrics.cache_key("Paper Lanterns", "!!!", with_edition=True) != \
        lyrics.cache_key("Paper Lanterns", "???", with_edition=True)


def test_an_album_named_clean_is_not_the_clean_edition():
    # The album and the edition are separate fields, so the album "Clean" cannot
    # pass for the clean edit's marker: the clean edit of a song with no album
    # and the ordinary file on an album called "Clean" are two entries.
    assert lyrics.cache_key("Paper Lanterns (Clean)", "Made Up Band", with_edition=True) != \
        lyrics.cache_key("Paper Lanterns", "Made Up Band", "Clean", with_edition=True)
    explicit = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    album_clean = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Clean", with_edition=True)
    clean_edit = lyrics.cache_key("Paper Lanterns (Clean)", "Made Up Band", "Imaginary",
                                  with_edition=True)
    clean_on_clean = lyrics.cache_key("Paper Lanterns (Clean)", "Made Up Band", "Clean",
                                      with_edition=True)
    assert len({explicit, album_clean, clean_edit, clean_on_clean}) == 4
    # A song (or album) called "Clean" gets the ordinary entry, not an edition one.
    assert lyrics.cache_key("Clean", "Made Up Band", "Imaginary", with_edition=True) == \
        explicit.replace("paper lanterns", "clean")


def test_the_song_key_timing_nudges_are_saved_under_does_not_change():
    # track.song_key (protocol.py) is cache_key(title, artist): every saved
    # timing nudge is filed under it, so it must keep meaning exactly what it
    # always did, symbol-only titles and artists included.
    from afterglow import protocol as P

    def song_key(title, artist):
        return P.Track("abc", title, artist, "Imaginary", 215_000, None, "#ffffff",
                       ["#ffffff"] * 3, "app").to_dict()["song_key"]

    assert song_key("Paper Lanterns", "Made Up Band") == "made up band\npaper lanterns"
    assert song_key("!!!", "Made Up Band") == "made up band\n"
    assert song_key("Paper Lanterns", "!!!") == "\npaper lanterns"
    # The lyrics cache is private and can tell such songs apart.
    assert lyrics.cache_key("!!!", "Made Up Band", with_edition=True) == "made up band\n!!!"
    assert lyrics.cache_key("Paper Lanterns", "!!!", with_edition=True) == "!!!\npaper lanterns"


def test_cache_files_nobody_touched_for_months_are_deleted(tmp_path, monkeypatch):
    now = time.time()
    old = tmp_path / "old.json"
    old.write_text("{}", encoding="utf-8")
    os.utime(old, (now - lyrics.CACHE_MAX_AGE_S - 60,) * 2)
    leftover = tmp_path / "leftover.tmp"
    leftover.write_text("{}", encoding="utf-8")
    os.utime(leftover, (now - lyrics.CACHE_PRUNE_INTERVAL_S - 60,) * 2)
    kept = tmp_path / "kept.json"
    kept.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(lyrics, "_last_prune", 0.0)
    run_fetch(FakeLrclib(get=record()), tmp_path)
    assert not old.exists() and not leftover.exists() and kept.exists()


def test_cache_pruning_waits_a_day_between_runs(tmp_path, monkeypatch):
    now = time.time()
    old = tmp_path / "old.json"
    old.write_text("{}", encoding="utf-8")
    os.utime(old, (now - lyrics.CACHE_MAX_AGE_S - 60,) * 2)
    monkeypatch.setattr(lyrics, "_last_prune", now)  # pruned a moment ago
    run_fetch(FakeLrclib(get=record()), tmp_path)
    assert old.exists()


def test_reading_a_cache_entry_counts_as_using_it(tmp_path, monkeypatch):
    now = time.time()
    assert run_fetch(FakeLrclib(get=record()), tmp_path).status == STATUS_SYNCED
    (path,) = tmp_path.glob("*.json")
    # Written and then untouched for longer than the cache keeps anything.
    os.utime(path, (now - lyrics.CACHE_MAX_AGE_S - 60,) * 2)
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path).status == STATUS_SYNCED and offline.requests == []
    assert now <= path.stat().st_mtime  # the read touched it
    # A prune run afterwards keeps a song that is played every day.
    monkeypatch.setattr(lyrics, "_last_prune", 0.0)
    run_fetch(FakeLrclib(get=record(id=3, trackName="Other Song", artistName="Made Up Band")),
              tmp_path, title="Other Song")
    assert path.exists()


def test_pruning_keeps_a_file_that_changed_after_the_listing(tmp_path, monkeypatch):
    now = time.time()
    old = tmp_path / "old.json"
    old.write_text("{}", encoding="utf-8")
    os.utime(old, (now - lyrics.CACHE_MAX_AGE_S - 60,) * 2)
    monkeypatch.setattr(lyrics, "_last_prune", 0.0)
    real_stat = Path.stat
    seen = 0

    def stat(self, *args, **kwargs):
        nonlocal seen
        result = real_stat(self, *args, **kwargs)
        if self == old:
            seen += 1
            if seen == 2:  # a read or a write landed between the two lookups
                os.utime(self, (now, now))
                result = real_stat(self)
        return result

    monkeypatch.setattr(Path, "stat", stat)
    lyrics._prune_cache(tmp_path, now)
    assert seen >= 2 and old.exists()


def test_a_legacy_entry_is_not_promoted_when_it_no_longer_fits_today_s_rules(tmp_path):
    # A v12 entry can hold a clean (bleeped) file filed for the explicit track.
    write_v1_entry(tmp_path, v=12, lines=[{"start_ms": 1000, "end_ms": 2000,
                                          "text": "**** the made-up lanterns"}])
    (path,) = tmp_path.glob("*.json")
    nothing = FakeLrclib(get=None, search=[])
    res = run_fetch(nothing, tmp_path, album="")
    assert "****" in res.lines[0]["text"]  # shown: it is all there is
    assert nothing.requests  # it was looked up again
    # ... but it is not promoted to this version's cache for the explicit edit,
    # so the next explicit lookup asks again instead of reusing a clean file.
    assert json.loads(path.read_text(encoding="utf-8"))["v"] == 12


def test_a_legacy_entry_with_nothing_to_sing_is_a_miss(tmp_path):
    write_v1_entry(tmp_path, v=12, lines=[{"start_ms": 1000, "end_ms": 2000, "text": "♪"}])
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album="").status == STATUS_NOT_FOUND
    (path,) = tmp_path.glob("*.json")
    assert json.loads(path.read_text(encoding="utf-8"))["v"] == 12


def test_a_synced_file_with_only_placeholders_is_not_an_answer(tmp_path):
    fake = FakeLrclib(get=record(syncedLyrics="[00:01.00]\u200b\n[00:02.00]♪", plainLyrics=None))
    res = run_fetch(fake, tmp_path)
    # Nothing in the record can be drawn: no synced answer, and no plain text.
    assert res.status == STATUS_NOT_FOUND and res.lines == []
    # No synced answer was saved; what is cached is the miss itself.
    assert all(json.loads(path.read_text(encoding="utf-8"))["status"] != STATUS_SYNCED
               for path in tmp_path.glob("*.json"))


def test_placeholders_with_plain_text_come_back_as_plain(tmp_path):
    # Timed lines with nothing to sing in them and a plain text that is words:
    # the record's plain text is the answer, and that is what is cached.
    fake = FakeLrclib(get=record(syncedLyrics="[00:01.00]\u200b\n[00:02.00]♪",
                                 plainLyrics="Only made-up words"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_PLAIN and res.plain == "Only made-up words"
    (path,) = tmp_path.glob("*.json")
    assert json.loads(path.read_text(encoding="utf-8"))["status"] == STATUS_PLAIN
    # The plain answer is served without asking anyone again.
    again = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(again, tmp_path).plain == "Only made-up words"
    assert again.requests == []


def test_sung_parentheticals_are_lyrics_and_stage_tags_are_not():
    for text in ("(Oh!)", "(yeah!)", "(ooh la la)", "Oh!", "[Chorus] la la"):
        assert lyrics._is_sung_text(text), text
    for text in ("[Chorus]", "(instrumental)", "[Guitar solo]", "[Verse 2]", "[Bridge]",
                 "♪", "♪ ♪", "\u200b", "...", "—", ""):
        assert not lyrics._is_sung_text(text), text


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
    assert found.paths == ["/api/get", "/api/search"]


def test_corrupt_cache_file_is_ignored(tmp_path):
    run_fetch(FakeLrclib(get=record()), tmp_path)
    (path,) = list(tmp_path.glob("*.json"))
    path.write_text("{not json", encoding="utf-8")
    fake = FakeLrclib(get=record())
    assert run_fetch(fake, tmp_path).status == STATUS_SYNCED
    assert fake.paths == ["/api/get", "/api/search"]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows cache folder (macOS: ~/Library/Caches)")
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


# ================================================================ word sync
# Made-up lyrics only. A lyricsfile as LRCLIB serves it: word texts keep their
# trailing space, words have a start only.

def wline(text, start, end, starts, tokens=None):
    tokens = tokens or [w + " " for w in text.split()]
    tokens[-1] = tokens[-1].rstrip()
    assert len(tokens) == len(starts)
    return {"text": text, "start_ms": start, "end_ms": end,
            "words": [{"text": t, "start_ms": s} for t, s in zip(tokens, starts)]}


def lyricsfile(lines, **meta):
    return yaml.safe_dump({"version": "1.0",
                           "metadata": {"title": "Paper Lanterns", "artist": "Made Up Band",
                                        "duration_ms": 215000, "instrumental": False, **meta},
                           "lines": lines, "plain": "unused"}, sort_keys=False)


WORD_LINES = [
    wline("Lanterns drift on silver water", 12000, 14500, [12030, 12600, 13100, 13300, 13900]),
    wline("Hold the flame", 15000, 16200, [15000, 15400, 15700]),
    # 16.2 s -> 24 s is a long silence: a gap line goes in between
    wline("Morning finds us", 24000, 26000, [24000, 24500, 25100]),
]


def word_record(lines=WORD_LINES, **kw):
    return record(hasWordSync=True, lyricsfile=lyricsfile(lines), **kw)


def test_parse_lyricsfile_good():
    lines = lyrics.parse_lyricsfile(lyricsfile(WORD_LINES), 215000)
    texts = [l["text"] for l in lines]
    assert texts == ["Lanterns drift on silver water", "Hold the flame", "",
                     "Morning finds us", ""]
    first = lines[0]
    assert first["start_ms"] == 12000 and first["end_ms"] == 15000  # end = next start
    assert first["sung_end_ms"] == 14500
    assert first["words"][0] == {"text": "Lanterns", "start_ms": 12030, "end_ms": 12600}
    assert first["words"][-1] == {"text": "water", "start_ms": 13900, "end_ms": 14500}
    assert [w["text"] for w in first["words"]] == ["Lanterns", "drift", "on", "silver", "water"]
    for line in lines:
        for a, b in zip(line.get("words", []), line.get("words", [])[1:]):
            assert a["end_ms"] == b["start_ms"]
    gap = lines[2]
    assert gap == {"start_ms": 16200 + lyrics.GAP_HOLD_MS, "end_ms": 24000, "text": ""}
    assert lines[1]["end_ms"] == gap["start_ms"]
    # long outro: trailing gap; the last line ends at the song's end
    assert lines[-1]["start_ms"] == 26000 + lyrics.GAP_HOLD_MS and lines[-1]["end_ms"] == 215000
    for a, b in zip(lines, lines[1:]):
        assert a["end_ms"] == b["start_ms"]


def test_parse_lyricsfile_short_silence_has_no_gap():
    lines = lyrics.parse_lyricsfile(lyricsfile(WORD_LINES[:2]), 17000)
    assert [l["text"] for l in lines] == ["Lanterns drift on silver water", "Hold the flame"]
    assert lines[-1]["end_ms"] == 17000


def test_parse_lyricsfile_line_without_words_keeps_timing():
    bad = dict(WORD_LINES[1])
    del bad["words"]
    lines = lyrics.parse_lyricsfile(lyricsfile([WORD_LINES[0], bad, WORD_LINES[2]]), 215000)
    hold = lines[1]
    assert hold["text"] == "Hold the flame" and "words" not in hold
    assert hold["sung_end_ms"] == 16200
    assert "words" in lines[0] and "words" in lines[3]


def test_parse_lyricsfile_words_out_of_order_or_outside_drop_that_line_only():
    disordered = wline("Hold the flame", 15000, 16200, [15000, 15700, 15400])
    early = wline("Hold the flame", 15000, 16200, [14900, 15400, 15700])
    late = wline("Hold the flame", 15000, 16200, [15000, 15400, 16300])
    for bad in (disordered, early, late):
        lines = lyrics.parse_lyricsfile(lyricsfile([WORD_LINES[0], bad]), 20000)
        assert "words" in lines[0] and "words" not in lines[1]


def test_short_final_note_overlap_keeps_word_starts_and_stops_at_next_line():
    # One singer holds the last syllable while the next line starts.
    first = wline("Marble comets", 12000, 15320, [12000, 13600, 14200],
                  tokens=["Marble ", "com", "ets"])
    first["words"][-1]["end_ms"] = 15320
    lines = lyrics.parse_lyricsfile(lyricsfile([first, WORD_LINES[1]]), 20000)
    assert lines[0]["sung_end_ms"] == lines[0]["end_ms"] == 15000
    assert lines[0]["words"] == [
        {"text": "Marble", "start_ms": 12000, "end_ms": 13600},
        {"text": "comets", "start_ms": 13600, "end_ms": 15000},
    ]
    assert lines[1]["words"][0]["start_ms"] == 15000


@pytest.mark.parametrize("start,end,line_end", [
    (15020, 15320, 15320),  # token belongs to the next line
    (14600, 15320, 14900),  # beyond the source's own declared end
    (14600, 17900, 17900),  # suspiciously long overlap
])
def test_overlap_repair_does_not_rescue_out_of_bounds_tokens(start, end, line_end):
    first = wline("Marble comets", 12000, line_end, [12000, start])
    first["words"][-1]["end_ms"] = end
    lines = lyrics.parse_lyricsfile(lyricsfile([first, WORD_LINES[1]]), 20000)
    assert "words" not in lines[0]
    assert "words" in lines[1]


def test_parse_lyricsfile_words_must_join_to_the_line():
    wrong = wline("Hold the flame", 15000, 16200, [15000, 15400, 15700],
                  tokens=["Hold ", "a ", "flame"])
    lines = lyrics.parse_lyricsfile(lyricsfile([WORD_LINES[0], wrong]), 20000)
    assert "words" not in lines[1]


def test_parse_lyricsfile_tokens_that_differ_from_a_space_split():
    # 3 server tokens where a space split gives 2: the glued ones become one word
    odd = wline("Don't-stop, now", 15000, 16200, [15000, 15300, 15800],
                tokens=["Don't-", "stop, ", "now"])
    lines = lyrics.parse_lyricsfile(lyricsfile([odd]), 20000)
    assert [w["text"] for w in lines[0]["words"]] == ["Don't-stop,", "now"]
    assert len(lines[0]["text"].split()) == 2


def test_parse_lyricsfile_bad_input_is_none():
    good = lyricsfile(WORD_LINES)
    no_words = [{k: v for k, v in l.items() if k != "words"} for l in WORD_LINES]
    for bad in (None, "", 42, "lines: [unclosed", ": : :\n\t- x", "just a string",
                yaml.safe_dump({"lines": "nope"}), yaml.safe_dump({"lines": []}),
                yaml.safe_dump({"lines": [{"text": "x"}]}),             # no start
                yaml.safe_dump({"lines": [{"text": 5, "start_ms": 0}]}),
                yaml.safe_dump({"lines": [{"text": "x", "start_ms": True}]}),
                lyricsfile(no_words),                                   # nothing word-timed
                "!!python/object/apply:os.system ['echo hi']",          # unsafe tag
                good[: len(good) // 3] + "\n  - [[[\n"):
        assert lyrics.parse_lyricsfile(bad, 215000) is None, bad


def test_parse_enhanced_lrc():
    lrc = ("[00:10.00]<00:10.00>Paper <00:10.50>moon <00:11.20>rising <00:12.00>\n"
           "[00:15.00]no tags on this made-up line\n"
           "[00:20.00][00:30.00]<00:20.00>Echo <00:20.40>again\n")
    lines = lyrics.parse_enhanced_lrc(lrc, 40000)
    assert lines[0]["text"] == "Paper moon rising" and lines[0]["sung_end_ms"] == 12000
    assert lines[0]["words"] == [{"text": "Paper", "start_ms": 10000, "end_ms": 10500},
                                 {"text": "moon", "start_ms": 10500, "end_ms": 11200},
                                 {"text": "rising", "start_ms": 11200, "end_ms": 12000}]
    assert "words" not in lines[1] and lines[1]["end_ms"] == 20000
    # no closing tag: the last word runs to the line's end; repeats are shifted
    assert lines[2]["words"][-1] == {"text": "again", "start_ms": 20400, "end_ms": 30000}
    assert [w["start_ms"] for w in lines[3]["words"]] == [30000, 30400]
    assert lines[3]["end_ms"] == 40000
    assert lyrics.parse_enhanced_lrc("[00:01.00]no tags", 5000) is None
    # the line parser still strips the tags
    assert lyrics.parse_lrc(lrc, 40000)[0] == {"start_ms": 10000, "end_ms": 15000,
                                                "text": "Paper moon rising"}


def test_parse_enhanced_lrc_hour_timestamps():
    lines = lyrics.parse_enhanced_lrc(
        "[1:00:00.00]<1:00:00.50>Glowing <1:00:01.00>made-up <1:00:02.00>", 3_700_000)
    assert lines[0]["start_ms"] == 3_600_000 and lines[0]["text"] == "Glowing made-up"
    assert lines[0]["words"] == [{"text": "Glowing", "start_ms": 3_600_500, "end_ms": 3_601_000},
                                 {"text": "made-up", "start_ms": 3_601_000, "end_ms": 3_602_000}]
    assert lines[0]["sung_end_ms"] == 3_602_000


def test_parse_enhanced_lrc_word_tags_keep_the_older_three_field_meaning():
    # The line stamp says 1.00 s; the word tags are in the mm:ss:cc form files
    # have always used, so they are 1.50 s and 3.50 s, not minutes and seconds.
    lines = lyrics.parse_enhanced_lrc("[00:01.00]<00:01.50>Glowing <00:03.50>made-up <00:04.00>",
                                      6_000)
    assert lines[0]["start_ms"] == 1_000 and lines[0]["text"] == "Glowing made-up"
    assert lines[0]["words"] == [{"text": "Glowing", "start_ms": 1_500, "end_ms": 3_500},
                                 {"text": "made-up", "start_ms": 3_500, "end_ms": 4_000}]
    assert lines[0]["sung_end_ms"] == 4_000
    # Hour tags in the unambiguous form still work.
    hour = lyrics.parse_enhanced_lrc("[1:00:00.00]<1:00:00.50>Glowing <1:00:02.00>", 3_700_000)
    assert hour[0]["words"] == [{"text": "Glowing", "start_ms": 3_600_500, "end_ms": 3_602_000}]


# ----------------------------------------------------------------- matching

def test_score_candidate():
    from afterglow.lyrics import MATCH_THRESHOLD, TrackQuery, score_candidate
    wanted = TrackQuery("Paper Lanterns (feat. Guest)", "Made Up Band", "Imaginary", 215000)
    exact = TrackQuery("Paper Lanterns", "Made Up Band", "Imaginary", 215000)
    assert score_candidate(wanted, exact) > 0.95
    other_album = TrackQuery("Paper Lanterns", "Made Up Band", "Greatest Hits", 215000)
    off_1s = TrackQuery("Paper Lanterns", "Made Up Band", "Imaginary", 216000)
    assert MATCH_THRESHOLD <= score_candidate(wanted, other_album) < score_candidate(wanted, exact)
    assert MATCH_THRESHOLD <= score_candidate(wanted, off_1s) < score_candidate(wanted, exact)
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "Made Up Band", "", 217000)) > 0
    # hard rejections
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "Made Up Band", "", 217001)) == 0
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "Made Up Band", "", None)) == 0
    assert score_candidate(wanted, TrackQuery("Glass Rivers", "Made Up Band", "", 215000)) == 0
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "Nobody Else", "", 215000)) == 0
    # duration unknown on the player side: not a requirement
    loose = TrackQuery("Paper Lanterns", "Made Up Band")
    assert score_candidate(loose, TrackQuery("Paper Lanterns", "Made Up Band", "", 300000)) \
        >= MATCH_THRESHOLD


def test_a_fragment_title_is_not_the_song_without_a_duration():
    from afterglow.lyrics import TrackQuery, score_candidate
    wanted = TrackQuery("Run", "Made Up Band", "Imaginary")
    # "Runaway" holds "Run" letter by letter, and the artist and album agree:
    # without a duration, nothing says the candidate is the same recording.
    # The strict title rule is LRCLIB's, so it takes strict_title.
    assert score_candidate(wanted, TrackQuery("Runaway", "Made Up Band", "Imaginary", 200000),
                           strict_title=True) == 0
    assert score_candidate(wanted, TrackQuery("Runaway", "", "Imaginary", 200000),
                           strict_title=True) == 0
    # Whole words added, catalog tags, or a spelling slip still agree.
    for title in ("Run (Live)", "Run - Remastered 2011", "Run (feat. Guest)", "Runn"):
        assert score_candidate(wanted, TrackQuery(title, "Made Up Band", "Imaginary", 200000),
                               strict_title=True) > 0, title
    # With the player's duration, the duration has the final say.
    assert score_candidate(TrackQuery("Run", "Made Up Band", "Imaginary", 200000),
                           TrackQuery("Runaway", "Made Up Band", "Imaginary", 200000),
                           strict_title=True) > 0


def test_only_lrclib_gets_the_strict_title_rule():
    # AMLL, KPoe, NetEase and the cover/motion-art lookups share score_candidate
    # without strict_title: their titles match as loosely as they always have.
    from afterglow.lyrics import TrackQuery, score_candidate
    wanted = TrackQuery("Run", "Made Up Band", "Imaginary")
    fragment = TrackQuery("Runaway", "Made Up Band", "Imaginary", 200000)
    assert score_candidate(wanted, fragment) > 0
    assert score_candidate(wanted, fragment, strict_title=True) == 0


def test_the_strict_title_rule_ignores_accents_and_apostrophes():
    from afterglow.lyrics import _title_agrees
    assert _title_agrees("Été Bleu", "Ete Bleu")
    assert _title_agrees("I'm Still Here", "Im Still Here")
    assert _title_agrees("Don’t Wait", "Dont Wait")
    assert not _title_agrees("Été Bleu", "Hiver Bleu")


def test_the_strict_title_rule_keeps_numbered_parts_apart():
    from afterglow.lyrics import _title_agrees
    for a, b in (("Made Up Song, Pt. 1", "Made Up Song, Pt. 2"),
                 ("Made Up Song (Part 1)", "Made Up Song (Part 2)"),
                 ("Made Up Song, Vol. 1", "Made Up Song, Vol. 2")):
        assert not _title_agrees(a, b), (a, b)
    assert _title_agrees("Made Up Song, Pt. 1", "Made Up Song, Part 1")
    assert _title_agrees("Made Up Song, Vol. 2", "Made Up Song, Volume 2")
    # A numbered part is a recording of its own: the plain title is not it.
    assert not _title_agrees("Made Up Song, Pt. 1", "Made Up Song")
    assert not _title_agrees("Made Up Song", "Made Up Song, Pt. 2")


def test_the_strict_title_rule_keeps_its_old_qualifier_behavior():
    from afterglow.lyrics import _title_agrees
    # A recording qualifier is not a different song (as score_candidate always
    # had it), nor is a catalog tag.
    for other in ("Paper Lanterns (Live)", "Paper Lanterns (Acoustic)",
                  "Paper Lanterns - Remix", "Paper Lanterns - Remastered 2011",
                  "Paper Lanterns [Explicit]", "Paper Lanterns (Acoustic Mix)",
                  "Paper Lanterns - 2011 Version", "Paper Lanterns (feat. Guest)"):
        assert _title_agrees("Paper Lanterns", other), other
    # A title of only symbols is its own name, and matches itself exactly.
    assert _title_agrees("!!!", "!!!")
    assert not _title_agrees("!!!", "???")


def test_whole_words_that_name_another_song_are_not_the_same_title():
    from afterglow.lyrics import _title_agrees
    # Whole words added are only a qualifier when they name a version of the
    # song: LRCLIB lists "Silver Lantern" next to "Silver", same artist, same
    # album, as a song of its own. Without a duration nothing else tells them
    # apart.
    assert not _title_agrees("Silver", "Silver Lantern")
    assert not _title_agrees("Silver Lantern", "Silver")
    assert not _title_agrees("Paper Lanterns", "Paper Lanterns Reprise")
    for other in ("Silver (Live)", "Silver - 2011 Remaster", "Silver (2011 Version)",
                  "Silver (feat. Made Up Guest)"):
        assert _title_agrees("Silver", other), other


def test_a_recording_named_by_its_place_is_still_the_song():
    from afterglow.lyrics import _title_agrees
    # A live recording says where (or when) it was made. The words after the
    # place are a place, not title words, so they may be anything: LRCLIB lists
    # "Silver (Live at Wembley)" with the album version, same artist, same
    # album, and a player without a duration must still match it.
    for other in ("Silver (Live at Wembley)", "Silver - Live at Wembley",
                  "Silver (Live from Abbey Road)", "Silver (Live in 1985)",
                  "Silver (live in Paris)", "Silver (Recorded at the Roundhouse)",
                  "Silver (Sessions from the Barn)", "Silver (Live at Wembley, 1985)"):
        assert _title_agrees("Silver", other), other
    # A word of its own is another song, whether or not a note sits next to it.
    for other in ("Silver Lantern", "Silver Demo Tape", "Silver (Demo Tape)",
                  "Silver Studio", "Silver at Wembley"):
        assert not _title_agrees("Silver", other), other


def test_a_place_note_ends_with_the_bracket_that_holds_it():
    from afterglow.lyrics import TrackQuery, _title_agrees, score_candidate
    # A place note is a place up to the end of its own bracket, not up to the end
    # of the title: LRCLIB lists "Copper Lantern (Live at Marrow Hall) / Brass
    # Kite" as a medley, and a lookup without a duration must not take that
    # medley's lyrics for "Copper Lantern".
    for medley in ("Copper Lantern (Live at Marrow Hall) / Brass Kite",
                   "Copper Lantern [Live at Marrow Hall] / Brass Kite",
                   "Copper Lantern (Live at Marrow Hall) (Brass Kite)"):
        assert not _title_agrees("Copper Lantern", medley), medley
        assert not _title_agrees(medley, "Copper Lantern"), medley
    wanted = TrackQuery("Copper Lantern", "Made Up Band", "Imaginary")
    assert score_candidate(wanted,
                           TrackQuery("Copper Lantern (Live at Marrow Hall) / Brass Kite",
                                      "Made Up Band", "Imaginary"),
                           strict_title=True) == 0
    # The recording of the song itself still is the song, bracketed or not.
    for live in ("Copper Lantern (Live at Marrow Hall)",
                 "Copper Lantern - Live at Marrow Hall"):
        assert _title_agrees("Copper Lantern", live), live
        assert score_candidate(wanted, TrackQuery(live, "Made Up Band", "Imaginary"),
                               strict_title=True) > 0, live


def test_a_medley_written_with_a_slash_is_not_the_song_that_starts_it():
    from afterglow.lyrics import TrackQuery, _title_agrees, score_candidate
    # A slash between two titles is a medley, so it ends a place note the way a
    # closing bracket does. Without that the note ran on across the slash and
    # took the medley's second title with it, and a lookup without a duration
    # accepted "Silver - Live at Wembley / Gold" for "Silver" (score 0.8825).
    wanted = TrackQuery("Silver", "Made Up Band", "Imaginary")
    # The bracketed medley already stopped at its bracket; it must keep doing
    # that now that the slash ends the note too.
    for medley in ("Silver - Live at Wembley / Gold", "Silver - Live at Wembley/Gold",
                   "Silver (Live at Wembley) / Gold"):
        assert not _title_agrees("Silver", medley), medley
        assert not _title_agrees(medley, "Silver"), medley
        assert score_candidate(wanted, TrackQuery(medley, "Made Up Band", "Imaginary"),
                               strict_title=True) == 0, medley
    # The recording of the song itself is still the song, slash or no slash. A
    # slash inside a bracket names a second place, not a second song.
    for live in ("Silver - Live at Wembley", "Silver (Live at Wembley)",
                 "Silver (Live at Wembley / London)"):
        assert _title_agrees("Silver", live), live
        assert score_candidate(wanted, TrackQuery(live, "Made Up Band", "Imaginary"),
                               strict_title=True) > 0, live


def test_a_nested_bracket_is_part_of_the_bracket_that_holds_it():
    from afterglow.lyrics import TrackQuery, _title_agrees, score_candidate
    # A bracket inside a place note belongs to the outer one: closing it must go
    # back to the outer bracket, not to the words outside. It used to end the
    # note early, so "Silver (Live at Wembley [London])" was another song.
    wanted = TrackQuery("Silver", "Made Up Band", "Imaginary")
    for live in ("Silver (Live at Wembley [London])", "Silver [Live at Wembley (London)]"):
        assert _title_agrees("Silver", live), live
        assert score_candidate(wanted, TrackQuery(live, "Made Up Band", "Imaginary"),
                               strict_title=True) > 0, live
    # And the note still ends with the outer bracket.
    assert not _title_agrees("Silver", "Silver (Live at Wembley [London]) / Gold")


def test_a_recording_that_names_two_places_is_still_the_song():
    from afterglow.lyrics import TrackQuery, _title_agrees, score_candidate
    # Only the first place note used to be removed, so the second one's place
    # words made the title a song of its own.
    wanted = TrackQuery("Silver", "Made Up Band", "Imaginary")
    for live in ("Silver (Live at Wembley) (Live at London)",
                 "Silver (Live at Wembley) - Live in London"):
        assert _title_agrees("Silver", live), live
        assert score_candidate(wanted, TrackQuery(live, "Made Up Band", "Imaginary"),
                               strict_title=True) > 0, live


def test_score_candidate_folds_accents_and_apostrophes():
    from afterglow.lyrics import TrackQuery, score_candidate
    # A catalog and a player spell these apart. The raw letters alone sit under
    # MIN_TITLE_SIMILARITY, so the folded comparison has to come first. It
    # scores just under an exact match, so the exact spelling wins a tie.
    assert lyrics._similarity("Été", "Ete") == lyrics.FOLDED_SIMILARITY
    assert lyrics._similarity("L’été", "Lete") == lyrics.FOLDED_SIMILARITY
    assert lyrics._similarity("Lete", "Lete") == 1.0
    for wanted_title, candidate_title in (("Été", "Ete"), ("Ete", "Été"),
                                          ("L’été", "Lete"), ("Lete", "L’été")):
        wanted = TrackQuery(wanted_title, "Made Up Band", "Imaginary")
        candidate = TrackQuery(candidate_title, "Made Up Band", "Imaginary", 200000)
        assert score_candidate(wanted, candidate, strict_title=True) > 0, wanted_title
    # And still only a spelling difference, not different words.
    assert score_candidate(TrackQuery("Été", "Made Up Band", "Imaginary"),
                           TrackQuery("Hiver", "Made Up Band", "Imaginary", 200000),
                           strict_title=True) == 0


def test_the_exact_spelling_wins_a_tie_between_two_catalog_entries():
    # "Lete" and "L'été" fold to the same letters, so both score as the song:
    # a plain tie lets the cover lookup keep whichever comes first in Apple's
    # results, and the wrong artist's art with it. The exact spelling must win.
    from afterglow.coverlookup import best_match

    def entry(title, artwork):
        return {"trackName": title, "artistName": "Made Up Band",
                "collectionName": "Imaginary", "trackTimeMillis": 200000,
                "artworkUrl100": artwork}

    exact = entry("Lete", "https://example.invalid/exact.jpg")
    folded = entry("L’été", "https://example.invalid/folded.jpg")
    assert lyrics._similarity("Lete", "L’été") < lyrics._similarity("Lete", "Lete")
    for order in ((folded, exact), (exact, folded)):
        best = best_match(list(order), "Lete", "Made Up Band", "Imaginary", 200000)
        assert best is not None and best["artworkUrl100"].endswith("exact.jpg"), order


def test_a_fragment_title_from_search_is_not_used(tmp_path):
    fake = FakeLrclib(search=[record(id=2, trackName="Runaway", duration=200,
                                     syncedLyrics="[00:01.00]made-up runaway line")])
    res = run_fetch(fake, tmp_path, title="Run", duration_ms=None)
    assert res.status == STATUS_NOT_FOUND and res.lines == []
    assert fake.paths == ["/api/get", "/api/search", "/api/search"]


def test_catalog_tags_still_match_from_search_without_a_duration(tmp_path):
    for i, title in enumerate(("Run (feat. Guest)", "Run - Remastered 2011", "RUN [Explicit]")):
        fake = FakeLrclib(search=[record(id=2, trackName=title, duration=200,
                                         syncedLyrics="[00:01.00]made-up line")])
        res = run_fetch(fake, tmp_path / str(i), title="Run", duration_ms=None)
        assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "made-up line", title


def test_a_title_with_a_word_of_its_own_is_not_the_song_without_a_duration(tmp_path):
    # Same artist, same album, no player duration: "Silver Lantern" is a song
    # of its own, not a recording of "Silver".
    hit = record(id=2, trackName="Silver Lantern", duration=200,
                 syncedLyrics="[00:01.00]made-up lantern line")
    res = run_fetch(FakeLrclib(search=[hit]), tmp_path, title="Silver", duration_ms=None)
    assert res.status == STATUS_NOT_FOUND and res.lines == []


def test_a_recording_qualifier_matches_without_a_duration(tmp_path):
    for i, title in enumerate(("Silver (Live)", "Silver - 2011 Remaster",
                               "Silver (feat. Made Up Guest)")):
        hit = record(id=2, trackName=title, duration=200,
                     syncedLyrics="[00:01.00]made-up line")
        res = run_fetch(FakeLrclib(search=[hit]), tmp_path / str(i), title="Silver",
                        duration_ms=None)
        assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "made-up line", title


def test_a_live_at_place_recording_matches_without_a_duration(tmp_path):
    # The player knows no duration, so only the titles can agree: a recording
    # that names where it was made is a recording of the song.
    for i, title in enumerate(("Silver (Live at Wembley)", "Silver - Live at Wembley",
                               "Silver (Live in 1985)", "Silver (Recorded at the Roundhouse)")):
        hit = record(id=2, trackName=title, duration=200,
                     syncedLyrics="[00:01.00]made-up line")
        res = run_fetch(FakeLrclib(search=[hit]), tmp_path / str(i), title="Silver",
                        duration_ms=None)
        assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "made-up line", title


def test_a_candidate_matches_when_the_player_has_no_artist():
    from afterglow.lyrics import MATCH_THRESHOLD, TrackQuery, score_candidate
    wanted = TrackQuery("Paper Lanterns", "", "Imaginary", 215000)
    # An empty artist is unknown metadata, not a different artist.
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "Made Up Band", "Imaginary",
                                             215000)) >= MATCH_THRESHOLD
    assert score_candidate(wanted, TrackQuery("Paper Lanterns", "", "Imaginary", 215000)) \
        >= MATCH_THRESHOLD
    # The title still decides.
    assert score_candidate(wanted, TrackQuery("Glass Rivers", "", "Imaginary", 215000)) == 0


def test_a_lookup_without_artist_metadata_still_finds_lyrics(tmp_path):
    fake = FakeLrclib(get=record())
    res = run_fetch(fake, tmp_path, artist="")
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "First made-up line"


# --------------------------------------------------------- preference order

def test_get_word_synced_checks_search_once(tmp_path):
    fake = FakeLrclib(get=word_record())
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced and res.source == "lrclib"
    assert res.score > 0.9
    assert fake.paths == ["/api/get", "/api/search"]
    msg = res.to_message("t")
    assert msg["word_synced"] is True
    assert msg["lines"][0]["words"][0]["text"] == "Lanterns"
    assert "words" not in msg["lines"][2]  # gap line
    json.dumps(msg)


def test_feature_tag_does_not_hide_word_timing_on_the_base_title(tmp_path):
    title = "Paper Lanterns (feat. Velvet Kite)"
    paths = []

    def handle(request):
        name = request.url.params.get("track_name")
        paths.append((request.url.path, name))
        if request.url.path.endswith("/get"):
            return httpx.Response(200, json=record(trackName=title))
        return httpx.Response(200, json=[word_record()] if name == "Paper Lanterns" else [])

    assert run_fetch(handle, tmp_path, title=title).word_synced
    assert paths == [("/api/get", title), ("/api/search", title), ("/api/search", "Paper Lanterns")]


@pytest.mark.parametrize("different", [
    {"trackName": "Paper Lanterns (Live)"}, {"trackName": "Paper Lanterns II"},
    {"artistName": "Made Up Band Tribute"}, {"duration": 218},
])
def test_cleaned_upgrade_does_not_trade_the_song_for_word_timing(tmp_path, different):
    title = "Paper Lanterns [Explicit]"

    def handle(request):
        if request.url.path.endswith("/get"):
            return httpx.Response(200, json=record(trackName=title))
        hits = [word_record(**different)] if request.url.params.get("track_name") != title else []
        return httpx.Response(200, json=hits)

    result = run_fetch(handle, tmp_path, title=title)
    assert result.status == STATUS_SYNCED and not result.word_synced


def test_cleaned_upgrade_failure_keeps_line_timing_for_this_play_only(tmp_path):
    title = "Paper Lanterns [Explicit]"

    def handle(request):
        if request.url.path.endswith("/get"):
            return httpx.Response(200, json=record(trackName=title))
        if request.url.params.get("track_name") == title:
            return httpx.Response(200, json=[])
        return httpx.Response(503)

    assert run_fetch(handle, tmp_path, title=title).status == STATUS_SYNCED
    assert not list(tmp_path.glob("*.json"))


def test_explicit_tag_prefers_the_uncut_base_record_over_a_substituted_edit(tmp_path):
    title = "Paper Lanterns [Explicit]"

    def handle(request):
        if request.url.path.endswith("/get"):
            return httpx.Response(200, json=record(trackName=title, syncedLyrics=_lrc("Clockwork nonsense")))
        hits = [record(id=3, syncedLyrics=_lrc("Clockwork bullshit"))]
        return httpx.Response(200, json=hits if request.url.params["track_name"] != title else [])

    assert run_fetch(handle, tmp_path, title=title).lines[0]["text"] == "Clockwork bullshit"


def test_get_line_synced_upgrades_to_matching_word_synced_search_hit(tmp_path):
    hits = [record(id=7), word_record(id=8, duration=216)]
    fake = FakeLrclib(get=record(id=7), search=hits)
    res = run_fetch(fake, tmp_path)
    assert res.word_synced and res.lines[0]["text"] == "Lanterns drift on silver water"
    assert fake.paths == ["/api/get", "/api/search"]


def test_word_synced_hit_must_match_duration(tmp_path):
    hits = [word_record(id=8, duration=225)]  # 10 s off: another version
    res = run_fetch(FakeLrclib(get=record(id=7), search=hits), tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert res.lines[0]["text"] == "First made-up line"


def test_word_synced_hit_must_match_song(tmp_path):
    hits = [word_record(id=8, trackName="Different Song", artistName="Other Band")]
    res = run_fetch(FakeLrclib(get=record(id=7), search=hits), tmp_path)
    assert not res.word_synced


def test_plain_from_get_upgrades_to_synced_hit(tmp_path):
    fake = FakeLrclib(get=record(syncedLyrics=None, plainLyrics="plain words"),
                      search=[record(id=9)])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "First made-up line"


def test_order_lyricsfile_then_enhanced_then_line(tmp_path):
    enhanced = record(id=2, syncedLyrics="[00:01.00]<00:01.00>Glowing <00:01.50>made-up "
                                         "<00:02.20>words <00:03.00>")
    line = record(id=3, syncedLyrics="[00:01.00]Glowing made-up words")
    word = word_record(id=4)
    res = run_fetch(FakeLrclib(search=[line, enhanced, word]), tmp_path / "a")
    assert res.word_synced and res.lines[0]["text"] == "Lanterns drift on silver water"
    res = run_fetch(FakeLrclib(search=[line, enhanced]), tmp_path / "b")
    assert res.word_synced and res.lines[0]["words"][1]["text"] == "made-up"
    assert res.lines[0]["sung_end_ms"] == 3000
    res = run_fetch(FakeLrclib(search=[line]), tmp_path / "c")
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert "words" not in res.lines[0]


def test_bad_lyricsfile_falls_back_to_synced_lyrics(tmp_path):
    fake = FakeLrclib(get=record(hasWordSync=True, lyricsfile="lines: [oops"))
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert res.lines[0]["text"] == "First made-up line"


def test_has_word_sync_false_ignores_lyricsfile(tmp_path):
    fake = FakeLrclib(get=record(hasWordSync=False, lyricsfile=lyricsfile(WORD_LINES)))
    res = run_fetch(fake, tmp_path)
    assert not res.word_synced and res.lines[0]["text"] == "First made-up line"


def test_failed_word_sync_search_uses_get_result_but_does_not_cache_it(tmp_path):
    class Flaky(FakeLrclib):
        def __call__(self, request):
            if request.url.path.endswith("/api/search"):
                self.requests.append(request)
                raise httpx.ConnectError("flaky")
            return super().__call__(request)
    res = run_fetch(Flaky(get=record()), tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert list(tmp_path.glob("*.json")) == []


# ------------------------------------------------------------- cache version

def write_v1_entry(tmp_path, **body):
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band")
    data = {"v": 1, "key": key, "saved_at": time.time(), "status": "synced",
            "lines": [{"start_ms": 1000, "end_ms": 2000, "text": "old made-up line"}],
            "plain": None, **body}
    lyrics._cache_path(tmp_path, key).write_text(json.dumps(data), encoding="utf-8")


def test_old_cache_entry_is_looked_up_again_once(tmp_path):
    write_v1_entry(tmp_path)
    fake = FakeLrclib(get=word_record())
    res = run_fetch(fake, tmp_path, album="")
    assert res.word_synced and fake.requests
    again = FakeLrclib(fail=httpx.ConnectError("offline"))
    res2 = run_fetch(again, tmp_path, album="")
    assert again.requests == [] and res2.word_synced and res2.to_dict() == res.to_dict()
    (path,) = tmp_path.glob("*.json")
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["v"] == lyrics.CACHE_VERSION and data["source"] == "lrclib"


def test_old_cache_entry_still_used_when_the_new_lookup_fails(tmp_path):
    write_v1_entry(tmp_path)
    res = run_fetch(FakeLrclib(fail=httpx.ConnectError("offline")), tmp_path, album="")
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "old made-up line"
    # and it is tried again next time
    fake = FakeLrclib(get=word_record())
    assert run_fetch(fake, tmp_path, album="").word_synced


def test_old_cache_entry_kept_when_lrclib_has_nothing_now(tmp_path):
    write_v1_entry(tmp_path)
    nothing = FakeLrclib(get=None, search=[])
    assert run_fetch(nothing, tmp_path, album="").lines[0]["text"] == "old made-up line"
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album="").lines[0]["text"] == "old made-up line"
    assert offline.requests == []  # now current: not looked up again


def test_old_not_found_entry_is_looked_up_again(tmp_path):
    write_v1_entry(tmp_path, status="not_found", lines=[])
    fake = FakeLrclib(get=record())
    assert run_fetch(fake, tmp_path, album="").status == STATUS_SYNCED


def test_cache_from_the_future_is_ignored(tmp_path):
    write_v1_entry(tmp_path, v=lyrics.CACHE_VERSION + 1)
    fake = FakeLrclib(get=record())
    assert run_fetch(fake, tmp_path, album="").lines[0]["text"] == "First made-up line"


def test_legacy_cache_cannot_supply_lyrics_for_a_known_album(tmp_path):
    write_v1_entry(tmp_path)
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album="Imaginary").status == STATUS_NOT_FOUND
    assert run_fetch(offline, tmp_path, album="").lines[0]["text"] == "old made-up line"


def v12_cache_key(title, artist, album=""):
    """The key cache version 12 computed, copied from it word for word.

    Version 12's key was the normalized artist and title, then the bare album,
    and no field for the clean edit. Written out here, not taken from this
    version's helper, so these tests check the old layout itself."""
    key = lyrics._normalize(artist) + "\n" + lyrics._normalize(clean_title(title))
    edition = lyrics._squash(unicodedata.normalize("NFKC", album).casefold())
    return key + "\n" + edition if edition else key


def test_the_old_key_layout_is_reproduced_as_version_12_wrote_it():
    # Literal keys, so a change to the helper cannot quietly "fix" the fixtures.
    assert v12_cache_key("Paper Lanterns", "Made Up Band", "Imaginary") \
        == "made up band\npaper lanterns\nimaginary"
    assert v12_cache_key("Paper Lanterns", "Made Up Band", "") \
        == "made up band\npaper lanterns"
    # The clean edit had no field: it shared the explicit track's key.
    assert v12_cache_key("Silver (Clean)", "Made Up Band", "Imaginary") \
        == "made up band\nsilver\nimaginary"
    # And that is what the migration reads, for both album cases.
    for title, album in (("Paper Lanterns", "Imaginary"), ("Paper Lanterns", ""),
                         ("Silver (Clean)", "Imaginary"), ("Silver (Clean)", "")):
        assert lyrics._legacy_cache_key(title, "Made Up Band", album) \
            == v12_cache_key(title, "Made Up Band", album), (title, album)


def write_old_layout_entry(tmp_path, album, duration_ms=215000, title="Paper Lanterns",
                           artist="Made Up Band", v=12, **body):
    """A cache entry as version 12 (by default) wrote it: under the key version
    15 no longer computes (see v12_cache_key). Versions 13 and 14 used the same
    key layout."""
    key = v12_cache_key(title, artist, album)
    data = {"v": v, "key": key, "saved_at": time.time(), "status": "synced",
            "lines": [{"start_ms": 1000, "end_ms": 2000, "text": "old made-up line"}],
            "plain": None, "duration_ms": duration_ms, **body}
    lyrics._cache_path(tmp_path, key).write_text(json.dumps(data), encoding="utf-8")
    return key


def test_an_album_tagged_entry_from_the_old_key_layout_is_still_used(tmp_path):
    # Version 15 gave the album its own cache field, so an entry from before it
    # is filed under a key this version does not compute. Offline, that must not
    # cost the lyrics the app already has.
    write_old_layout_entry(tmp_path, "Imaginary")
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res = run_fetch(offline, tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "old made-up line"
    assert offline.requests  # it was looked up again
    # It is now filed under this version's key too, so the next lookup (offline
    # as well) answers from it without asking anyone.
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    stored = json.loads(lyrics._cache_path(tmp_path, key).read_text(encoding="utf-8"))
    assert stored["v"] == lyrics.CACHE_VERSION and stored["status"] == STATUS_SYNCED
    again = FakeLrclib(fail=httpx.ConnectError("offline"))
    res2 = run_fetch(again, tmp_path)
    assert again.requests == [] and res2.to_dict() == res.to_dict()


@pytest.mark.parametrize("version", [13, 14])
def test_an_entry_from_the_released_app_s_key_layout_is_still_used(tmp_path, version):
    # The released 1.3 app wrote version 13, and develop wrote 14 before the
    # album got its own field: both are the old layout, and offline they are
    # the only lyrics the app has.
    write_old_layout_entry(tmp_path, "Imaginary", v=version)
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res = run_fetch(offline, tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "old made-up line"
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    stored = json.loads(lyrics._cache_path(tmp_path, key).read_text(encoding="utf-8"))
    assert stored["v"] == lyrics.CACHE_VERSION


def test_an_old_entry_kept_offline_loses_its_credit_lines(tmp_path):
    # Saved before credit lines were removed: kept offline and saved as current,
    # it must not show "Written by" for good.
    write_old_layout_entry(tmp_path, "Imaginary", lines=[
        {"start_ms": 0, "end_ms": 1000, "text": "Songwriters: Dee/Eve"},
        {"start_ms": 1000, "end_ms": 2000, "text": "old made-up line"},
        {"start_ms": 2000, "end_ms": 3000, "text": "another made-up line"},
    ])
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res = run_fetch(offline, tmp_path)
    assert [line["text"] for line in res.lines] == ["old made-up line", "another made-up line"]
    again = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(again, tmp_path).to_dict() == res.to_dict()


def test_an_old_layout_entry_that_does_not_fit_today_s_rules_is_not_used(tmp_path):
    # A version 12 entry can hold a clean (bleeped) file under the explicit
    # track's key: reading the old layout must neither show nor promote it.
    write_old_layout_entry(tmp_path, "Imaginary",
                           lines=[{"start_ms": 1000, "end_ms": 2000,
                                   "text": "**** the made-up lanterns"}])
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path).status == STATUS_NOT_FOUND
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    assert not lyrics._cache_path(tmp_path, key).exists()


def test_an_old_layout_entry_with_nothing_to_sing_is_a_miss(tmp_path):
    write_old_layout_entry(tmp_path, "Imaginary",
                           lines=[{"start_ms": 1000, "end_ms": 2000, "text": "♪"}])
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path).status == STATUS_NOT_FOUND


def test_a_clean_edition_from_the_old_layout_still_plays_offline(tmp_path):
    # Version 12 had no field for the clean edit: it filed "Silver (Clean)" on
    # the album under the same key as the explicit track, the album and nothing
    # more. Offline, that entry is the clean edit's only lyrics.
    bleeped = [{"start_ms": 1000, "end_ms": 2000, "text": "**** the made-up silver line"}]
    key = write_old_layout_entry(tmp_path, "Imaginary", title="Silver (Clean)", lines=bleeped)
    assert key == "made up band\nsilver\nimaginary"
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res = run_fetch(offline, tmp_path, title="Silver (Clean)")
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == bleeped[0]["text"]
    # Bleeped text fits the clean edit, so it is filed under the clean edit's own
    # key, where the next lookup (offline too) finds it without asking anyone.
    clean_key = lyrics.cache_key("Silver (Clean)", "Made Up Band", "Imaginary", with_edition=True)
    stored = json.loads(lyrics._cache_path(tmp_path, clean_key).read_text(encoding="utf-8"))
    assert stored["v"] == lyrics.CACHE_VERSION and stored["status"] == STATUS_SYNCED
    again = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(again, tmp_path, title="Silver (Clean)").to_dict() == res.to_dict()
    assert again.requests == []


def test_an_old_layout_clean_entry_is_not_the_explicit_edition_s_lyrics(tmp_path):
    # The same old entry, asked for by the explicit track: bleeped words do not
    # fit it (see _fits_edition), so it is neither shown nor promoted.
    write_old_layout_entry(tmp_path, "Imaginary", title="Silver (Clean)",
                           lines=[{"start_ms": 1000, "end_ms": 2000,
                                   "text": "**** the made-up silver line"}])
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, title="Silver").status == STATUS_NOT_FOUND
    explicit_key = lyrics.cache_key("Silver", "Made Up Band", "Imaginary", with_edition=True)
    assert not lyrics._cache_path(tmp_path, explicit_key).exists()


def test_an_entry_this_version_wrote_is_not_read_through_the_old_layout(tmp_path):
    # A current entry names the album in a field of its own, so its key is
    # not the old layout's. Reading one from the old path would hand its lyrics
    # to another song whose old key happens to look the same.
    key = "made up band\nsilver\nimaginary"
    data = {"v": lyrics.CACHE_VERSION, "key": key, "saved_at": time.time(),
            "status": "synced", "duration_ms": 200000, "plain": None,
            "lines": [{"start_ms": 1000, "end_ms": 2000, "text": "another song's line"}]}
    lyrics._cache_path(tmp_path, key).write_text(json.dumps(data), encoding="utf-8")
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, title="Silver", duration_ms=200000).status \
        == STATUS_NOT_FOUND


# ------------------------------------------------------------------ chain

class FakeProvider:
    def __init__(self, name, result=None, fail=False):
        self.name, self.result, self.fail, self.calls = name, result, fail, 0

    async def fetch(self, query, client):
        self.calls += 1
        assert isinstance(query, lyrics.TrackQuery) and query.title == "Paper Lanterns"
        if self.fail:
            raise lyrics.LookupFailed("down")
        return self.result


def synced(source, word=False):
    line = {"start_ms": 0, "end_ms": 1000, "text": f"{source} made-up"}
    return lyrics.LyricsResult(STATUS_SYNCED, [line], None, word, source, 0.9)


def run_chain(providers, tmp_path):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                                      cache_dir=tmp_path, client=client, providers=providers)
    return asyncio.run(go())


class SlowProvider:
    """A provider whose request takes `wait` seconds, whatever its own timeouts say."""

    def __init__(self, name, wait, result=None):
        self.name, self.wait, self.result, self.calls = name, wait, result, 0

    async def fetch(self, query, client):
        self.calls += 1
        await asyncio.sleep(self.wait)
        return self.result


def test_the_chain_stops_at_its_overall_deadline(monkeypatch, tmp_path):
    monkeypatch.setattr(lyrics, "CHAIN_DEADLINE_S", 0.3)
    first, second, third = (SlowProvider(name, 0.2) for name in ("a", "b", "c"))
    started = time.monotonic()
    res = run_chain((first, second, third), tmp_path)
    elapsed = time.monotonic() - started
    assert res.status == STATUS_NOT_FOUND
    # Two requests fit in the budget, the third is never asked.
    assert first.calls == 1 and second.calls == 1 and third.calls == 0
    # The whole lookup is bounded by the deadline, not by three requests (the
    # margin is half the budget again, so a loaded machine cannot decide this).
    assert elapsed < 0.6
    # A lookup that ran out of time is not remembered as a miss.
    assert list(tmp_path.glob("*.json")) == []


class FakeClock:
    """A stand-in for the time module, so a test can spend the lookup's budget
    without waiting for it."""

    def __init__(self, start: float = 1_000_000.0) -> None:
        self.now = start

    def time(self) -> float:
        return self.now

    def monotonic(self) -> float:
        return self.now


class BudgetProvider:
    """A provider that spends a share of the lookup's budget, doing nothing else."""

    def __init__(self, name, clock, spend, result=None):
        self.name, self.clock, self.spend, self.result = name, clock, spend, result
        self.calls = 0

    async def fetch(self, query, client):
        self.calls += 1
        self.clock.now += self.spend
        return self.result


def test_no_provider_is_started_once_the_budget_is_spent(monkeypatch, tmp_path):
    # No real time at all: the clock says two requests left 1 ms of the 1 s
    # budget, which is not enough to start a third one.
    clock = FakeClock()
    monkeypatch.setattr(lyrics, "time", clock)
    monkeypatch.setattr(lyrics, "CHAIN_DEADLINE_S", 1.0)
    first, second = BudgetProvider("a", clock, 0.4995), BudgetProvider("b", clock, 0.4995)
    third = BudgetProvider("c", clock, 0.4995)
    res = run_chain((first, second, third), tmp_path)
    assert res.status == STATUS_NOT_FOUND
    assert (first.calls, second.calls, third.calls) == (1, 1, 0)
    assert list(tmp_path.glob("*.json")) == []  # out of time: not a miss


def test_a_find_before_the_deadline_is_still_used(monkeypatch, tmp_path):
    monkeypatch.setattr(lyrics, "CHAIN_DEADLINE_S", 0.4)
    found, never = SlowProvider("lrclib", 0, synced("lrclib")), SlowProvider("amll", 5)
    started = time.monotonic()
    res = run_chain((found, never), tmp_path)
    elapsed = time.monotonic() - started
    assert res.status == STATUS_SYNCED and res.source == "lrclib"
    assert never.calls == 1 and elapsed < 1.0


class SlowSearch:
    """LRCLIB that answers /api/get at once and never answers /api/search."""

    def __init__(self):
        self.paths: list[str] = []

    async def __call__(self, request):
        self.paths.append(request.url.path)
        if request.url.path.endswith("/api/get"):
            return httpx.Response(200, json=record())
        await asyncio.sleep(30)
        return httpx.Response(200, json=[])


def test_a_slow_search_keeps_the_answer_api_get_already_gave(monkeypatch, tmp_path):
    monkeypatch.setattr(lyrics, "CHAIN_DEADLINE_S", 0.3)
    fake = SlowSearch()

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                                      cache_dir=tmp_path, client=client,
                                      providers=[lyrics.LrclibProvider()])

    res = asyncio.run(go())
    # The search ran out of the lookup's time, but the answer /api/get gave is
    # in hand: it is used, instead of answering "not found".
    assert res.status == STATUS_SYNCED and res.source == "lrclib"
    assert res.lines[0]["text"] == "First made-up line"
    assert fake.paths == ["/api/get", "/api/search"]
    # Its search never finished, so the answer is not saved as final.
    assert list(tmp_path.glob("*.json")) == []


def test_a_track_change_still_cancels_the_lookup(tmp_path):
    async def go():
        started = asyncio.Event()

        class Hanging:
            async def __call__(self, request):
                started.set()
                await asyncio.sleep(30)
                return httpx.Response(200, json=record())

        async with httpx.AsyncClient(transport=httpx.MockTransport(Hanging())) as client:
            task = asyncio.create_task(
                fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                             cache_dir=tmp_path, client=client))
            await asyncio.wait_for(started.wait(), 5)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    asyncio.run(go())


def test_chain_prefers_word_synced_from_a_later_provider(tmp_path):
    a, b = FakeProvider("a", synced("a")), FakeProvider("b", synced("b", word=True))
    res = run_chain([a, b], tmp_path)
    assert res.source == "b" and res.word_synced


def test_chain_stops_at_word_synced(tmp_path):
    a, b = FakeProvider("a", synced("a", word=True)), FakeProvider("b", synced("b", word=True))
    assert run_chain([a, b], tmp_path).source == "a" and b.calls == 0


def test_chain_equal_rank_keeps_the_earlier_provider(tmp_path):
    a, b = FakeProvider("a", synced("a")), FakeProvider("b", synced("b"))
    assert run_chain([a, b], tmp_path).source == "a" and b.calls == 1


def bleeped(source, word=True):
    line = {"start_ms": 0, "end_ms": 1000, "text": "**** the made-up lanterns"}
    return lyrics.LyricsResult(STATUS_SYNCED, [line], None, word, source, 0.9)


def test_chain_skips_bleeped_word_sync_for_uncensored_word_sync(tmp_path):
    a, b = FakeProvider("a", bleeped("a")), FakeProvider("b", synced("b", word=True))
    res = run_chain([a, b], tmp_path)
    assert res.source == "b" and b.calls == 1


def test_chain_keeps_bleeped_word_sync_over_uncensored_line_sync(tmp_path):
    a, b = FakeProvider("a", bleeped("a")), FakeProvider("b", synced("b"))
    assert run_chain([a, b], tmp_path).source == "a"


def test_chain_keeps_bleeped_find_when_nothing_better(tmp_path):
    a, b = FakeProvider("a", bleeped("a")), FakeProvider("b")
    assert run_chain([a, b], tmp_path).source == "a"


def test_explicit_label_rejects_masked_word_timing_even_when_cached(tmp_path):
    a = FakeProvider("a", bleeped("a"))
    b = FakeProvider("b", synced("b"))
    album = "Imaginary [Explicit]"
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", album, with_edition=True)
    lyrics._cache_write(tmp_path, key, a.result, time.time(), 215000)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", album, 215000,
                                      cache_dir=tmp_path, client=client, providers=[a, b])

    assert asyncio.run(go()).source == "b"
    assert a.calls == b.calls == 1


def test_chain_clean_edit_stops_at_bleeped_word_sync(tmp_path):
    a, b = FakeProvider("a", bleeped("a")), FakeProvider("b", synced("b", word=True))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary (Clean)", 215000,
                                      cache_dir=tmp_path, client=client, providers=[a, b])
    assert asyncio.run(go()).source == "a" and b.calls == 0


@pytest.mark.parametrize("backing", [False, True])
def test_clean_edit_skips_partly_masked_explicit_word_timing(tmp_path, backing):
    mixed = bleeped("a")
    if backing:
        mixed.lines[0]["bg"] = {"text": "That fucking sundial"}
    else:
        mixed.lines[0]["text"] += " and that fucking sundial"
    a, b = FakeProvider("a", mixed), FakeProvider("b", bleeped("b", word=False))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary (Clean)", 215000,
                                      cache_dir=tmp_path, client=client, providers=[a, b])

    assert asyncio.run(go()).source == "b"
    assert b.calls == 1


def test_wrong_clean_edition_cannot_resurface_from_the_cache_offline(tmp_path):
    album = "Imaginary [Clean]"
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", album, with_edition=True)
    lyrics._cache_path(tmp_path, key).write_text(json.dumps({
        "v": 15, "key": key, "status": "plain", "plain": "Shit, the clock grew wings",
        "duration_ms": 215000, "saved_at": time.time(),
    }))
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album=album).status == STATUS_NOT_FOUND
    assert offline.requests


def test_chain_failed_provider_means_not_found_is_not_cached(tmp_path):
    res = run_chain([FakeProvider("a", fail=True), FakeProvider("b")], tmp_path)
    assert res.status == STATUS_NOT_FOUND and list(tmp_path.glob("*.json")) == []
    res = run_chain([FakeProvider("a", fail=True), FakeProvider("b", synced("b"))], tmp_path)
    assert res.source == "b"
    cached = run_chain([FakeProvider("x", fail=True)], tmp_path)  # served from the cache
    assert cached.source == "b"


def test_chain_crashing_provider_does_not_break_the_chain(tmp_path):
    class Boom(FakeProvider):
        async def fetch(self, query, client):
            raise RuntimeError("bug")
    res = run_chain([Boom("boom"), FakeProvider("b", synced("b"))], tmp_path)
    assert res.source == "b"


def test_word_data_reaches_the_protocol_message(tmp_path):
    from afterglow import protocol as P
    from afterglow.engine import _to_lyrics
    res = run_fetch(FakeLrclib(get=word_record()), tmp_path)
    msg = P.lyrics_msg(_to_lyrics("abc", res))
    assert msg["word_synced"] is True and msg["source"] == "lrclib"
    first = msg["lines"][0]
    assert first["sung_end_ms"] == 14500 and first["end_ms"] == 15000
    assert first["words"][1] == {"text": "drift", "start_ms": 12600, "end_ms": 13100}
    assert set(msg["lines"][2]) == {"start_ms", "end_ms", "text"}  # gap line unchanged
    assert msg == {**res.to_message("abc")}
    # line-only lines have no new keys; loading / not_found carry neither field
    line_only = P.lyrics_msg(_to_lyrics("abc", run_fetch(FakeLrclib(get=record()), tmp_path / "b")))
    assert line_only["word_synced"] is False
    assert all(set(l) == {"start_ms", "end_ms", "text"} for l in line_only["lines"])
    for status in ("loading", "not_found"):
        m = P.lyrics_msg(P.Lyrics("abc", status))
        assert "word_synced" not in m and "source" not in m
    plain = P.lyrics_msg(_to_lyrics("abc", lyrics.LyricsResult(STATUS_PLAIN, [], "x",
                                                               source="lrclib")))
    assert plain["source"] == "lrclib" and "word_synced" not in plain


def test_default_chain_is_amll_then_lrclib():
    assert [p.name for p in lyrics.DEFAULT_PROVIDERS] == ["amll", "lrclib"]
    assert [p.name for p in lyrics.default_providers("")] == ["amll", "lrclib"]


def test_sources_env_var_picks_and_orders_providers(monkeypatch):
    monkeypatch.setenv(lyrics.SOURCES_ENV, "lrclib")
    assert [p.name for p in lyrics.default_providers()] == ["lrclib"]
    monkeypatch.setenv(lyrics.SOURCES_ENV, " LRCLIB , amll,lrclib")
    assert [p.name for p in lyrics.default_providers()] == ["lrclib", "amll"]
    monkeypatch.setenv(lyrics.SOURCES_ENV, "amll")
    assert [p.name for p in lyrics.default_providers()] == ["amll"]
    monkeypatch.setenv(lyrics.SOURCES_ENV, "nonsense,,")  # nothing valid: the default chain
    assert [p.name for p in lyrics.default_providers()] == ["amll", "lrclib"]
    monkeypatch.delenv(lyrics.SOURCES_ENV)
    assert [p.name for p in lyrics.default_providers()] == ["amll", "lrclib"]
    # one object per provider, so the AMLL index stays in memory between songs
    assert lyrics.default_providers()[0] is lyrics.default_providers()[0]


# --------------------------------------------------------------- mock data

def test_mock_word_data_is_valid():
    """The mock's hand-written word times pass the real validator."""
    import importlib.util
    path = Path(__file__).resolve().parent.parent / "mock" / "feed.py"
    spec = importlib.util.spec_from_file_location("afterglow_mock_feed", path)
    feed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(feed)
    worded = []
    for track in feed.TRACKS:
        lines = feed.build_lines(track)
        has = [l for l in lines if "words" in l]
        worded.append(bool(has))
        for line in has:
            raw = [{"text": w["text"] + " ", "start_ms": w["start_ms"]} for w in line["words"]]
            again = lyrics._words_for_line(raw, line["text"], line["start_ms"], line["sung_end_ms"])
            assert again == [{k: w[k] for k in ("text", "start_ms", "end_ms")} for w in line["words"]], line["text"]
            assert all(isinstance(w["roman"], str) and w["roman"] for w in line["words"] if "roman" in w)
            assert line["start_ms"] <= line["sung_end_ms"] <= line["end_ms"]
        for line in lines:
            if line["text"]:
                assert ("words" in line) == bool(has), "a worded track has words on every line"
    assert worded.count(True) == 4 and worded.count(False) == 1


# ------------------------------------------- not_found cache and duration

def test_not_found_without_plausible_duration_is_not_cached(tmp_path):
    for dur in (None, 5000, 29999):
        fake = FakeLrclib(get=None, search=[])
        assert run_fetch(fake, tmp_path, duration_ms=dur).status == STATUS_NOT_FOUND
        assert list(tmp_path.glob("*.json")) == []
        n = len(fake.requests)
        run_fetch(fake, tmp_path, duration_ms=dur)
        assert len(fake.requests) == 2 * n  # looked up again


def test_cached_not_found_is_looked_up_again_for_another_duration(tmp_path):
    assert run_fetch(FakeLrclib(get=None, search=[]), tmp_path, duration_ms=100000).status == STATUS_NOT_FOUND
    same = FakeLrclib(get=record())
    assert run_fetch(same, tmp_path, duration_ms=101500).status == STATUS_NOT_FOUND
    assert same.requests == []  # within 2 s: served from cache
    other = FakeLrclib(get=record())
    assert run_fetch(other, tmp_path, duration_ms=215000).status == STATUS_SYNCED
    assert other.requests


def test_cached_not_found_is_looked_up_again_when_duration_arrives(tmp_path):
    assert run_fetch(FakeLrclib(get=None, search=[]), tmp_path, duration_ms=100000).status == STATUS_NOT_FOUND
    found = FakeLrclib(get=record())
    assert run_fetch(found, tmp_path, duration_ms=215000).status == STATUS_SYNCED


# ----------------------------------------------- whole words (LRCLIB paths)

def _texts(line):
    return [(w["text"], w["start_ms"], w["end_ms"]) for w in line["words"]]


def test_enhanced_lrc_syllables_merge_into_whole_words():
    lrc = "[00:10.00]<00:10.00>Hel<00:10.40>lo <00:11.00>there<00:12.00>\n[00:20.00]Next line\n"
    lines = lyrics.parse_enhanced_lrc(lrc, 30000)
    assert lines[0]["text"] == "Hello there"
    assert _texts(lines[0]) == [("Hello", 10000, 11000), ("there", 11000, 12000)]


def test_enhanced_lrc_token_with_two_words_is_split_by_letters():
    lrc = "[00:10.00]<00:10.00>run along <00:11.00>now<00:12.00>\n[00:20.00]Next line\n"
    lines = lyrics.parse_enhanced_lrc(lrc, 30000)
    assert _texts(lines[0]) == [("run", 10000, 10375), ("along", 10375, 11000), ("now", 11000, 12000)]


def test_lyricsfile_syllables_and_two_word_tokens():
    data = yaml.safe_dump({"lines": [{
        "text": "Hello run along", "start_ms": 1000, "end_ms": 5000,
        "words": [{"text": "Hel", "start_ms": 1000}, {"text": "lo ", "start_ms": 1500},
                  {"text": "run along", "start_ms": 2000}],
    }]})
    lines = lyrics.parse_lyricsfile(data, 10000)
    assert lines[0]["text"] == "Hello run along"
    words = lines[0]["words"]
    assert [w["text"] for w in words] == ["Hello", "run", "along"]
    assert words[0]["start_ms"] == 1000 and words[0]["end_ms"] == 2000
    assert words[1]["start_ms"] == 2000
    assert all(a["end_ms"] == b["start_ms"] for a, b in zip(words, words[1:]))


def test_whole_words_keep_punctuation_and_still_validate():
    lrc = "[00:10.00]<00:10.00>Well<00:10.50>, <00:11.00>go<00:12.00>\n[00:20.00]Next\n"
    lines = lyrics.parse_enhanced_lrc(lrc, 30000)
    assert [w["text"] for w in lines[0]["words"]] == ["Well,", "go"]
    # words that do not join back to the line text are still rejected
    assert lyrics._words_for_line([{"text": "other", "start_ms": 1}], "text", 0, 10) is None


# -------------------------------------------- completeness and outlier choice

def _make_lrc(starts_s, prefix="Verse line"):
    return "\n".join(
        f"[{int(s // 60):02d}:{s % 60:05.2f}]{prefix} {i + 1}"
        for i, s in enumerate(starts_s)
    ) + "\n"


def _make_word_lines(starts_s, prefix="Word line"):
    return [
        wline(f"{prefix} {i + 1}", int(s * 1000), int(s * 1000) + 2500,
              [int(s * 1000), int(s * 1000) + 900, int(s * 1000) + 1700])
        for i, s in enumerate(starts_s)
    ]


# Complete 215 s song: lines every 5 s from 9 s to 199 s (39 sung lines).
_COMPLETE_STARTS = [9.0 + 5.0 * i for i in range(39)]
# Incomplete (missing first verse): starts at 50.1 s, then same lines 54 s..199 s.
_LATE_STARTS = [50.1] + [9.0 + 5.0 * i for i in range(9, 39)]
# Incomplete (missing middle verse): 9 s..49 s, 55 s hole, then 104 s..199 s.
_HOLE_STARTS = [9.0 + 5.0 * i for i in range(9)] + [9.0 + 5.0 * i for i in range(19, 39)]
# Incomplete (stops early): only first 14 lines (9 s..74 s).
_SHORT_STARTS = [9.0 + 5.0 * i for i in range(14)]


def test_measure_completeness_metrics():
    empty = lyrics.measure_completeness([])
    assert empty == lyrics.SyncCompleteness(0, 0, 0, 0)
    gap_only = lyrics.measure_completeness([{"start_ms": 0, "end_ms": 5000, "text": ""}])
    assert gap_only == lyrics.SyncCompleteness(0, 0, 0, 0)

    comp_full = lyrics.measure_completeness(parse_lrc(_make_lrc(_COMPLETE_STARTS), 215000))
    assert comp_full.line_count == 39
    assert comp_full.first_start_ms == 9000
    assert comp_full.last_start_ms == 199000
    assert comp_full.max_gap_ms == 5000

    comp_late = lyrics.measure_completeness(parse_lrc(_make_lrc(_LATE_STARTS), 215000))
    assert comp_late.first_start_ms == 50100
    assert comp_late.last_start_ms == 199000
    assert comp_late.line_count == 31

    comp_hole = lyrics.measure_completeness(parse_lrc(_make_lrc(_HOLE_STARTS), 215000))
    assert comp_hole.first_start_ms == 9000
    assert comp_hole.last_start_ms == 199000
    assert comp_hole.max_gap_ms == 55_000

    comp_short = lyrics.measure_completeness(parse_lrc(_make_lrc(_SHORT_STARTS), 215000))
    assert comp_short.first_start_ms == 9000
    assert comp_short.last_start_ms == 74_000
    assert comp_short.line_count == 14

    # Gap lines (empty text) don't count as sung lines or shrink max_gap_ms;
    # word-synced and line-synced versions of the same timings agree.
    word_full = lyrics.measure_completeness(
        lyrics.parse_lyricsfile(lyricsfile(_make_word_lines(_COMPLETE_STARTS)), 215000))
    assert word_full == comp_full

    # Single leading / trailing credit lines separated by >= 15 s are ignored.
    with_credits = [0.0, 20.0, 25.0, 30.0, 180.0, 200.0]
    comp_credits = lyrics.measure_completeness(parse_lrc(_make_lrc(with_credits), 215000))
    assert comp_credits.line_count == 6
    assert comp_credits.first_start_ms == 20_000
    assert comp_credits.last_start_ms == 180_000
    assert comp_credits.max_gap_ms == 150_000

    # Two clustered leading lines (< 15 s apart) are not dropped as a credit line.
    two_intro = [0.0, 2.0, 20.0, 25.0]
    comp_two = lyrics.measure_completeness(parse_lrc(_make_lrc(two_intro), 30000))
    assert comp_two.first_start_ms == 0
    assert comp_two.max_gap_ms == 18_000


def test_incomplete_get_replaced_by_complete_search_hits(tmp_path):
    late_get = record(id=1, syncedLyrics=_make_lrc(_LATE_STARTS, "Late line"))
    complete_a = record(id=2, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    complete_b = record(id=3, syncedLyrics=_make_lrc([s + 0.2 for s in _COMPLETE_STARTS], "Other full"))
    # Include the /api/get record in /api/search too (LRCLIB search often repeats it).
    fake = FakeLrclib(get=late_get, search=[late_get, complete_a, complete_b])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED
    assert res.lines[0]["start_ms"] == 9000
    assert res.lines[0]["text"] == "Full line 1"
    # Reused the existing /api/search call; no second search request.
    assert fake.paths == ["/api/get", "/api/search"]


def test_incomplete_middle_hole_replaced_by_complete_search_hit(tmp_path):
    hole_get = record(id=1, syncedLyrics=_make_lrc(_HOLE_STARTS, "Hole line"))
    complete = record(id=2, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=hole_get, search=[hole_get, complete])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Full line 1"
    assert len([l for l in res.lines if l["text"]]) == 39


def test_incomplete_low_coverage_replaced_by_complete_search_hit(tmp_path):
    short_get = record(id=1, syncedLyrics=_make_lrc(_SHORT_STARTS, "Short line"))
    complete = record(id=2, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=short_get, search=[complete])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Full line 1"


def test_similar_candidates_keep_todays_choice(tmp_path):
    # /api/get starts at 9.2 s; /api/search has a slightly earlier 8.9 s hit with lower album match.
    get_rec = record(id=1, syncedLyrics=_make_lrc([s + 0.2 for s in _COMPLETE_STARTS], "Get line"))
    alt = record(id=2, albumName="Deluxe",
                 syncedLyrics=_make_lrc([s - 0.1 for s in _COMPLETE_STARTS], "Alt line"))
    fake = FakeLrclib(get=get_rec, search=[get_rec, alt])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Get line 1"


# The first line is 2.6 s late, the last 7.5 s early, and all lines are present.
_DRIFT_STARTS = [s + 2.6 - 10.1 * i / 38 for i, s in enumerate(_COMPLETE_STARTS)]


def _timing_record(record_id, starts, prefix="Tin kite"):
    return record(id=record_id, syncedLyrics=_make_lrc(starts, prefix))


def test_drifting_record_loses_to_agreeing_records(tmp_path):
    drifting = _timing_record(1, _DRIFT_STARTS)
    peers = [
        _timing_record(2, _COMPLETE_STARTS),
        _timing_record(3, [s + 0.2 for s in _COMPLETE_STARTS], "TIN, KITE!"),
        _timing_record(4, [s - 0.2 for s in _COMPLETE_STARTS]),
    ]
    res = run_fetch(FakeLrclib(get=drifting, search=peers), tmp_path)
    assert res.lines[0]["start_ms"] == 9000
    assert res.lines[-1]["start_ms"] == 199000


@pytest.mark.parametrize(("offset", "expected_start_ms"), [(0.3, 9300), (3.0, 9000)])
def test_constant_timing_offset(tmp_path, offset, expected_start_ms):
    shifted = _timing_record(1, [s + offset for s in _COMPLETE_STARTS])
    peers = [_timing_record(2, _COMPLETE_STARTS),
             _timing_record(3, [s + 0.1 for s in _COMPLETE_STARTS])]
    res = run_fetch(FakeLrclib(get=shifted, search=peers), tmp_path)
    assert res.lines[0]["start_ms"] == expected_start_ms


def test_two_disagreeing_records_keep_original_choice(tmp_path):
    drifting = _timing_record(1, _DRIFT_STARTS)
    good = _timing_record(2, _COMPLETE_STARTS)
    res = run_fetch(FakeLrclib(get=drifting, search=[drifting, good]), tmp_path)
    assert res.lines[0]["start_ms"] == 11600


def test_copies_of_one_drifting_upload_do_not_outvote_the_good_record(tmp_path):
    # The same drifting upload stored under two albums is one witness, not two.
    good = _timing_record(1, _COMPLETE_STARTS)
    copies = [record(id=2, albumName="Single", syncedLyrics=_make_lrc(_DRIFT_STARTS, "Tin kite")),
              record(id=3, albumName="Hits", syncedLyrics=_make_lrc(_DRIFT_STARTS, "Tin kite"))]
    res = run_fetch(FakeLrclib(get=good, search=copies), tmp_path)
    assert res.lines[0]["start_ms"] == 9000
    assert res.lines[-1]["start_ms"] == 199000


def test_copies_of_one_drifting_upload_do_not_beat_word_sync(tmp_path):
    good = word_record(id=1, lines=_make_word_lines(_COMPLETE_STARTS, "Tin kite"))
    copies = [record(id=2, albumName="Single", syncedLyrics=_make_lrc(_DRIFT_STARTS, "Tin kite")),
              record(id=3, albumName="Hits", syncedLyrics=_make_lrc(_DRIFT_STARTS, "Tin kite"))]
    res = run_fetch(FakeLrclib(get=good, search=copies), tmp_path)
    assert res.word_synced
    assert res.lines[0]["start_ms"] == 9000


def test_drifting_word_sync_loses_to_agreeing_line_sync(tmp_path):
    drifting = word_record(id=1, lines=_make_word_lines(_DRIFT_STARTS, "Tin kite"))
    peers = [_timing_record(2, _COMPLETE_STARTS),
             _timing_record(3, [s + 0.2 for s in _COMPLETE_STARTS])]
    res = run_fetch(FakeLrclib(get=drifting, search=peers), tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert res.lines[0]["start_ms"] == 9000


@pytest.mark.parametrize("drifts", [False, True])
def test_timing_alignment_with_extra_and_missing_lines(tmp_path, drifts):
    starts = _DRIFT_STARTS if drifts else _COMPLETE_STARTS
    lrc = _make_lrc(starts, "TIN, KITE!").splitlines()
    lrc.insert(1, "[00:13.00]Hey, little spool")
    lrc.insert(5, "[00:31.00]Oh, paper tail")
    del lrc[10]
    variant = record(id=1, syncedLyrics="\n".join(lrc))
    peers = [_timing_record(2, _COMPLETE_STARTS),
             _timing_record(3, [s + 0.2 for s in _COMPLETE_STARTS])]
    res = run_fetch(FakeLrclib(get=variant, search=peers), tmp_path)
    assert ("Hey, little spool" in [line["text"] for line in res.lines]) is not drifts


def test_incomplete_word_synced_loses_to_complete_line_synced(tmp_path):
    incomplete_word = word_record(id=10, lines=_make_word_lines(_LATE_STARTS, "Late word"))
    complete_line = record(id=11, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=complete_line, search=[incomplete_word, complete_line])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert res.lines[0]["text"] == "Full line 1"


def test_complete_word_synced_still_beats_complete_line_synced(tmp_path):
    complete_word = word_record(id=10, lines=_make_word_lines(_COMPLETE_STARTS, "Full word"))
    complete_line = record(id=11, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=complete_line, search=[complete_line, complete_word])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced
    assert res.lines[0]["text"] == "Full word 1"


def test_long_instrumental_intro_agreed_by_all_candidates_is_kept(tmp_path):
    intro_starts = [48.0 + 5.0 * i for i in range(32)]
    get_rec = record(id=1, syncedLyrics=_make_lrc(intro_starts, "Intro line"))
    alt_rec = record(id=2, albumName="Other",
                     syncedLyrics=_make_lrc([s + 0.4 for s in intro_starts], "Alt intro"))
    fake = FakeLrclib(get=get_rec, search=[get_rec, alt_rec])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Intro line 1"
    assert res.lines[0]["start_ms"] == 48000


def test_single_late_candidate_is_kept(tmp_path):
    late_only = record(id=1, syncedLyrics=_make_lrc(_LATE_STARTS, "Only line"))
    res = run_fetch(FakeLrclib(get=late_only, search=[]), tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "Only line 1"
    assert res.lines[0]["start_ms"] == 50100


def test_coarse_word_synced_beats_finely_split_lrc(tmp_path):
    coarse_starts = [9.0 + 9.0 * i for i in range(21)]   # 9 s..189 s (9 s per line)
    fine_starts = [9.0 + 3.0 * i for i in range(62)]     # 9 s..192 s (3 s per line)
    coarse_word = word_record(id=10, lines=_make_word_lines(coarse_starts, "Coarse word"))
    fine_line = record(id=11, syncedLyrics=_make_lrc(fine_starts, "Fine line"))
    fake = FakeLrclib(get=fine_line, search=[fine_line, coarse_word])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced
    assert res.lines[0]["text"] == "Coarse word 1"


def test_coarse_get_beats_finely_split_search_hit(tmp_path):
    coarse_starts = [9.0 + 9.0 * i for i in range(21)]   # 9 s..189 s
    fine_starts = [9.0 + 3.0 * i for i in range(62)]     # 9 s..192 s
    coarse_get = record(id=1, syncedLyrics=_make_lrc(coarse_starts, "Coarse get"))
    fine_alt = record(id=2, albumName="Other Edition",
                      syncedLyrics=_make_lrc(fine_starts, "Fine search"))
    fake = FakeLrclib(get=coarse_get, search=[coarse_get, fine_alt])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Coarse get 1"


def test_unknown_wanted_duration_keeps_studio_over_extended_mix(tmp_path):
    studio_starts = [9.0 + 5.0 * i for i in range(39)]    # 9 s..199 s
    extended_starts = [9.0 + 5.0 * i for i in range(63)]  # 9 s..319 s
    studio = record(id=1, duration=210, syncedLyrics=_make_lrc(studio_starts, "Studio line"))
    extended = record(id=2, trackName="Paper Lanterns (Extended Mix)", duration=330,
                      syncedLyrics=_make_lrc(extended_starts, "Extended line"))
    fake = FakeLrclib(get=studio, search=[studio, extended])
    res = run_fetch(fake, tmp_path, duration_ms=None)
    assert res.lines[0]["text"] == "Studio line 1"
    assert res.lines[-1]["end_ms"] == 210_000


def test_unknown_wanted_duration_skips_filtering_when_durations_disagree(tmp_path):
    studio_late = record(id=1, duration=210, syncedLyrics=_make_lrc(_LATE_STARTS, "Late studio"))
    studio_full = record(id=2, duration=210, albumName="Deluxe",
                         syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full studio"))
    extended = record(id=3, trackName="Paper Lanterns (Extended Mix)", duration=330,
                      syncedLyrics=_make_lrc([9.0 + 5.0 * i for i in range(63)], "Extended line"))
    # Durations disagree -> completeness filtering skipped, studio /api/get kept.
    fake = FakeLrclib(get=studio_late, search=[studio_late, studio_full, extended])
    res = run_fetch(fake, tmp_path, duration_ms=None)
    assert res.lines[0]["text"] == "Late studio 1"

    # When candidates agree on 210 s, completeness filtering still runs even with no wanted duration.
    fake_agree = FakeLrclib(get=studio_late, search=[studio_late, studio_full])
    res_agree = run_fetch(fake_agree, tmp_path / "agree", duration_ms=None)
    assert res_agree.lines[0]["text"] == "Full studio 1"


def test_incomplete_word_synced_get_replaced_by_complete_search_hit(tmp_path):
    incomplete_word = word_record(id=10, lines=_make_word_lines(_LATE_STARTS, "Late word"))
    complete_line = record(id=11, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=incomplete_word, search=[incomplete_word, complete_line])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and not res.word_synced
    assert res.lines[0]["text"] == "Full line 1"
    assert fake.paths == ["/api/get", "/api/search"]


def test_complete_word_synced_get_stays_chosen_after_search(tmp_path):
    complete_word = word_record(id=10, lines=_make_word_lines(_COMPLETE_STARTS, "Full word"))
    complete_line = record(id=11, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    fake = FakeLrclib(get=complete_word, search=[complete_word, complete_line])
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced
    assert res.lines[0]["text"] == "Full word 1"
    assert fake.paths == ["/api/get", "/api/search"]


def test_word_synced_get_with_failed_search_is_still_cached(tmp_path):
    class FlakySearch(FakeLrclib):
        def __call__(self, request):
            if request.url.path.endswith("/api/search"):
                self.requests.append(request)
                raise httpx.ConnectError("offline")
            return super().__call__(request)
    fake = FlakySearch(get=word_record())
    res = run_fetch(fake, tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced
    assert fake.paths == ["/api/get", "/api/search"]
    # The word-synced answer was already final before the completeness check
    # existed, so a failed search must not stop it from being cached.
    assert len(list(tmp_path.glob("*.json"))) == 1


def test_placeholder_lines_do_not_count_as_lyrics():
    # A 40 s instrumental bridge left empty in one record and filled with
    # placeholder lines in another: both are equally complete.
    starts = [9.0 + 5.0 * i for i in range(10)] + [99.0 + 5.0 * i for i in range(10)]
    plain = lyrics.measure_completeness(parse_lrc(_make_lrc(starts), 160000))
    filled_lines = parse_lrc(_make_lrc(starts), 160000)
    for i, t in enumerate(range(59, 99, 8)):
        text = ["♪", "...", "(Instrumental)", "[Guitar solo]", "♪ ♪"][i % 5]
        filled_lines.append({"start_ms": t * 1000, "end_ms": t * 1000 + 4000, "text": text})
    filled = lyrics.measure_completeness(filled_lines)
    assert filled.max_gap_ms == plain.max_gap_ms == 45_000
    assert filled.line_count == plain.line_count == 20
    # Real lyrics in brackets that are part of a line still count.
    assert lyrics._is_sung_text("(oh) the lights go down")
    assert not lyrics._is_sung_text("(Instrumental)")
    assert not lyrics._is_sung_text("♪")


def test_leading_credit_line_does_not_flag_real_start_as_late(tmp_path):
    real_starts = [20.0 + 5.0 * i for i in range(36)]  # 20 s..195 s
    credit_lrc = "[00:00.00]Made Up Band - Paper Lanterns\n" + _make_lrc(real_starts, "Credit line")
    plain_lrc = _make_lrc(real_starts, "Clean line")

    # Higher-scoring record starts directly at 20 s: not flagged as late.
    fake_a = FakeLrclib(get=record(id=1, syncedLyrics=plain_lrc),
                        search=[record(id=1, syncedLyrics=plain_lrc),
                                record(id=2, albumName="Other", syncedLyrics=credit_lrc)])
    res_a = run_fetch(fake_a, tmp_path / "a")
    assert res_a.lines[0]["text"] == "Clean line 1"

    # Higher-scoring record has the 0:00 credit line (with >15 s gap): not flagged as a gap outlier.
    real_starts_22 = [22.0 + 5.0 * i for i in range(36)]
    credit_22 = "[00:00.00]Made Up Band - Paper Lanterns\n" + _make_lrc(real_starts_22, "Credit 22")
    plain_22 = _make_lrc(real_starts_22, "Clean 22")
    fake_b = FakeLrclib(get=record(id=3, syncedLyrics=credit_22),
                        search=[record(id=3, syncedLyrics=credit_22),
                                record(id=4, albumName="Other", syncedLyrics=plain_22)])
    res_b = run_fetch(fake_b, tmp_path / "b")
    assert res_b.lines[0]["text"] == "Credit 22 1"  # the "Made Up Band - Paper Lanterns" line is gone


def test_trailing_credit_line_does_not_flag_other_record_as_early_end(tmp_path):
    real_starts = [9.0 + 5.0 * i for i in range(38)]  # 9 s..194 s
    trailing_lrc = _make_lrc(real_starts, "Trailing line") + "[03:32.00]Synced by Someone\n"
    clean_lrc = _make_lrc(real_starts, "Clean line")
    fake = FakeLrclib(get=record(id=1, syncedLyrics=clean_lrc),
                      search=[record(id=1, syncedLyrics=clean_lrc),
                              record(id=2, albumName="Other", syncedLyrics=trailing_lrc)])
    res = run_fetch(fake, tmp_path)
    assert res.lines[0]["text"] == "Clean line 1"


def test_cache_version_bump_relooks_up_v3_incomplete_entry(tmp_path):
    # Pre-fix v3 entry holding an incomplete record (starts at 50.1 s).
    write_v1_entry(tmp_path, v=3, source="lrclib", word_synced=False,
                   lines=parse_lrc(_make_lrc(_LATE_STARTS, "Stale line"), 215000))
    # Offline: still falls back to the cached v3 entry without overwriting it.
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    res_off = run_fetch(offline, tmp_path, album="")
    assert res_off.lines[0]["text"] == "Stale line 1"

    # Online: re-looked up once and upgraded to the complete search result at CACHE_VERSION.
    late_get = record(id=1, syncedLyrics=_make_lrc(_LATE_STARTS, "Stale line"))
    complete = record(id=2, syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Fresh full"))
    fake = FakeLrclib(get=late_get, search=[late_get, complete])
    res = run_fetch(fake, tmp_path, album="")
    assert res.lines[0]["text"] == "Fresh full 1" and fake.requests
    (path,) = tmp_path.glob("*.json")
    assert json.loads(path.read_text(encoding="utf-8"))["v"] == lyrics.CACHE_VERSION

    # Next lookup offline uses the new cached entry without network requests.
    res_cached = run_fetch(offline, tmp_path, album="")
    assert res_cached.lines[0]["text"] == "Fresh full 1"


def test_cache_version_bump_rechecks_v4_timing(tmp_path):
    drifting = _timing_record(1, _DRIFT_STARTS)
    write_v1_entry(tmp_path, v=4, source="lrclib", word_synced=False,
                   lines=parse_lrc(drifting["syncedLyrics"], 215000))
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(offline, tmp_path, album="").lines[0]["start_ms"] == 11600
    assert offline.requests
    (path,) = tmp_path.glob("*.json")
    assert json.loads(path.read_text(encoding="utf-8"))["v"] == 4

    peers = [_timing_record(2, _COMPLETE_STARTS),
             _timing_record(3, [s + 0.2 for s in _COMPLETE_STARTS])]
    assert run_fetch(FakeLrclib(get=drifting, search=peers), tmp_path, album="").lines[0]["start_ms"] == 9000
    assert json.loads(path.read_text(encoding="utf-8"))["v"] == lyrics.CACHE_VERSION

    next_lookup = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert run_fetch(next_lookup, tmp_path, album="").lines[0]["start_ms"] == 9000
    assert next_lookup.requests == []



# ------------------------------------------------- single-file timing checks

def _sung(*starts, text="Made-up line"):
    return [{"start_ms": s, "end_ms": s + 1000, "text": f"{text} {i}"} for i, s in enumerate(starts)]


def test_timing_problem_accepts_ordinary_lyrics():
    lines = _sung(*range(12_000, 200_000, 3_500))
    assert lyrics.timing_problem(lines, 215_000) is None
    assert lyrics.timing_problem(lines, None) is None
    assert lyrics.timing_problem([], 215_000) is None


def test_timing_problem_line_after_the_song_ends():
    assert lyrics.timing_problem(_sung(10_000, 20_000, 221_000), 215_000)
    # a few seconds over is tolerated (rounding, fade-outs)
    assert lyrics.timing_problem(_sung(10_000, 20_000, 219_000), 215_000) is None
    # without the song's length there is nothing to check against
    assert lyrics.timing_problem(_sung(10_000, 20_000, 400_000), None) is None


def test_timing_problem_all_lines_at_one_time_or_crammed():
    assert lyrics.timing_problem(_sung(0, 0, 0, 0, 0), 215_000) == "lines are crammed together"
    # a translation or backing line stamped just after its original: not crammed
    offset_pairs = [line for s in range(10_000, 60_000, 5_000) for line in _sung(s, s + 10)]
    assert lyrics.timing_problem(offset_pairs, 120_000) is None
    # credit lines bunched at 0:00 before ordinary lyrics: not crammed
    credits = _sung(0, 0, 0, 0) + _sung(*range(12_000, 200_000, 4_000))
    assert lyrics.timing_problem(credits, 215_000) is None
    # most of the file in one bunch, a few lines spread out: crammed
    assert lyrics.timing_problem(_sung(*range(0, 1_200, 100), 30_000, 60_000), 215_000)
    assert lyrics.timing_problem(_sung(*range(0, 1_000, 100)), None) == "lines are crammed together"
    # a translation under each original (same start) counts once: not crammed
    pairs = [line for s in range(10_000, 60_000, 4_000) for line in _sung(s, s)]
    assert lyrics.timing_problem(pairs, 215_000) is None
    # one quick back-to-back pair among normal lines is fine
    assert lyrics.timing_problem(_sung(10_000, 10_150, 14_000, 18_000, 22_000), 215_000) is None


def test_timing_problem_squeezed_into_a_small_part_of_the_song():
    squeezed = _sung(*range(5_000, 30_000, 2_500))  # 10 lines inside 25 s of a 215 s song
    assert lyrics.timing_problem(squeezed, 215_000)
    # a 7-minute track with one real 45 s verse keeps it
    assert lyrics.timing_problem(_sung(*range(60_000, 105_000, 4_000)), 420_000) is None
    # a short song or few lines: no judgement
    assert lyrics.timing_problem(squeezed, 60_000) is None
    assert lyrics.timing_problem(_sung(5_000, 8_000, 11_000), 215_000) is None


def test_timing_problem_ignores_placeholder_lines():
    lines = _sung(10_000, 40_000, 80_000) + [{"start_ms": 300_000, "end_ms": 301_000, "text": "♪"}]
    assert lyrics.timing_problem(lines, 215_000) is None


CRAMMED_LRC = "".join(f"[00:{10 + i // 10:02d}.{(i % 10) * 10:02d}]Crammed made-up line {i}\n" for i in range(12))
PAST_END_LRC = "[00:10.00]Early made-up line\n[00:20.00]Middle made-up line\n[04:00.00]Too late made-up line\n"


@pytest.mark.parametrize("lrc", [CRAMMED_LRC, PAST_END_LRC])
def test_single_record_with_broken_timing_falls_back_to_plain(tmp_path, lrc):
    res = run_fetch(FakeLrclib(get=record(syncedLyrics=lrc)), tmp_path)
    assert res.status == STATUS_PLAIN
    assert res.plain == "First made-up line\nSecond made-up line"


def test_broken_timing_without_plain_lyrics_is_not_used(tmp_path):
    res = run_fetch(FakeLrclib(get=record(syncedLyrics=CRAMMED_LRC, plainLyrics=None)), tmp_path)
    assert res.status == STATUS_NOT_FOUND


def test_broken_word_file_falls_back_to_the_records_line_timing(tmp_path):
    late = WORD_LINES + [wline("Too late made up", 250_000, 252_000, [250_000, 250_500, 251_000, 251_500])]
    res = run_fetch(FakeLrclib(get=word_record(late)), tmp_path)
    assert res.status == STATUS_SYNCED and res.word_synced is False
    assert res.lines[0]["text"] == "First made-up line"


def test_many_copies_of_one_short_upload_do_not_outvote_a_complete_one(tmp_path):
    # LRCLIB lists one upload under many albums: the copies are one witness.
    short = _make_lrc(_SHORT_STARTS, "Short line")
    copies = [record(id=10 + i, albumName="Imaginary" if i == 0 else f"Made-up compilation {i}",
                     syncedLyrics=short) for i in range(6)]
    complete = record(id=2, albumName="Made-up compilation 9", syncedLyrics=_make_lrc(_COMPLETE_STARTS, "Full line"))
    res = run_fetch(FakeLrclib(get=copies[0], search=copies + [complete]), tmp_path)
    assert res.status == STATUS_SYNCED
    assert res.lines[0]["text"] == "Full line 1"
    assert lyrics.measure_completeness(res.lines).last_start_ms == 199_000


def test_copies_of_one_upload_alone_are_still_used(tmp_path):
    short = _make_lrc(_SHORT_STARTS, "Short line")
    copies = [record(id=10 + i, albumName=f"Made-up compilation {i}", syncedLyrics=short) for i in range(3)]
    res = run_fetch(FakeLrclib(get=copies[0], search=copies), tmp_path)
    assert res.status == STATUS_SYNCED and res.lines[0]["text"] == "Short line 1"


# --- clean (censored) vs explicit editions ---------------------------------

def _lrc(*lines):
    return "\n".join(f"[00:{10 + i * 10:02d}.00]{t}" for i, t in enumerate(lines))


_EXPLICIT = _lrc("made-up damn line one", "made-up shoot line two", "made-up line three")
_CLEANED = _lrc("made-up d*** line one", "made-up s**t line two", "made-up line three")


def _pair():
    return [record(id=1, syncedLyrics=_CLEANED, plainLyrics=None),
            record(id=2, syncedLyrics=_EXPLICIT, plainLyrics=None)]


def _pick(recs, **kw):
    q = lyrics.TrackQuery(kw.get("title", "Paper Lanterns"), "Made Up Band",
                          kw.get("album", "Imaginary"), 215_000)
    best, _ = lyrics._pick_best(recs, q)
    return best


def test_explicit_track_gets_uncensored_lyrics_either_order():
    for recs in (_pair(), _pair()[::-1]):
        assert "d***" not in _pick(recs).lines[0]["text"]


@pytest.mark.parametrize("other", [
    {"trackName": "Paper Lanterns II"},
    {"trackName": "Paper Lanterns (Live)"},
    {"artistName": "Made Up Band Tribute"},
])
def test_explicit_words_cannot_promote_a_different_recording(other):
    title = "Paper Lanterns [Explicit]"
    exact = record(trackName=title, syncedLyrics=_lrc("Clockwork nonsense"))
    near = record(id=2, syncedLyrics=_lrc("Clockwork bullshit"), **other)
    for pair in ([near, exact], [exact, near]):
        assert _pick(pair, title=title).lines[0]["text"] == "Clockwork nonsense"


def test_clean_track_gets_censored_lyrics():
    for recs in (_pair(), _pair()[::-1]):
        assert "d***" in _pick(recs, title="Paper Lanterns (Clean)").lines[0]["text"]
        assert "d***" in _pick(recs, album="Imaginary (Clean Version)").lines[0]["text"]


def test_clean_edit_uses_the_same_records_clean_line_timing():
    rec = word_record([wline("Shit the clock", 1000, 2200, [1000, 1400, 1700])],
                      syncedLyrics=_lrc("S*** the clock"))
    assert _pick([rec]).word_synced
    clean = _pick([rec], title="Paper Lanterns [Clean]")
    assert not clean.word_synced and clean.lines[0]["text"] == "S*** the clock"


def test_clean_edit_prefers_a_miss_to_an_explicit_file():
    rec = record(syncedLyrics=_lrc("Clockwork bullshit"), plainLyrics="Clockwork bullshit")
    assert _pick([rec], title="Paper Lanterns [Clean]") is None
    assert _pick([rec], title="Paper Lanterns [Explicit]").status == STATUS_SYNCED
    assert _pick([rec], album="Clean").status == STATUS_SYNCED


def test_only_censored_file_is_still_used():
    assert "d***" in _pick(_pair()[:1]).lines[0]["text"]


def test_only_uncensored_file_used_for_clean_track():
    assert "damn" in _pick(_pair()[1:], title="Paper Lanterns (Clean)").lines[0]["text"]


def test_a_song_or_album_named_clean_is_not_the_clean_edit():
    for query in (lyrics.TrackQuery("Clean", "Made Up Band"),
                  lyrics.TrackQuery("Clean Slate", "Made Up Band"),
                  lyrics.TrackQuery("Paper Lanterns", "Made Up Band", "Clean")):
        assert not lyrics.wants_clean(query)
    for title in ("Paper Lanterns (Clean)", "Paper Lanterns [Clean]",
                  "Paper Lanterns - Clean", "Paper Lanterns - Clean Version",
                  "Paper Lanterns - 2011 Clean Version", "Paper Lanterns (Clean Album)"):
        assert lyrics.wants_clean(lyrics.TrackQuery(title, "Made Up Band")), title
    assert lyrics.wants_clean(lyrics.TrackQuery("Paper Lanterns", "Made Up Band",
                                               "Imaginary (Clean Version)"))


def test_an_ordinary_subtitle_is_not_an_edition_note():
    # After a dash the note has to be about the clean edit itself: a song whose
    # subtitle happens to end in the word is the ordinary file.
    for title in ("Paper Lanterns - Keep It Clean", "Paper Lanterns - Clean Slate",
                  "Paper Lanterns - Clean Hands"):
        assert not lyrics.wants_clean(lyrics.TrackQuery(title, "Made Up Band")), title


def test_a_song_named_clean_gets_the_uncensored_lyrics():
    for title in ("Clean", "Clean Slate"):
        recs = [record(id=1, trackName=title, syncedLyrics=_CLEANED, plainLyrics=None),
                record(id=2, trackName=title, syncedLyrics=_EXPLICIT, plainLyrics=None)]
        assert "d***" not in _pick(recs, title=title).lines[0]["text"], title
    # The clean edit, marked in brackets after the same word, still gets the bleeped file.
    recs = [record(id=1, trackName="Clean (Clean)", syncedLyrics=_CLEANED, plainLyrics=None),
            record(id=2, trackName="Clean (Clean)", syncedLyrics=_EXPLICIT, plainLyrics=None)]
    assert "d***" in _pick(recs, title="Clean (Clean)").lines[0]["text"]


def test_clean_and_explicit_editions_of_one_album_keep_their_own_lyrics(tmp_path):
    clean = FakeLrclib(get=record(syncedLyrics=_CLEANED, plainLyrics=None))
    explicit = FakeLrclib(get=record(syncedLyrics=_EXPLICIT, plainLyrics=None))
    assert "d***" in run_fetch(clean, tmp_path, title="Paper Lanterns (Clean)").lines[0]["text"]
    # Same song, album and duration: the explicit edition must not reuse the clean file.
    assert "d***" not in run_fetch(explicit, tmp_path, title="Paper Lanterns").lines[0]["text"]
    offline = FakeLrclib(fail=httpx.ConnectError("offline"))
    assert "d***" in run_fetch(offline, tmp_path, title="Paper Lanterns (Clean)").lines[0]["text"]
    assert "d***" not in run_fetch(offline, tmp_path, title="Paper Lanterns").lines[0]["text"]
    assert offline.requests == []


def test_censored_plain_loses_to_uncensored_plain_even_if_better_kind():
    recs = [record(id=1, syncedLyrics=_CLEANED, plainLyrics=None),
            record(id=2, syncedLyrics=None, plainLyrics="made-up damn line\nmade-up line")]
    assert _pick(recs).status == lyrics.STATUS_PLAIN


def test_is_censored_text():
    for t in ("f***", "s**t", "sh*t", "n****", "what the ****", "a [censored] word", "(beep) off"):
        assert lyrics.is_censored_text(t), t
    for t in ("plain words", "2 * 3 = 6", "unclean hands", "*sigh*", "oh *laughs* yeah",
              "*laughs*", "*oh* yeah", "*ah*", "*uh*", "*hm*", "*ow*", "He said *no*"):
        assert not lyrics.is_censored_text(t), t
    assert not lyrics.wants_clean(lyrics.TrackQuery("Unclean Heart", "x"))


def test_dash_masked_words_count_as_censored():
    for t in ("call me a b- and a d-", "you b—\nmade-up n– line", "S- that, F-!",
              "a b-” and a s-’ too"):
        assert lyrics.is_censored_text(t), t
    for t in ("I- I don't know", "a- a- and then", "made-up b- line only once",
              "well-made up-front lines", "made-up line - with a dash", "x-ray and t-shirt",
              "o- oh no", "re-run the made-up song", "w- w- what", "I said d- don't",
              "t- tell me, then s- so it goes"):
        assert not lyrics.is_censored_text(t), t


def test_explicit_track_skips_dash_masked_file():
    cleaned = _lrc("made-up b- line one", "made-up s- line two", "made-up line three")
    for recs in ([record(id=1, syncedLyrics=cleaned, plainLyrics=None),
                  record(id=2, syncedLyrics=_EXPLICIT, plainLyrics=None)],):
        for order in (recs, recs[::-1]):
            assert "b-" not in _pick(order).lines[0]["text"]


def test_censorship_detection_ignores_translation_and_roman():
    res = lyrics.LyricsResult(
        STATUS_SYNCED,
        [{"start_ms": 1000, "end_ms": 4000, "text": "clean original line",
          "translation": "made-up f*** translation", "roman": "s**t roman"}],
        word_synced=False, source="amll",
    )
    assert not lyrics.is_censored_text(lyrics._result_text(res))

    censored = lyrics.LyricsResult(
        STATUS_SYNCED,
        [{"start_ms": 1000, "end_ms": 4000, "text": "made-up d*** line",
          "translation": "ordinary translation", "roman": "ordinary roman"}],
        word_synced=False, source="amll",
    )
    assert lyrics.is_censored_text(lyrics._result_text(censored))


def test_cache_preserves_translations_and_re_fetches_older_version(tmp_path):
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    path = lyrics._cache_path(tmp_path, key)
    # v7 entry (before translations): treated as stale so it re-fetches once.
    path.write_text(json.dumps({
        "v": 7, "key": key, "saved_at": time.time(), "status": "synced",
        "lines": [{"start_ms": 1000, "end_ms": 5000, "text": "Old cached line"}],
        "plain": None, "word_synced": False, "source": "lrclib", "score": 0.9,
    }), encoding="utf-8")

    class FakeExtraProvider:
        name = "amll"
        calls = 0

        async def fetch(self, query, client):
            self.calls += 1
            return lyrics.LyricsResult(
                STATUS_SYNCED,
                [{"start_ms": 1000, "end_ms": 5000, "text": "Kaze",
                  "translation": "Wind", "roman": "kaze"}],
                word_synced=False, source="amll", score=1.0,
                translation_lang="en", roman_lang="ja-Latn",
            )

    prov = FakeExtraProvider()

    async def go():
        return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                                  cache_dir=tmp_path, providers=[prov])

    res = asyncio.run(go())
    assert prov.calls == 1
    assert res.translation_lang == "en" and res.roman_lang == "ja-Latn"
    assert res.lines[0]["translation"] == "Wind" and res.lines[0]["roman"] == "kaze"
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["v"] == lyrics.CACHE_VERSION
    # Second fetch hits the current cache directly without calling the provider again.
    res2 = asyncio.run(go())
    assert prov.calls == 1
    assert res2 == res


def test_http_clients_share_one_tls_context(monkeypatch, tmp_path):
    """Loading the certificate store costs about a quarter second of CPU, so it is
    done once: every lyrics lookup (one per new song) reuses the same context,
    which still verifies certificates and host names."""
    import ssl

    ctx = lyrics.shared_ssl_context()
    assert isinstance(ctx, ssl.SSLContext)
    assert lyrics.shared_ssl_context() is ctx
    assert ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname

    seen = []
    real_client = httpx.AsyncClient

    def spy(*args, **kwargs):
        seen.append(kwargs.get("verify"))
        return real_client(*args, transport=httpx.MockTransport(lambda req: httpx.Response(404)),
                           **{k: v for k, v in kwargs.items() if k != "transport"})

    monkeypatch.setattr(lyrics.httpx, "AsyncClient", spy)

    async def go():
        for title in ("Folded Sky", "Paper Boats"):
            await lyrics.fetch_lyrics(title, "Nobody", providers=[], cache_dir=tmp_path)

    asyncio.run(go())
    assert seen and all(v is ctx for v in seen)


def test_censored_word_file_gives_way_to_uncensored_lrc_text():
    # LRCLIB can serve a word-synced clean edit with an uncensored LRC text (made-up lyrics).
    masked = [wline("Lanterns b- on silver water", 12000, 14500, [12030, 12600, 13100, 13300, 13900]),
              wline("Hold the d- flame", 15000, 16200, [15000, 15400, 15700, 15900]),
              wline("Morning finds us", 24000, 26000, [24000, 24500, 25100])]
    lrc = _lrc("Lanterns drift on silver water", "Hold the dang flame", "Morning finds us")
    rec = word_record(masked, syncedLyrics=lrc)
    best = _pick([rec])
    assert "b-" not in lyrics._result_text(best) and "dang" in lyrics._result_text(best)
    clean = _pick([rec], title="Paper Lanterns (Clean)")
    assert "b-" in lyrics._result_text(clean)
    # Both censored: the word file is still used.
    both = word_record(masked, syncedLyrics=_lrc("Lanterns b- on water", "Hold the d- flame", "x"))
    assert lyrics._result_text(_pick([both])).startswith("Lanterns b-")


def test_censored_word_file_kept_when_the_uncensored_text_has_no_usable_timing():
    masked = [wline("Lanterns b- on silver water", 12000, 14500, [12030, 12600, 13100, 13300, 13900]),
              wline("Hold the d- flame", 15000, 16200, [15000, 15400, 15700, 15900]),
              wline("Morning finds us", 24000, 26000, [24000, 24500, 25100])]
    # Uncensored LRC whose lines all start long after the song ends: unusable timing.
    late = "\n".join(f"[09:{i:02d}.00]{t}" for i, t in enumerate(
        ("Lanterns drift on silver water", "Hold the dang flame", "Morning finds us")))
    best = _pick([word_record(masked, syncedLyrics=late, plainLyrics=None)])
    assert best.status == lyrics.STATUS_SYNCED and "b-" in lyrics._result_text(best)


def test_cached_positive_match_is_rechecked_for_a_different_duration(tmp_path):
    short = FakeLrclib(get=record(syncedLyrics="[00:01.00]Silver light"))
    long = FakeLrclib(get=record(duration=240, syncedLyrics="[00:04.00]Silver light moves"))
    assert run_fetch(short, tmp_path).lines[0]["text"] == "Silver light"
    result = run_fetch(long, tmp_path, duration_ms=240_000)
    assert result.lines[0]["text"] == "Silver light moves"


def test_checking_kpoe_does_not_downgrade_cached_word_timing(tmp_path):
    lower = FakeProvider("kpoe", synced("kpoe"))
    original = FakeProvider("lrclib", synced("lrclib", word=True))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            args = ("Paper Lanterns", "Made Up Band", "Imaginary", 215_000)
            await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[original])
            for _ in range(2):
                result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                            providers=[lower], lyrics_kpoe=True)
                assert result.source == "lrclib" and result.word_synced

    asyncio.run(go())
    assert lower.calls == 1


@pytest.mark.parametrize("source", ["kpoe", "netease"])
def test_optional_provider_is_retried_after_failure_with_cached_fallback(tmp_path, source):
    optional = FakeProvider(source, synced(source, word=True), fail=True)
    fallback = FakeProvider("lrclib", synced("lrclib", word=True))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            args = ("Paper Lanterns", "Made Up Band", "Imaginary", 215_000)
            options = {"lyrics_kpoe": source == "kpoe", "lyrics_netease": source == "netease"}
            initial = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                        providers=[optional, fallback], **options)
            assert initial.source == "lrclib"
            optional.fail = False
            upgraded = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                         providers=[optional, fallback], **options)
            assert upgraded.source == source

    asyncio.run(go())


def test_cached_match_from_unknown_duration_is_rechecked_when_duration_arrives(tmp_path):
    short = FakeLrclib(get=record(syncedLyrics="[00:01.00]Thin silver light"))
    long = FakeLrclib(get=record(duration=240, syncedLyrics="[00:04.00]Shadows drift"))
    assert run_fetch(short, tmp_path, duration_ms=None).lines[0]["text"] == "Thin silver light"
    result = run_fetch(long, tmp_path, duration_ms=240_000)
    assert result.lines[0]["text"] == "Shadows drift"


def test_provider_recheck_keeps_the_cached_match_duration(tmp_path):
    saved = FakeProvider("lrclib", synced("lrclib", word=True))
    kpoe = FakeProvider("kpoe", synced("kpoe"))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            args = ("Paper Lanterns", "Made Up Band", "Imaginary")
            await fetch_lyrics(*args, 215_000, cache_dir=tmp_path, client=client, providers=[saved])
            result = await fetch_lyrics(*args, 215_000, cache_dir=tmp_path, client=client,
                                        providers=[kpoe], lyrics_kpoe=True)
            assert result.source == "lrclib"
            result = await fetch_lyrics(*args, 240_000, cache_dir=tmp_path, client=client,
                                        providers=[kpoe], lyrics_kpoe=True)
            assert result.source == "kpoe"

    asyncio.run(go())


def test_pre_fix_cache_check_does_not_hide_a_provider_word_upgrade(tmp_path):
    key = lyrics.cache_key("Paper Lanterns", "Made Up Band", "Imaginary", with_edition=True)
    file = lyrics._cache_path(tmp_path, key)
    old = synced("lrclib", word=True)
    file.write_text(json.dumps({"v": 10, "key": key, "kpoe_checked": True, **old.to_dict()}),
                    encoding="utf-8")
    kpoe = FakeProvider("kpoe", synced("kpoe", word=True))

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(FakeLrclib())) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215_000,
                                      cache_dir=tmp_path, client=client,
                                      providers=[kpoe], lyrics_kpoe=True)

    assert asyncio.run(go()).source == "kpoe"


# ------------------------------------------------------------ credit lines

@pytest.mark.parametrize("text", [
    "Writers：Alice Made-Up/Bob Example",
    "writer: Alice Made-Up",
    "Songwriters: Dee/Eve",
    "Composer/Arranger: Fay",
    "  producer: Gus  ",
    "Mixed by: Hal",
    "EXECUTIVE PRODUCER: Ida",
    "Mastering engineer: Jo",
    "Recorded by: Kit",
    "Label: Loom Records",
    "Vocals: Lena",
    "Samples: Old Made-Up Song (1968) - Alice Example",
    "Interpolation: A Made-Up Hook (1997) - The Choir",
    "Contains samples of: Another Made-Up Title",
    "作词 : Dee",
    "作曲：Eve",
    "制作人: Fay",
    "演唱：Gus",
    "词：Hal",
    "曲：Ida",
])
def test_credit_line_detector_knows_the_labels(text):
    assert lyrics._is_credit_line(text)


@pytest.mark.parametrize("text", [
    "Baby: don't go",
    "Love me: tonight",
    "Lanterns glow",
    "Made Up Band - Paper Lanterns",
    "Writer of my dreams",
    "Musical: the made-up show",
    "Writer's block: again",
    "We at war",
])
def test_credit_line_detector_leaves_sung_lines_alone(text):
    assert not lyrics._is_credit_line(text)


@pytest.mark.parametrize("text", [
    "Old Made-Up Song（1968）—Alice Example",
    "Another Made-Up Title (1970) - Bob Example",
    "Third Made-Up Title (1997)-The Made-Up Choir",
])
def test_sample_citation_is_a_year_a_dash_and_a_name(text):
    assert lyrics._is_sample_citation(text)


@pytest.mark.parametrize("text", [
    "A made-up line (worth singing) - twice",
    "Lanterns (drift away) - for good",
    "Paper lanterns drift",
])
def test_sample_citation_leaves_ordinary_lines_alone(text):
    assert not lyrics._is_sample_citation(text)


def _synced_with(*texts, word=False):
    lines = [{"start_ms": idx * 5_000, "end_ms": idx * 5_000 + 4_000, "text": text}
             for idx, text in enumerate(texts)]
    return lyrics.LyricsResult(STATUS_SYNCED, lines, None, word, "a", 0.9)


def test_chain_drops_credits_at_both_ends_and_keeps_the_words(tmp_path):
    sung = {
        "start_ms": 20_000, "end_ms": 24_000, "sung_end_ms": 23_500,
        "text": "Paper lanterns drift",
        "words": [
            {"text": "Paper ", "start_ms": 20_000, "end_ms": 21_000},
            {"text": "lanterns drift", "start_ms": 21_500, "end_ms": 23_500},
        ],
    }
    result = lyrics.LyricsResult(STATUS_SYNCED, [
        {"start_ms": 0, "end_ms": 1_000, "text": "Writers：Alice Made-Up/Bob Example"},
        {"start_ms": 1_000, "end_ms": 2_000, "text": "Producer: Carol"},
        sung,
        {"start_ms": 200_000, "end_ms": 202_000, "text": "Mixed by: Eve"},
    ], None, True, "a", 0.9)
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert res.source == "a" and res.word_synced
    assert res.lines == [sung]  # timing, words and sung_end_ms untouched


def test_chain_keeps_credit_lines_in_the_middle(tmp_path):
    lines = [{"start_ms": idx * 1_000, "end_ms": idx * 1_000 + 900, "text": f"Made-up line {idx}"}
             for idx in range(25)]
    lines[0]["text"] = "Lyricist: Alice"
    lines[12]["text"] = "Producer: Middle"  # 12th of 25: neither edge window
    lines[24]["text"] = "Mastered by: Bob"
    res = run_chain([FakeProvider("a", lyrics.LyricsResult(STATUS_SYNCED, lines, None, False, "a", 0.9))],
                    tmp_path)
    texts = [line["text"] for line in res.lines]
    assert texts[0] == "Made-up line 1" and texts[-1] == "Made-up line 23"
    assert "Producer: Middle" in texts and len(texts) == 23


def test_chain_drops_credits_from_a_plain_result(tmp_path):
    plain = "Samples: Old Made-Up Song (1968) - Alice Example\nAnother (1970) - Bob Example\nPaper lanterns drift"
    result = lyrics.LyricsResult(STATUS_PLAIN, [], plain, source="a")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert res.status == STATUS_PLAIN and res.plain == "Paper lanterns drift"


def test_chain_keeps_a_result_that_is_only_credits(tmp_path):
    result = _synced_with("Lyricist: Alice", "Composer: Bob")
    res = run_chain([FakeProvider("a", result)], tmp_path / "synced")
    assert [line["text"] for line in res.lines] == ["Lyricist: Alice", "Composer: Bob"]
    plain = lyrics.LyricsResult(STATUS_PLAIN, [], "Lyricist: Alice\nComposer: Bob", source="a")
    assert run_chain([FakeProvider("b", plain)], tmp_path / "plain").plain == (
        "Lyricist: Alice\nComposer: Bob")


def test_chain_drops_a_sample_block_that_continues_without_a_label(tmp_path):
    result = _synced_with(
        "Samples：Old Made-Up Song（1968）—Alice Example",
        "（Don't Worry）Another Made-Up Title, With Commas（1970）—Bob Example",
        "Third Made-Up Title（1997）—The Made-Up Choir",
        "We at war",
    )
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["We at war"]


def test_chain_keeps_a_sample_citation_without_a_credit_line_before_it(tmp_path):
    result = _synced_with("Made-Up Title (1970) - Someone", "We at war")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["Made-Up Title (1970) - Someone", "We at war"]


@pytest.mark.parametrize("text", [
    "OP: Loom Publishing",
    "SP: Made-Up Songs Ltd",
    "A&R: Alice",
    "Vocal producer: Bob",
    "Vocal arrangement: Carol",
    "Background vocals: Dee",
    "Backing vocals: Eve",
    "Guitars: Fay",
    "Bass: Gus",
    "Drums: Hal",
    "Keys: Ida",
    "Keyboards: Jo",
    "Piano: Kit",
    "Strings: Loom Quartet",
    "Synth: Lena",
    "Saxophone: Max",
    "Trumpet: Ned",
    "Horns: The Made-Up Section",
    "Programming: Ola",
    "Mixing: Pip",
    "Mastering: Quinn",
    "Recording: Rae",
    "Studio: Loom Rooms",
    "Assistant engineer: Sam",
    "Artwork: Tess",
    "Cover art: Ula",
    "发行：Loom Records",
    "企划：Vic",
    "和音：Wes",
    "配唱：Xan",
    "弦乐：Loom Strings",
    "键盘：Yuki",
    "录音室：Loom Rooms",
    "混音师：Zed",
    "母带工程师：Ash",
    "出品人：Bo",
    "版权：Loom Music",
    "人声：Alice Made-Up",
    "混音助理：Bob Example",
    "混音工程师：CAROL EXAMPLE",
    "人声录音师：Dee",
    "母带后期：Eve",
    "Mix assistant: Fay",
    "Mix engineer: Gus",
    "Assistant mixing engineer: Hal",
    "Vocal engineer: Ida",
    "Additional vocals: Jo",
])
def test_more_credit_labels(text):
    assert lyrics._is_credit_line(text)


@pytest.mark.parametrize("text", [
    "op: I keep the door open",  # lowercase op is not the Korean publisher line
    "sp: nothing but a whisper",
    "Guitars in the hall",
    "The bass: it hums",
    "My keys: left at the door",
    "A&R of my heart",
    "The studio walls: closing in",
    "Mixed feelings: again",
    "我想你：每一天",
])
def test_credit_detector_leaves_similar_sung_lines_alone(text):
    assert not lyrics._is_credit_line(text)


@pytest.mark.parametrize("text", [
    "纯音乐，请欣赏",
    "纯音乐,请欣赏",
    "此歌曲为没有填词的纯音乐，请您欣赏",
    "未经许可，不得翻唱或使用",
    "未经著作权人许可",
    "本歌词享有本翻译作品的著作权",
    "网易云音乐",
    "QQ音乐",
    "酷狗音乐",
    "Lyrics provided by Loom",
    "lyrics powered by Loom",
    "LRC by Someone",
    "LRC maker: Someone",
    "歌词贡献者：Alice",
    "翻译贡献者：Bob",
])
def test_service_lines(text):
    assert lyrics._is_service_line(text)


@pytest.mark.parametrize("text", [
    "We bring the copyright to the floor",
    "Stamped with a copyright",
    "Pure music, made up",
])
def test_service_detector_leaves_sung_lines_alone(text):
    assert not lyrics._is_service_line(text)


@pytest.mark.parametrize("text", [
    "© 2020 Loom Records",
    "℗ 2020 Loom Records",
    "(c) 2020 Loom Records",
    "(P) 2020 Loom Records",
    "Copyright 2020 Loom Records",
])
def test_copyright_lines(text):
    assert lyrics._is_copyright_line(text)


@pytest.mark.parametrize("text", ["All rights of the © kind", "Stamped with a copyright"])
def test_copyright_detector_leaves_sung_lines_alone(text):
    assert not lyrics._is_copyright_line(text)


def test_title_line_is_the_songs_own_artist_and_title():
    query = lyrics.TrackQuery("Paper Lanterns", "Made Up Band")
    assert lyrics._is_title_line("Made Up Band - Paper Lanterns", query)
    assert lyrics._is_title_line("PAPER LANTERNS – made up band", query)
    assert lyrics._is_title_line("  Made Up Band—Paper Lanterns ", query)
    assert lyrics._is_title_line("Made Up Band-Paper Lanterns", query)
    assert lyrics._is_title_line("Made-Up Band - Paper Lanterns",
                                 lyrics.TrackQuery("Paper Lanterns", "Made-Up Band"))
    assert not lyrics._is_title_line("Paper Lanterns", query)  # the title alone is too risky
    assert not lyrics._is_title_line("Made Up Band - Some Other Song", query)
    assert not lyrics._is_title_line("We at war", query)


def test_section_headers_are_never_junk():
    assert not lyrics._is_credit_line("[Chorus]")
    assert not lyrics._is_service_line("(Instrumental)")
    assert not lyrics._is_copyright_line("[Bridge]")
    assert not lyrics._is_sample_citation("[Guitar solo]")


def test_chain_drops_service_and_copyright_lines_at_the_edges(tmp_path):
    result = _synced_with("© 2020 Loom Records", "Paper lanterns drift", "网易云音乐",
                          "未经许可，不得翻唱或使用")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["Paper lanterns drift"]


def test_chain_keeps_a_service_line_in_the_middle(tmp_path):
    lines = [{"start_ms": idx * 1_000, "end_ms": idx * 1_000 + 900, "text": f"Made-up line {idx}"}
             for idx in range(25)]
    lines[12]["text"] = "网易云音乐"
    res = run_chain([FakeProvider("a", lyrics.LyricsResult(STATUS_SYNCED, lines, None, False, "a", 0.9))],
                    tmp_path)
    assert "网易云音乐" in [line["text"] for line in res.lines]


def test_chain_keeps_a_pure_music_placeholder_that_is_all_there_is(tmp_path):
    result = _synced_with("纯音乐，请欣赏")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["纯音乐，请欣赏"]


def test_chain_drops_the_artist_title_line_at_the_start(tmp_path):
    result = _synced_with("Made Up Band - Paper Lanterns", "Paper lanterns drift")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["Paper lanterns drift"]


def test_chain_keeps_section_headers(tmp_path):
    result = _synced_with("[Chorus]", "(Instrumental)", "Paper lanterns drift")
    res = run_chain([FakeProvider("a", result)], tmp_path)
    assert [line["text"] for line in res.lines] == ["[Chorus]", "(Instrumental)", "Paper lanterns drift"]


def test_chain_drops_a_credit_block_longer_than_the_edge_window(tmp_path):
    credits = [f"{label}：Made-Up Person {n}" for n, label in enumerate(
        ["作词", "作曲", "制作人", "人声", "编曲", "吉他", "贝斯", "鼓", "录音师",
         "混音工程师", "混音助理", "母带工程师"])]
    sung = [f"Made-up line {n}" for n in range(30)]
    res = run_chain([FakeProvider("a", _synced_with(*credits, *sung, *credits))], tmp_path)
    assert [line["text"] for line in res.lines] == sung


def test_chain_window_does_not_grow_past_a_sung_line(tmp_path):
    texts = [f"Made-up line {n}" for n in range(30)]
    texts[11] = "Producer: Middle"  # past the window, after sung lines
    res = run_chain([FakeProvider("a", _synced_with(*texts))], tmp_path)
    assert "Producer: Middle" in [line["text"] for line in res.lines]
