"""Tests for the AMLL TTML DB provider (afterglow.lyrics_amll). All HTTP is
faked and every lyric and song is made up."""
from __future__ import annotations

import asyncio
import json
import os
import time

import httpx
import pytest

from afterglow import lyrics
from afterglow import lyrics_amll as amll
from afterglow.lyrics import STATUS_NOT_FOUND, STATUS_SYNCED, LookupFailed, TrackQuery, fetch_lyrics
from afterglow.lyrics_amll import AmllProvider, match_index, parse_index, parse_ttml, read_ttml


@pytest.fixture(autouse=True)
def default_chain(monkeypatch):
    monkeypatch.delenv(lyrics.SOURCES_ENV, raising=False)


# ------------------------------------------------------------------- TTML

HEAD = ('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" '
        'xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:amll="http://www.example.com/ns/amll">'
        '<head><metadata><ttm:agent type="person" xml:id="v1"/><ttm:agent type="person" xml:id="v2"/>'
        '</metadata></head>')


def ttml(body, dur="03:35.000", head=HEAD):
    return f'{head}<body dur="{dur}"><div begin="00:01.000" end="03:30.000">{body}</div></body></tt>'


WORD_BODY = (
    # syllables "Pa"+"per" and "lan"+"terns" merge; translation / roman / background spans are ignored
    '<p begin="00:12.000" end="00:15.000" ttm:agent="v1">'
    '<span begin="00:12.000" end="00:12.300">Pa</span><span begin="00:12.300" end="00:12.600">per</span> '
    '<span begin="00:12.600" end="00:13.200">lan</span><span begin="00:13.200" end="00:14.000">terns</span> '
    '<span ttm:role="x-bg"><span begin="00:14.000" end="00:14.400">(ooh)</span></span> '
    '<span begin="00:14.400" end="00:14.800">glow</span>'
    '<span ttm:role="x-translation" xml:lang="xx">made-up translation</span>'
    '<span ttm:role="x-roman">made-up roman</span></p>'
    # a duet singer's line is an ordinary line
    '<p begin="00:16.000" end="00:19.000" ttm:agent="v2">'
    '<span begin="00:16.000" end="00:17.000">Second</span> <span begin="00:17.000" end="00:18.500">line</span></p>'
    # a long silence follows (22 s -> a gap line), then the last line
    '<p begin="00:41.000" end="00:44.000" ttm:agent="v1">'
    '<span begin="00:41.000" end="00:42.500">Last</span> <span begin="00:42.500" end="00:44.000">line</span></p>'
)


def test_parse_ttml_words_syllables_and_ignored_layers():
    lines = parse_ttml(ttml(WORD_BODY))
    assert [l["text"] for l in lines] == ["Paper lanterns glow", "Second line", "", "Last line", ""]
    first = lines[0]
    assert first["start_ms"] == 12000 and first["end_ms"] == 16000  # end_ms: the next line's start
    assert first["sung_end_ms"] == 14800
    assert first["words"] == [
        {"text": "Paper", "start_ms": 12000, "end_ms": 12600},
        {"text": "lanterns", "start_ms": 12600, "end_ms": 14400},   # a word ends where the next starts
        {"text": "glow", "start_ms": 14400, "end_ms": 14800},
    ]
    second = lines[1]
    assert second["end_ms"] == 19500 and second["sung_end_ms"] == 18500  # the gap line starts 1 s after the sung end
    for a, b in zip(lines, lines[1:]):
        assert a["end_ms"] == b["start_ms"]
    gap = lines[2]
    assert gap == {"start_ms": 19500, "end_ms": 41000, "text": ""}
    assert lines[3]["words"][-1]["end_ms"] == 44000 and lines[3]["sung_end_ms"] == 44000
    # a long outro (44 s sung end, 215 s song) gets a trailing gap line; the file's dur ends it
    assert lines[4] == {"start_ms": 45000, "end_ms": 215000, "text": ""}


def test_parse_ttml_uses_the_given_duration_for_the_last_line():
    assert parse_ttml(ttml(WORD_BODY), 230000)[-1]["end_ms"] == 230000


