"""KPoe v2 lookups using invented lyrics and no network."""
import asyncio

import httpx
import pytest

from afterglow import lyrics
from afterglow.lyrics import LyricsResult, TrackQuery, fetch_lyrics
from afterglow.lyrics_kpoe import KpoeProvider, SOURCE_KPOE


QUERY = TrackQuery("Tin Gardens", "Marble Finch", "Quiet Tools", 200_125)
METADATA = {"title": QUERY.title, "artist": QUERY.artist, "album": QUERY.album,
            "totalDuration": "3:20.125"}
FALLBACK = LyricsResult("synced", [{"text": "Tin gardens hum"}], source="lrclib")


def syllable(text, time, duration, **flags):
    return {"text": text, "time": time, "duration": duration, **flags}


def payload(kind="Word", **metadata):
    return {
        "type": kind, "metadata": {**METADATA, **metadata},
        "lyrics": [{
            "time": 1000, "duration": 2100, "text": "Tin gardens hum",
            "element": {"singer": "v1"},
            "syllabus": [syllable("Tin ", 1000, 200), syllable("gar", 1300, 100),
                         syllable("(hush)", 1350, 850, isBackground=True),
                         syllable("dens ", 1400, 100), syllable("hum", 2000, 1100)],
        }, {
            "time": 4000, "duration": 1000, "text": "Brass wakes",
            "element": {"singer": "v2"},
        }],
    }


def fetch(handler):
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await KpoeProvider().fetch(QUERY, client)

    return asyncio.run(run())


def test_word_response_preserves_syllable_ends_and_backing_vocals():
    def respond(request):
        assert request.url.host == "lyricsplus.binimum.org"
        assert request.url.path == "/v2/lyrics/get"
        assert dict(request.url.params) == {"title": QUERY.title, "artist": QUERY.artist,
                                            "album": QUERY.album, "duration": "200.125"}
        assert request.extensions["timeout"]["read"] == 4
        return httpx.Response(200, json=payload())

    result = fetch(respond)
    assert result.word_synced and result.source == SOURCE_KPOE
    assert result.lines[0] == {
        "start_ms": 1000, "end_ms": 4000, "sung_end_ms": 3100, "text": "Tin gardens hum",
        "words": [{"text": "Tin", "start_ms": 1000, "end_ms": 1200},
                  {"text": "gardens", "start_ms": 1300, "end_ms": 1500},
                  {"text": "hum", "start_ms": 2000, "end_ms": 3100}],
        "singer": 1,
        "bg": {"text": "hush", "start_ms": 1350, "end_ms": 2200,
               "words": [{"text": "hush", "start_ms": 1350, "end_ms": 2200}]},
    }
    assert result.lines[1]["singer"] == 2


def test_line_response():
    result = fetch(lambda _: httpx.Response(200, json=payload("Line")))
    assert result.status == "synced" and not result.word_synced and result.source == SOURCE_KPOE
    assert result.lines[0] == {"start_ms": 1000, "end_ms": 4000,
                               "text": "Tin gardens hum", "singer": 1}


@pytest.mark.parametrize("response", [
    {"type": "None", "lyrics": []}, {"type": "Word", "lyrics": []},
    payload(title="An Unrelated Track"), payload(artist="Unrelated Artist"),
    payload(totalDuration="3:25.125"),
])
def test_empty_or_mismatched_response(response):
    assert fetch(lambda _: httpx.Response(200, json=response)) is None


def test_mirrors_and_json_404():
    calls = []

    def respond(request):
        calls.append(request.url.host)
        if len(calls) == 1:
            raise httpx.ConnectError("offline", request=request)
        if len(calls) == 2:
            return httpx.Response(502, text="Unavailable")
        return httpx.Response(200, json=payload())

    assert fetch(respond).source == SOURCE_KPOE
    assert calls == ["lyricsplus.binimum.org", "lyricsplus.prjktla.my.id",
                     "lyricsplus.prjktla.workers.dev"]

    def miss(request):
        assert request.url.host == calls[0]
        return httpx.Response(404, json={"error": {"status": 404, "message": "Lyrics not found"}})

    assert fetch(miss) is None


