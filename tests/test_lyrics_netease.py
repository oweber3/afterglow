"""NetEase Cloud Music lookups using invented lyrics and no network."""
import asyncio

import httpx
import pytest

from afterglow import lyrics
from afterglow.lyrics import LyricsResult, SOURCE_KPOE, SOURCE_LRCLIB, TrackQuery, fetch_lyrics
from afterglow.lyrics_netease import NeteaseProvider, SOURCE_NETEASE

QUERY = TrackQuery("Paper Lanterns", "Cedar Loom", "Night Harbor", 190_000)
FALLBACK = LyricsResult("synced", [{"text": "Paper lanterns glow"}], source=SOURCE_LRCLIB)


def song(song_id, name=QUERY.title, artist=QUERY.artist, album=QUERY.album,
         duration=QUERY.duration_ms, alias=None):
    return {
        "id": song_id,
        "name": name,
        "ar": [{"name": artist}],
        "al": {"name": album},
        "dt": duration,
        "alia": alias or [],
    }


def search_payload(*songs):
    return {"code": 200, "result": {"songs": list(songs)}}


def lyric_payload(yrc=None, lrc=None):
    data = {"code": 200}
    if yrc is not None:
        data["yrc"] = {"lyric": yrc}
    if lrc is not None:
        data["lrc"] = {"lyric": lrc}
    return data


def fetch(handler, query=QUERY):
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await NeteaseProvider().fetch(query, client)

    return asyncio.run(run())


def test_yrc_parse_into_words_and_skips_json_credits():
    yrc = "\n".join([
        '{"t":0,"c":[{"tx":"作词: "},{"tx":"Cedar Loom"}]}',
        "[1000,1500](1000,300,0)Pa(1300,200,0)per (1600,400,0)lan(2000,500,0)terns",
        "[4000,1200](4000,400,0)drifting (4500,700,0)home",
    ])

    def respond(request):
        assert request.headers["referer"] == "https://music.163.com"
        assert request.extensions["timeout"]["read"] == 4
        if request.url.path == "/api/cloudsearch/pc":
            assert dict(request.url.params) == {
                "s": f"{QUERY.title} {QUERY.artist}", "type": "1", "limit": "10",
            }
            return httpx.Response(200, json=search_payload(song(101)))
        assert request.url.path == "/api/song/lyric"
        assert dict(request.url.params) == {"id": "101", "lv": "1", "yv": "1", "tv": "-1"}
        return httpx.Response(200, json=lyric_payload(yrc=yrc))

    result = fetch(respond)
    assert result.word_synced and result.source == SOURCE_NETEASE
    assert result.lines[0] == {
        "start_ms": 1000, "end_ms": 4000, "sung_end_ms": 2500,
        "text": "Paper lanterns",
        "words": [
            {"text": "Paper", "start_ms": 1000, "end_ms": 1500},
            {"text": "lanterns", "start_ms": 1600, "end_ms": 2500},
        ],
    }
    assert result.lines[1]["words"] == [
        {"text": "drifting", "start_ms": 4000, "end_ms": 4400},
        {"text": "home", "start_ms": 4500, "end_ms": 5200},
    ]


def test_credit_lines_dropped_from_yrc_and_lrc():
    yrc = "\n".join([
        "[0,500](0,250,0)作词 : (250,250,0)Alice",
        "[500,500](500,250,0)作曲：(750,250,0)Bob",
        "[1000,500](1000,250,0)Written by: (1250,250,0)Carol",
        "[1200,300](1200,150,0)Producers：(1350,150,0)Dee/Eve",
        "[1500,400](1500,200,0)Writers：(1700,200,0)Fay/Gus/Hal",
        "[2000,1500](2000,500,0)Lanterns (2600,900,0)glow",
    ])
    lrc = "\n".join([
        "[00:00.00]Lyricist: Alice",
        "[00:00.50]Composer: Bob",
        "[00:01.00]Producer: Carol",
        "[00:01.20]Songwriters: Dee/Eve",
        "[00:02.00]Lanterns glow",
    ])

    def respond_yrc(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(101)))
        return httpx.Response(200, json=lyric_payload(yrc=yrc))

    def respond_lrc(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(102)))
        return httpx.Response(200, json=lyric_payload(lrc=lrc))

    res_yrc = fetch(respond_yrc)
    assert [line["text"] for line in res_yrc.lines if line["text"]] == ["Lanterns glow"]
    res_lrc = fetch(respond_lrc)
    assert [line["text"] for line in res_lrc.lines if line["text"]] == ["Lanterns glow"]


@pytest.mark.parametrize("bad_song", [
    song(201, name="Paper Lanterns (Karaoke Version)"),
    song(202, artist="Originally Performed by Cedar Loom"),
    song(203, album="In the Style of Cedar Loom"),
    song(204, alias=["Instrumental"]),
])
def test_karaoke_and_cover_candidates_rejected(bad_song):
    calls = []

    def respond(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=search_payload(bad_song))

    assert fetch(respond) is None
    assert calls == ["/api/cloudsearch/pc"]