def test_parse_ttml_no_trailing_gap_when_the_song_ends_soon_after_the_last_line():
    lines = parse_ttml(ttml(WORD_BODY, dur="00:46.000"))
    assert lines[-1]["text"] == "Last line" and lines[-1]["end_ms"] == 46000


def test_parse_ttml_unprefixed_elements_and_bare_attributes():
    # Many real files put <div xmlns=""> inside the namespaced <tt>: elements then have no namespace.
    body = ('<p begin="1.5" end="3.5s" agent="v1"><span begin="1.5" end="2.5">Hello</span> '
            '<span begin="2.5" end="3.5">there</span></p>')
    doc = ('<tt xmlns="http://www.w3.org/ns/ttml"><head/><body dur="10.0"><div xmlns="">'
           + body + '</div></body></tt>')
    lines = parse_ttml(doc)
    assert lines[0]["text"] == "Hello there" and lines[0]["words"][1]["start_ms"] == 2500
    assert lines[-1]["end_ms"] == 10000


def test_parse_ttml_line_timed_file_has_no_words_and_no_word_fields():
    doc = ttml('<p begin="00:05.000" end="00:08.000">First made-up line</p>'
               '<p begin="00:09.000" end="00:12.000">Second made-up line</p>')
    lines = parse_ttml(doc)
    assert [l["text"] for l in lines] == ["First made-up line", "Second made-up line", ""]  # trailing gap
    assert all(set(l) == {"start_ms", "end_ms", "text"} for l in lines)
    assert lines[0]["end_ms"] == 9000


def test_parse_ttml_mixed_lines_keep_timing_when_words_are_unusable():
    body = ('<p begin="00:05.000" end="00:08.000"><span begin="00:05.000" end="00:06.000">Good</span> '
            '<span begin="00:06.000" end="00:07.000">words</span></p>'
            # second word starts before the first: out of order, words are dropped for this line only
            '<p begin="00:09.000" end="00:12.000"><span begin="00:11.000" end="00:12.000">late</span> '
            '<span begin="00:09.000" end="00:10.000">early</span></p>')
    lines = parse_ttml(ttml(body))
    assert "words" in lines[0] and "words" not in lines[1]
    assert lines[1]["text"] == "late early" and lines[1]["sung_end_ms"] == 12000


def test_parse_ttml_times():
    t = amll._time_ms
    assert t("00:12.345") == 12345 and t("1:02.5") == 62500 and t("01:02:03.250") == 3723250
    assert t("12") == 12000 and t("12.5s") == 12500 and t("1500ms") == 1500 and t("2.5s") == 2500
    assert t("") is None and t(None) is None and t("abc") is None and t("1:2:3:4") is None


@pytest.mark.parametrize("bad", [
    "", "   ", "not xml", "<tt><body>", "<tt xmlns='x'><body dur='1:00'/></tt>",  # no lines
    '<!DOCTYPE tt [<!ENTITY a "aaaa">]><tt><body><p begin="1" end="2">&a;</p></body></tt>',
    b"\xff\xfe\x00bad", None,
])
def test_parse_ttml_garbage_returns_none(bad):
    assert parse_ttml(bad) is None
    assert read_ttml(bad) is None


def test_parse_ttml_huge_file_is_refused():
    assert read_ttml(b"<tt>" + b" " * (amll.MAX_TTML_BYTES + 1) + b"</tt>") is None


def test_read_ttml_reports_the_stated_duration():
    assert read_ttml(ttml(WORD_BODY, dur="3:35.500")).duration_ms == 215500
    assert read_ttml(ttml(WORD_BODY, dur="")).duration_ms is None


# ------------------------------------------------------------------ index

def index_row(file, title, artists, album="", **ids):
    meta = [["musicName", title if isinstance(title, list) else [title]],
            ["artists", artists if isinstance(artists, list) else [artists]]]
    if album:
        meta.append(["album", [album]])
    meta += [[k, [v]] for k, v in ids.items()]
    return json.dumps({"metadata": meta, "rawLyricFile": file}, ensure_ascii=False)