@pytest.mark.parametrize("enabled,code,expected", [
    (False, 200, ["amll", "lrclib"]),
    (True, 200, ["kpoe"]),
    (True, 502, ["kpoe", "kpoe", "kpoe", "amll", "lrclib"]),
    (True, 404, ["kpoe", "kpoe", "kpoe", "amll", "lrclib"]),  # HTML 404
    (True, 201, ["kpoe", "kpoe", "kpoe", "amll", "lrclib"]),  # malformed JSON
])
def test_default_chain(tmp_path, monkeypatch, enabled, code, expected):
    calls = []

    class Fallback:
        def __init__(self, name, result):
            self.name, self.result = name, result

        async def fetch(self, query, client):
            calls.append(self.name)
            return self.result

    def respond(request):
        calls.append("kpoe")
        return (httpx.Response(code, json=payload()) if code == 200
                else httpx.Response(code, text="Unavailable"))

    monkeypatch.setattr(lyrics, "_known", {SOURCE_KPOE: KpoeProvider(),
                        "amll": Fallback("amll", None), "lrclib": Fallback("lrclib", FALLBACK)})
    monkeypatch.setenv(lyrics.SOURCES_ENV, "amll,lrclib,kpoe")

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await fetch_lyrics(QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms,
                                      cache_dir=tmp_path, client=client, lyrics_kpoe=enabled)

    result = asyncio.run(run())
    assert calls == expected
    assert result.source == (SOURCE_KPOE if enabled and code == 200 else "lrclib")


@pytest.mark.parametrize("source,word_synced,recheck", [
    ("lrclib", False, True), ("lrclib", True, True), ("amll", True, True), (SOURCE_KPOE, False, False),
    (None, False, True),
])
def test_kpoe_refreshes_cache_once(tmp_path, source, word_synced, recheck):
    calls = []

    class Fallback:
        name = "lrclib"

        async def fetch(self, query, client):
            return (LyricsResult("synced", FALLBACK.lines, word_synced=word_synced, source=source)
                    if source else None)

    def miss(request):
        calls.append(request.url.host)
        return httpx.Response(404, json={"error": {"status": 404, "message": "Lyrics not found"}})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(miss)) as client:
            args = (QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms)
            original = await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[Fallback()])
            for _ in range(2):
                result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                            providers=[KpoeProvider(), Fallback()], lyrics_kpoe=True)
                assert result == original

    asyncio.run(run())
    assert calls == (["lyricsplus.binimum.org"] if recheck else [])


def test_kpoe_replaces_cached_line_timing_with_word_timing(tmp_path):
    """Also covers cached LRCLIB word timing: see test_kpoe_replaces_cached_word_timing."""
    calls = []

    class Fallback:
        name = "lrclib"

        async def fetch(self, query, client):
            calls.append(self.name)
            return FALLBACK

    def respond(request):
        calls.append(request.url.host)
        return httpx.Response(200, json=payload())

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            args = (QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms)
            original = await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[Fallback()])
            assert original == FALLBACK
            for _ in range(2):
                result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                            providers=[KpoeProvider(), Fallback()], lyrics_kpoe=True)
                assert result.source == SOURCE_KPOE and result.word_synced

    asyncio.run(run())
    assert calls == ["lrclib", "lyricsplus.binimum.org"]


def test_kpoe_replaces_cached_word_timing(tmp_path):
    """Apple's word timing replaces a cached LRCLIB word-synced find once KPoe is on."""
    cached = LyricsResult("synced", FALLBACK.lines, word_synced=True, source="lrclib")

    class Fallback:
        name = "lrclib"

        async def fetch(self, query, client):
            return cached

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json=payload()))) as client:
            args = (QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms)
            assert await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[Fallback()]) == cached
            result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                        providers=[KpoeProvider(), Fallback()], lyrics_kpoe=True)
            assert result.source == SOURCE_KPOE and result.word_synced

    asyncio.run(run())


def test_sequel_title_is_not_a_match():
    response = payload(title="Tin Gardens II")
    assert fetch(lambda _: httpx.Response(200, json=response)) is None


def test_malformed_lyrics_on_first_mirror_tries_the_next_mirror():
    def respond(request):
        if request.url.host == "lyricsplus.binimum.org":
            return httpx.Response(200, json={**payload(), "lyrics": {}})
        return httpx.Response(200, json=payload())

    assert fetch(respond).lines[0]["text"] == "Tin gardens hum"


def test_oversized_syllable_timestamp_does_not_break_the_other_lines():
    response = payload()
    response["lyrics"][0]["syllabus"].append(syllable("broken", 10**400, 200))
    result = fetch(lambda _: httpx.Response(200, json=response))
    assert [line["text"] for line in result.lines if line["text"]] == ["Tin gardens hum", "Brass wakes"]