def test_best_match_without_yrc_checks_next_match_for_yrc():
    yrc = "[2000,1400](2000,500,0)Silver (2600,800,0)harbor"
    lrc = "[00:02.00]Silver harbor"
    lyric_ids = []

    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(
                song(301, album=QUERY.album),
                song(302, album="Single Edition"),
            ))
        lyric_ids.append(request.url.params["id"])
        if request.url.params["id"] == "301":
            return httpx.Response(200, json=lyric_payload(lrc=lrc))
        return httpx.Response(200, json=lyric_payload(yrc=yrc, lrc=lrc))

    result = fetch(respond)
    assert lyric_ids == ["301", "302"]
    assert result.word_synced and result.source == SOURCE_NETEASE


def test_lrc_only_returns_line_synced():
    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(401)))
        return httpx.Response(200, json=lyric_payload(lrc="[00:01.00]Harbor lights\n[00:04.00]Fade away"))

    result = fetch(respond)
    assert result.status == "synced"
    assert not result.word_synced
    assert result.source == SOURCE_NETEASE
    assert [line["text"] for line in result.lines] == ["Harbor lights", "Fade away"]


def test_clean_search_omits_edition_tag_and_checks_the_next_match():
    query = TrackQuery(QUERY.title + " (feat. Moon Finch) [Clean]", QUERY.artist,
                       QUERY.album, QUERY.duration_ms)
    requested = []

    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            assert request.url.params["s"] == "Paper Lanterns (feat. Moon Finch) Cedar Loom"
            return httpx.Response(200, json=search_payload(song(421), song(422)))
        requested.append(request.url.params["id"])
        word = "Shit" if requested[-1] == "421" else "Shoot"
        return httpx.Response(200, json=lyric_payload(
            yrc=f"[2000,1000](2000,400,0){word} (2400,600,0)clockwork",
            lrc="[00:02.00]Shit clockwork"))

    result = fetch(respond, query)
    assert requested == ["421", "422"]
    assert result.word_synced and result.lines[0]["text"] == "Shoot clockwork"


def test_evenly_filled_yrc_treated_as_line_synced():
    yrc = "\n".join([
        "[1000,600](1000,200,0)Pa(1200,200,0)per (1400,200,0)boats",
        "[3000,600](3000,300,0)soft (3300,300,0)wind",
    ])

    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(501)))
        return httpx.Response(200, json=lyric_payload(yrc=yrc))

    result = fetch(respond)
    assert result.status == "synced"
    assert not result.word_synced
    assert result.source == SOURCE_NETEASE
    assert all("words" not in line and "sung_end_ms" not in line for line in result.lines)


def test_server_error_falls_through_to_lrclib(tmp_path, monkeypatch):
    calls = []

    class Stub:
        def __init__(self, name, result):
            self.name, self.result = name, result

        async def fetch(self, query, client):
            calls.append(self.name)
            return self.result

    def respond(request):
        calls.append(SOURCE_NETEASE)
        return httpx.Response(502, text="Bad Gateway")

    monkeypatch.setattr(lyrics, "_known", {
        SOURCE_KPOE: Stub(SOURCE_KPOE, None),
        "amll": Stub("amll", None),
        SOURCE_NETEASE: NeteaseProvider(),
        SOURCE_LRCLIB: Stub(SOURCE_LRCLIB, FALLBACK),
    })
    monkeypatch.setenv(lyrics.SOURCES_ENV, "amll,lrclib")

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await fetch_lyrics(QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms,
                                      cache_dir=tmp_path, client=client, lyrics_netease=True)

    result = asyncio.run(run())
    assert calls == [SOURCE_NETEASE, "amll", SOURCE_LRCLIB]
    assert result == FALLBACK


def test_setting_off_never_calls_netease_and_order_is_kpoe_netease_amll_lrclib(tmp_path, monkeypatch):
    calls = []

    class Stub:
        def __init__(self, name, result=None):
            self.name, self.result = name, result

        async def fetch(self, query, client):
            calls.append(self.name)
            return self.result

    monkeypatch.setattr(lyrics, "_known", {
        SOURCE_KPOE: Stub(SOURCE_KPOE),
        "amll": Stub("amll"),
        SOURCE_NETEASE: Stub(SOURCE_NETEASE),
        SOURCE_LRCLIB: Stub(SOURCE_LRCLIB, FALLBACK),
    })
    monkeypatch.setenv(lyrics.SOURCES_ENV, "amll,lrclib,netease,kpoe")

    async def run(enabled):
        calls.clear()
        async with httpx.AsyncClient() as client:
            return await fetch_lyrics(QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms,
                                      cache_dir=tmp_path, client=client,
                                      lyrics_kpoe=True, lyrics_netease=enabled)

    asyncio.run(run(False))
    assert calls == [SOURCE_KPOE, "amll", SOURCE_LRCLIB]
    asyncio.run(run(True))
    assert calls == [SOURCE_KPOE, SOURCE_NETEASE, "amll", SOURCE_LRCLIB]