INDEX = "\n".join([
    index_row("100-1-aaaa0001.ttml", "Paper Lanterns", "Made Up Band", "Imaginary", ncmMusicId="1"),
    index_row("200-1-aaaa0002.ttml", "Paper Lanterns", "Made Up Band", "Imaginary", ncmMusicId="1"),  # newer copy
    index_row("300-1-aaaa0003.ttml", "Other Song", "Somebody Else", ncmMusicId="2"),
    index_row("400-1-aaaa0004.ttml", ["Hymn", "Made-Up Hymn (feat. Guest)"], ["First Singer", "Second Singer"]),
    index_row("500-1-aaaa0005.ttml", "Paper Planes", "Another Band"),
    "not json", "{}", '{"metadata": 5, "rawLyricFile": "x.ttml"}',
    index_row("../evil.ttml", "Paper Lanterns", "Made Up Band"),
    index_row("600-1-aaaa0006.txt", "Paper Lanterns", "Made Up Band"),
    json.dumps({"metadata": [["musicName", ["No Artist"]]], "rawLyricFile": "700-1-aaaa0007.ttml"}),
]).encode("utf-8")


def test_parse_index_keeps_good_rows_only():
    entries = parse_index(INDEX)
    assert [e.file for e in entries] == ["100-1-aaaa0001.ttml", "200-1-aaaa0002.ttml", "300-1-aaaa0003.ttml",
                                        "400-1-aaaa0004.ttml", "500-1-aaaa0005.ttml"]
    assert entries[3].titles == ("Hymn", "Made-Up Hymn (feat. Guest)")
    assert entries[3].artists == ("First Singer", "Second Singer")
    assert parse_index(b"") == [] and parse_index("garbage\n\n") == []


def test_match_index_finds_the_song_newest_copy_first():
    entries = parse_index(INDEX)
    found = match_index(entries, TrackQuery("Paper Lanterns", "Made Up Band", "Imaginary", 215000))
    assert [c.entry.file for c in found][:2] == ["200-1-aaaa0002.ttml", "100-1-aaaa0001.ttml"]
    assert len(found) <= amll.MAX_CANDIDATES and "300-1-aaaa0003.ttml" not in [c.entry.file for c in found]
    assert found[0].score >= lyrics.MATCH_THRESHOLD


def test_match_index_noise_featured_artists_and_aliases():
    entries = parse_index(INDEX)
    found = match_index(entries, TrackQuery("Paper Lanterns (feat. Guest) - Remastered 2011", "Made Up Band"))
    assert found and found[0].entry.file.startswith("200")
    found = match_index(entries, TrackQuery("Made-Up Hymn", "Second Singer"))  # one of the listed artists
    assert [c.entry.file for c in found] == ["400-1-aaaa0004.ttml"]
    found = match_index(entries, TrackQuery("hymn", "first singer, second singer"))
    assert [c.entry.file for c in found] == ["400-1-aaaa0004.ttml"]


def test_match_index_rejects_other_songs_and_artists():
    entries = parse_index(INDEX)
    assert match_index(entries, TrackQuery("Paper Lanterns", "Completely Different Artist")) == []
    assert match_index(entries, TrackQuery("Nothing Alike", "Made Up Band")) == []
    assert match_index(entries, TrackQuery("", "Made Up Band")) == []


# --------------------------------------------------------------- provider

SONG = TrackQuery("Paper Lanterns", "Made Up Band", "Imaginary", 215000)


class FakeGithub:
    """httpx.MockTransport handler: the index and TTML files under raw URLs."""

    def __init__(self, files=None, index=INDEX, index_status=200, fail_files=None):
        self.files = files if files is not None else {
            "200-1-aaaa0002.ttml": ttml(WORD_BODY).encode(),
            "100-1-aaaa0001.ttml": ttml(WORD_BODY).encode(),
        }
        self.index, self.index_status, self.fail_files = index, index_status, fail_files
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path.endswith("raw-lyrics-index.jsonl"):
            return httpx.Response(self.index_status, content=self.index)
        if self.fail_files is not None:
            if isinstance(self.fail_files, Exception):
                raise self.fail_files
            return httpx.Response(self.fail_files, text="boom")
        name = path.rsplit("/", 1)[-1]
        if name in self.files:
            return httpx.Response(200, content=self.files[name])
        return httpx.Response(404)

    @property
    def paths(self):
        return [r.url.path.rsplit("/", 1)[-1] for r in self.requests]


def make(fake, tmp_path, **kw):
    return AmllProvider(tmp_path / "amll", transport=httpx.MockTransport(fake), **kw)


def run(coro_fn):
    return asyncio.run(coro_fn())


def fetch_once(provider, fake, query=SONG):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            return await provider.fetch(query, client)
    return run(go)


def test_cold_cache_skips_amll_and_downloads_in_the_background(tmp_path):
    fake = FakeGithub()
    provider = make(fake, tmp_path)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            with pytest.raises(LookupFailed):  # skipped for this song, and quickly
                await provider.fetch(SONG, client)
            assert fake.paths == []            # the lookup itself made no request
            assert await provider.warm(5)      # the background download finishes
            assert fake.paths == ["raw-lyrics-index.jsonl"]
            res = await provider.fetch(SONG, client)
            return res
    res = run(go)
    assert res.status == STATUS_SYNCED and res.word_synced and res.source == "amll"
    assert (tmp_path / "amll" / "raw-lyrics-index.jsonl").read_bytes() == INDEX
    assert fake.paths == ["raw-lyrics-index.jsonl", "200-1-aaaa0002.ttml"]  # only the chosen TTML


def test_index_on_disk_is_used_without_downloading(tmp_path):
    (tmp_path / "amll").mkdir()
    (tmp_path / "amll" / "raw-lyrics-index.jsonl").write_bytes(INDEX)
    fake = FakeGithub()
    res = fetch_once(make(fake, tmp_path), fake)
    assert res.word_synced and "raw-lyrics-index.jsonl" not in fake.paths


def test_stale_index_is_used_and_refreshed_in_the_background(tmp_path):
    old = INDEX.replace(b"Paper Lanterns", b"Old Name")
    path = tmp_path / "amll" / "raw-lyrics-index.jsonl"
    path.parent.mkdir()
    path.write_bytes(old)
    week_ago = time.time() - 8 * 24 * 3600
    os.utime(path, (week_ago, week_ago))
    fake = FakeGithub()
    provider = make(fake, tmp_path)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            first = await provider.fetch(SONG, client)    # stale index: no match, and starts a refresh
            await provider.warm(5)
            second = await provider.fetch(SONG, client)   # the refreshed index matches
            return first, second
    first, second = run(go)
    assert first is None and second is not None and second.word_synced
    assert fake.paths.count("raw-lyrics-index.jsonl") == 1
    assert path.read_bytes() == INDEX and time.time() - path.stat().st_mtime < 60


def test_fresh_index_is_not_downloaded_again(tmp_path):
    fake = FakeGithub()
    provider = make(fake, tmp_path)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            await provider.warm(5)
            for _ in range(3):
                await provider.fetch(SONG, client)
    run(go)
    assert fake.paths.count("raw-lyrics-index.jsonl") == 1


def test_failed_index_download_is_not_retried_at_once_and_never_breaks_the_chain(tmp_path):
    fake = FakeGithub(index_status=500)
    provider = make(fake, tmp_path)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            assert not await provider.warm(5)
            for _ in range(3):
                with pytest.raises(LookupFailed):
                    await provider.fetch(SONG, client)
            await asyncio.sleep(0.05)
    run(go)
    assert fake.paths.count("raw-lyrics-index.jsonl") == 1
    assert not (tmp_path / "amll" / "raw-lyrics-index.jsonl").exists()


def test_bad_index_is_not_cached(tmp_path):
    fake = FakeGithub(index=b"<html>rate limited</html>")
    provider = make(fake, tmp_path)
    assert not run(lambda: provider.warm(5))
    assert not (tmp_path / "amll" / "raw-lyrics-index.jsonl").exists()