@pytest.mark.parametrize("source,word_synced,recheck", [
    (SOURCE_LRCLIB, False, True),
    (SOURCE_LRCLIB, True, True),
    ("amll", True, False),
    ("amll", False, False),
    (SOURCE_KPOE, True, False),
    (SOURCE_KPOE, False, False),
    (SOURCE_NETEASE, False, False),
    (None, False, True),
])
def test_netease_cache_recheck_rules(tmp_path, source, word_synced, recheck):
    calls = []

    class Seed:
        name = source or SOURCE_LRCLIB

        async def fetch(self, query, client):
            return (LyricsResult("synced", FALLBACK.lines, word_synced=word_synced, source=source)
                    if source else None)

    def miss(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=search_payload())

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(miss)) as client:
            args = (QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms)
            original = await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[Seed()])
            for _ in range(2):
                result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                            providers=[NeteaseProvider(), Seed()],
                                            lyrics_netease=True)
                assert result == original

    asyncio.run(run())
    assert calls == (["/api/cloudsearch/pc"] if recheck else [])


def test_netease_replaces_cached_lrclib_once(tmp_path):
    yrc = "[1000,1200](1000,500,0)Paper (1600,600,0)lanterns"
    calls = []

    class LrclibStub:
        name = SOURCE_LRCLIB

        async def fetch(self, query, client):
            calls.append(SOURCE_LRCLIB)
            return FALLBACK

    def respond(request):
        calls.append(request.url.path)
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(601)))
        return httpx.Response(200, json=lyric_payload(yrc=yrc))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            args = (QUERY.title, QUERY.artist, QUERY.album, QUERY.duration_ms)
            assert await fetch_lyrics(*args, cache_dir=tmp_path, client=client, providers=[LrclibStub()]) == FALLBACK
            for _ in range(2):
                result = await fetch_lyrics(*args, cache_dir=tmp_path, client=client,
                                            providers=[NeteaseProvider(), LrclibStub()],
                                            lyrics_netease=True)
                assert result.source == SOURCE_NETEASE and result.word_synced

    asyncio.run(run())
    assert calls == [SOURCE_LRCLIB, "/api/cloudsearch/pc", "/api/song/lyric"]


def test_word_timing_for_a_sequel_does_not_replace_the_exact_title():
    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(701), song(702, name="Paper Lanterns II")))
        if request.url.params["id"] == "701":
            return httpx.Response(200, json=lyric_payload(lrc="[00:02.00]Cedar boats glide"))
        return httpx.Response(200, json=lyric_payload(
            yrc="[2000,1400](2000,500,0)Silver (2600,800,0)beacons"))

    result = fetch(respond)
    assert not result.word_synced
    assert result.lines[0]["text"] == "Cedar boats glide"


def test_candidate_request_failure_still_checks_next_match():
    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(711), song(712, album="Single Edition")))
        if request.url.params["id"] == "711":
            return httpx.Response(502, text="Bad Gateway")
        return httpx.Response(200, json=lyric_payload(
            yrc="[2000,1400](2000,500,0)Cedar (2600,800,0)boats"))

    result = fetch(respond)
    assert result.word_synced
    assert result.lines[0]["text"] == "Cedar boats"


def test_shared_deadline_returns_already_downloaded_line_timing(monkeypatch):
    from afterglow import lyrics_netease

    monkeypatch.setattr(lyrics_netease, "TIMEOUT_S", 0.05)

    async def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(721), song(722, album="Single Edition")))
        if request.url.params["id"] == "721":
            return httpx.Response(200, json=lyric_payload(lrc="[00:02.00]Clouds settle"))
        await asyncio.Event().wait()

    result = fetch(respond)
    assert result.lines[0]["text"] == "Clouds settle"
    assert not result.complete


def test_malformed_search_shape_is_a_failed_lookup():
    def respond(request):
        return httpx.Response(200, json={"code": 200, "result": {"songs": {}}})

    with pytest.raises(lyrics.LookupFailed):
        fetch(respond)


def test_oversized_yrc_timestamp_still_uses_the_records_lrc():
    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(731)))
        return httpx.Response(200, json=lyric_payload(
            yrc=f"[{'9' * 5000},1200]Broken timing",
            lrc="[00:02.00]Warm shadows",
        ))

    result = fetch(respond)
    assert result.lines[0]["text"] == "Warm shadows"
    assert not result.word_synced and not result.complete


def test_sample_block_dropped_whole_from_yrc():
    yrc = "\n".join([
        "[0,500](0,500,0)Samples：Old Made-Up Song（1968）—Alice Example",
        "[600,500](600,500,0)（Hush）Another Made-Up Title, With Commas（1970）—Bob Example",
        "[1200,500](1200,500,0)Third Made-Up Title（1997）—The Made-Up Choir",
        "[2000,1500](2000,500,0)Lanterns (2600,900,0)glow",
    ])

    def respond(request):
        if request.url.path == "/api/cloudsearch/pc":
            return httpx.Response(200, json=search_payload(song(103)))
        return httpx.Response(200, json=lyric_payload(yrc=yrc))

    res = fetch(respond)
    assert [line["text"] for line in res.lines if line["text"]] == ["Lanterns glow"]