def test_duration_is_checked_against_the_ttml_file(tmp_path):
    fake = FakeGithub()
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    assert fetch_once(provider, fake, TrackQuery("Paper Lanterns", "Made Up Band", "", 215000 + 1900)).word_synced
    # 5 s off: a different edit of the song, rejected (both candidate files are tried)
    assert fetch_once(provider, fake, TrackQuery("Paper Lanterns", "Made Up Band", "", 220000)) is None
    # no player duration: nothing to check against
    assert fetch_once(provider, fake, TrackQuery("Paper Lanterns", "Made Up Band")).word_synced


def test_ttml_without_a_stated_duration_is_rejected_when_the_player_has_one(tmp_path):
    no_dur = ttml(WORD_BODY).replace(' dur="03:35.000"', "").encode()
    fake = FakeGithub(files={"200-1-aaaa0002.ttml": no_dur, "100-1-aaaa0001.ttml": no_dur})
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    assert fetch_once(provider, fake) is None


def test_falls_back_to_the_older_copy_when_the_newer_one_is_unusable(tmp_path):
    fake = FakeGithub(files={"200-1-aaaa0002.ttml": b"<tt>broken", "100-1-aaaa0001.ttml": ttml(WORD_BODY).encode()})
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    assert fetch_once(provider, fake).word_synced
    assert fake.paths[-2:] == ["200-1-aaaa0002.ttml", "100-1-aaaa0001.ttml"]


def test_line_timed_file_gives_a_line_synced_result(tmp_path):
    body = '<p begin="00:05.000" end="00:08.000">First made-up line</p>'
    fake = FakeGithub(files={"200-1-aaaa0002.ttml": ttml(body).encode()})
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    res = fetch_once(provider, fake)
    assert res.status == STATUS_SYNCED and res.word_synced is False and res.source == "amll"
    assert lyrics.result_rank(res) == 2


def test_song_not_in_the_index_is_none(tmp_path):
    fake = FakeGithub()
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    n = len(fake.requests)
    assert fetch_once(provider, fake, TrackQuery("Unlisted Tune", "Nobody", "", 100000)) is None
    assert len(fake.requests) == n


def test_missing_ttml_is_none_but_server_trouble_raises_and_backs_off(tmp_path):
    fake = FakeGithub(files={})
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    assert fetch_once(provider, fake) is None  # 404 for both candidates

    for failure in (503, httpx.ConnectError("down")):
        fake = FakeGithub(fail_files=failure)
        provider = make(fake, tmp_path)
        run(lambda: provider.warm(5))
        with pytest.raises(LookupFailed):
            fetch_once(provider, fake)
        n = len(fake.requests)
        with pytest.raises(LookupFailed):  # backing off: no new request at all
            fetch_once(provider, fake)
        assert len(fake.requests) == n


def test_slow_server_is_cut_off_and_does_not_hold_up_lyrics(tmp_path, monkeypatch):
    monkeypatch.setattr(amll, "LOOKUP_BUDGET_S", 0.2)
    provider = make(FakeGithub(), tmp_path)
    run(lambda: provider.warm(5))

    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, content=b"")

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(slow)) as client:
            t = time.monotonic()
            with pytest.raises(LookupFailed):
                await provider.fetch(SONG, client)
            return time.monotonic() - t
    assert run(go) < 2


def test_ttml_with_xml_declaration_and_bom_parses():
    text = '<?xml version="1.0" encoding="utf-8"?>' + ttml(WORD_BODY)
    assert parse_ttml(text) is not None
    assert parse_ttml(("﻿" + text).encode("utf-8")) is not None


# ------------------------------------------------------------------ chain

LRC_RECORD = {"id": 1, "trackName": "Paper Lanterns", "artistName": "Made Up Band", "albumName": "Imaginary",
              "duration": 215, "instrumental": False, "plainLyrics": "x",
              "syncedLyrics": "[00:12.00]First made-up line\n[00:20.00]Second made-up line\n"}


class Both:
    """One fake for both hosts."""

    def __init__(self, github, lrclib_get=None):
        self.github, self.lrclib_get, self.lrclib_calls = github, lrclib_get, 0

    def __call__(self, request):
        if request.url.host == "lrclib.net":
            self.lrclib_calls += 1
            if request.url.path.endswith("/api/get") and self.lrclib_get:
                return httpx.Response(200, json=self.lrclib_get)
            return httpx.Response(404 if request.url.path.endswith("/api/get") else 200, json=[])
        return self.github(request)


def chain_fetch(both, provider, tmp_path, **kw):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(both)) as client:
            return await fetch_lyrics("Paper Lanterns", "Made Up Band", "Imaginary", 215000,
                                      cache_dir=tmp_path / "lyr", client=client,
                                      providers=[provider, lyrics.LrclibProvider()], **kw)
    return run(go)


def test_chain_amll_word_synced_result_wins_and_stops_the_chain(tmp_path):
    github = FakeGithub()
    both = Both(github, LRC_RECORD)
    provider = make(github, tmp_path)
    run(lambda: provider.warm(5))
    res = chain_fetch(both, provider, tmp_path)
    assert res.source == "amll" and res.word_synced and both.lrclib_calls == 0
    # cached per song, with its source
    again = chain_fetch(Both(FakeGithub(files={})), make(FakeGithub(), tmp_path / "x"), tmp_path)
    assert again.source == "amll" and again.lines == res.lines
    msg = res.to_message("t1")
    assert msg["source"] == "amll" and msg["word_synced"] is True


def test_chain_cold_amll_falls_through_to_lrclib_without_caching_a_not_found(tmp_path):
    github = FakeGithub()
    provider = make(github, tmp_path)
    res = chain_fetch(Both(github, None), provider, tmp_path)  # nothing anywhere, AMLL still downloading
    assert res.status == STATUS_NOT_FOUND
    assert not list((tmp_path / "lyr").glob("*.json"))          # not cached: next play asks again
    res = chain_fetch(Both(github, LRC_RECORD), make(github, tmp_path / "y"), tmp_path)
    assert res.source == "lrclib" and res.status == STATUS_SYNCED and not res.word_synced


def test_chain_amll_line_timed_result_loses_to_a_word_synced_lrclib(tmp_path):
    body = '<p begin="00:05.000" end="00:08.000">First made-up line</p>'
    github = FakeGithub(files={"200-1-aaaa0002.ttml": ttml(body).encode()})
    provider = make(github, tmp_path)
    run(lambda: provider.warm(5))
    word_record = dict(LRC_RECORD, syncedLyrics="[00:12.00]<00:12.00>First <00:12.50>made-up <00:13.00>line<00:14.00>\n"
                                                "[00:20.00]<00:20.00>Second <00:20.50>made-up <00:21.00>line<00:22.00>\n")
    res = chain_fetch(Both(github, word_record), provider, tmp_path)
    assert res.source == "lrclib" and res.word_synced


def test_file_with_timing_past_the_songs_end_is_skipped(tmp_path):
    late = WORD_BODY + '<p begin="04:10.000" end="04:12.000">Too late made-up line</p>'
    fake = FakeGithub(files={"200-1-aaaa0002.ttml": ttml(late).encode(),
                             "100-1-aaaa0001.ttml": ttml(WORD_BODY).encode()})
    provider = make(fake, tmp_path)
    run(lambda: provider.warm(5))
    res = fetch_once(provider, fake)
    assert res.word_synced and all(line["start_ms"] < 215000 for line in res.lines)
    assert fake.paths[-2:] == ["200-1-aaaa0002.ttml", "100-1-aaaa0001.ttml"]


# ------------------------------------------- translations & romanisations

def test_parse_ttml_keeps_inline_translation_and_roman_without_affecting_main_text():
    lines = parse_ttml(ttml(WORD_BODY))
    assert lines[0]["text"] == "Paper lanterns glow"
    assert lines[0]["translation"] == "made-up translation"
    assert lines[0]["roman"] == "made-up roman"
    assert lines[0]["words"] == [
        {"text": "Paper", "start_ms": 12000, "end_ms": 12600},
        {"text": "lanterns", "start_ms": 12600, "end_ms": 14400},
        {"text": "glow", "start_ms": 14400, "end_ms": 14800},
    ]
    assert "translation" not in lines[1] and "roman" not in lines[1]
    assert "translation" not in lines[2] and "roman" not in lines[2]  # gap line
    doc = read_ttml(ttml(WORD_BODY))
    assert doc.translation_lang == "xx" and doc.roman_lang is None


def test_parse_ttml_translation_only_roman_only_and_neither():
    only_tr = ttml(
        '<p begin="00:05.000" end="00:08.000">'
        '<span begin="00:05.000" end="00:06.000">One</span> '
        '<span begin="00:06.000" end="00:07.500">line</span>'
        '<span ttm:role="x-translation" xml:lang="en">Made-up English line</span></p>'
    )
    doc_tr = read_ttml(only_tr)
    lines_tr = parse_ttml(only_tr)
    assert doc_tr.translation_lang == "en" and doc_tr.roman_lang is None
    assert lines_tr[0]["translation"] == "Made-up English line" and "roman" not in lines_tr[0]

    only_ro = ttml(
        '<p begin="00:05.000" end="00:08.000">Kumo ga nagareru'
        '<span ttm:role="x-roman" xml:lang="ja-Latn">kumo ga nagareru</span></p>'
    )
    doc_ro = read_ttml(only_ro)
    lines_ro = parse_ttml(only_ro)
    assert doc_ro.translation_lang is None and doc_ro.roman_lang == "ja-Latn"
    assert lines_ro[0]["roman"] == "kumo ga nagareru" and "translation" not in lines_ro[0]

    neither = ttml('<p begin="00:05.000" end="00:08.000">Plain made-up line</p>')
    doc_none = read_ttml(neither)
    lines_none = parse_ttml(neither)
    assert doc_none.translation_lang is None and doc_none.roman_lang is None
    assert "translation" not in lines_none[0] and "roman" not in lines_none[0]


def test_parse_ttml_background_vocal_extras_do_not_leak_into_main_line():
    body = (
        '<p begin="00:05.000" end="00:09.000">'
        '<span begin="00:05.000" end="00:07.000">Main line</span>'
        '<span ttm:role="x-bg"><span begin="00:07.000" end="00:08.500">(echo)</span>'
        '<span ttm:role="x-translation" xml:lang="en">(bg translation)</span>'
        '<span ttm:role="x-roman">(bg roman)</span></span>'
        '</p>'
    )
    lines = parse_ttml(ttml(body))
    assert lines[0]["text"] == "Main line"
    assert "translation" not in lines[0] and "roman" not in lines[0]


def test_parse_ttml_multiple_translation_languages_selection():
    body = (
        '<p begin="00:05.000" end="00:08.000">'
        '<span begin="00:05.000" end="00:07.000">Kaze</span>'
        '<span ttm:role="x-translation" xml:lang="zh-Hans">风</span>'
        '<span ttm:role="x-translation" xml:lang="en">Wind</span>'
        '<span ttm:role="x-translation" xml:lang="fr">Vent</span>'
        '</p>'
    )
    doc = ttml(body)
    # No user language setting: English wins over earlier languages.
    assert read_ttml(doc).translation_lang == "en"
    assert parse_ttml(doc)[0]["translation"] == "Wind"
    # User language setting matches exact or primary subtag.
    assert read_ttml(doc, lang="fr").translation_lang == "fr"
    assert parse_ttml(doc, lang="fr")[0]["translation"] == "Vent"
    assert read_ttml(doc, lang="zh-CN").translation_lang == "zh-Hans"
    assert parse_ttml(doc, lang="zh-CN")[0]["translation"] == "风"
    # Unmatched user setting falls back to English.
    assert read_ttml(doc, lang="de").translation_lang == "en"
    # Without English or user match: the first language wins.
    no_en = doc.replace('<span ttm:role="x-translation" xml:lang="en">Wind</span>', "")
    assert read_ttml(no_en).translation_lang == "zh-Hans"
    assert parse_ttml(no_en)[0]["translation"] == "风"


def test_parse_ttml_itunes_head_translations_and_transliterations():
    head = (
        '<head><metadata>'
        '<ttm:agent type="person" xml:id="v1"/>'
        '<itunes:iTunesMetadata>'
        '<itunes:translations>'
        '<itunes:translation type="subtitle" xml:lang="de">'
        '<itunes:text for="L1">Papierlaterne</itunes:text>'
        '<itunes:text for="L2">Nachtwind</itunes:text>'
        '</itunes:translation>'
        '<itunes:translation type="subtitle" xml:lang="en">'
        '<itunes:text for="L1">Paper lantern</itunes:text>'
        '<itunes:text for="L2">Night wind</itunes:text>'
        '</itunes:translation>'
        '</itunes:translations>'
        '<itunes:transliterations>'
        '<itunes:transliteration xml:lang="ja-Latn">'
        '<itunes:text for="L1"><span begin="00:05.000" end="00:06.000">ka</span>'
        '<span begin="00:06.000" end="00:06.500">mi</span> '
        '<span begin="00:06.500" end="00:07.500">a</span>'
        '<span begin="00:07.500" end="00:08.000">kari</span></itunes:text>'
        # L2 has 3 roman spans for 1 main word: word-level roman skipped cleanly, line roman kept
        '<itunes:text for="L2"><span begin="00:10.000" end="00:10.500">yo</span> '
        '<span begin="00:10.500" end="00:11.000">ru</span> '
        '<span begin="00:11.000" end="00:12.000">kaze</span></itunes:text>'
        '</itunes:transliteration>'
        '</itunes:transliterations>'
        '</itunes:iTunesMetadata>'
        '</metadata></head>'
    )
    body = (
        '<p begin="00:05.000" end="00:08.000" itunes:key="L1">'
        '<span begin="00:05.000" end="00:06.500">紙</span> '
        '<span begin="00:06.500" end="00:08.000">灯り</span></p>'
        '<p begin="00:10.000" end="00:12.000" itunes:key="L2">'
        '<span begin="00:10.000" end="00:12.000">夜風</span></p>'
    )
    doc = read_ttml(ttml(body, dur="00:20.000", head=HEAD.replace("<head><metadata><ttm:agent type=\"person\" xml:id=\"v1\"/><ttm:agent type=\"person\" xml:id=\"v2\"/></metadata></head>", head)))
    assert doc.translation_lang == "en" and doc.roman_lang == "ja-Latn"
    lines = amll._lines_for(doc, None)
    assert lines[0]["text"] == "紙 灯り"
    assert lines[0]["translation"] == "Paper lantern"
    assert lines[0]["roman"] == "kami akari"
    assert lines[0]["words"] == [
        {"text": "紙", "start_ms": 5000, "end_ms": 6500, "roman": "kami"},
        {"text": "灯り", "start_ms": 6500, "end_ms": 8000, "roman": "akari"},
    ]
    assert lines[1]["text"] == "夜風"
    assert lines[1]["translation"] == "Night wind"
    assert lines[1]["roman"] == "yo ru kaze"
    assert lines[1]["words"] == [{"text": "夜風", "start_ms": 10000, "end_ms": 12000}]


def test_amll_provider_carries_translation_and_roman_into_message_and_cache(tmp_path):
    body = (
        '<p begin="00:12.000" end="00:15.000">'
        '<span begin="00:12.000" end="00:13.000">Hoshi</span> '
        '<span begin="00:13.000" end="00:14.500">no</span>'
        '<span ttm:role="x-translation" xml:lang="en">Of the stars</span>'
        '<span ttm:role="x-roman" xml:lang="ja-Latn">hoshi no</span></p>'
    )
    github = FakeGithub(files={"200-1-aaaa0002.ttml": ttml(body).encode()})
    provider = make(github, tmp_path)
    run(lambda: provider.warm(5))
    res = chain_fetch(Both(github), provider, tmp_path)
    assert res.translation_lang == "en" and res.roman_lang == "ja-Latn"
    msg = res.to_message("t1")
    assert msg["translation_lang"] == "en" and msg["roman_lang"] == "ja-Latn"
    assert msg["lines"][0]["translation"] == "Of the stars"
    assert msg["lines"][0]["roman"] == "hoshi no"
    # Re-read from cache preserves everything without hitting GitHub again.
    cached = chain_fetch(Both(FakeGithub(files={})), make(FakeGithub(), tmp_path / "x"), tmp_path)
    assert cached.translation_lang == "en" and cached.roman_lang == "ja-Latn"
    assert cached.lines == res.lines
