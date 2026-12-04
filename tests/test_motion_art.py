"""motion_art: unofficial motion artwork lookup. Fake HTTP (httpx.MockTransport),
fake clocks: no network, no waiting. Album and song names are made up."""

from __future__ import annotations

import asyncio
import base64
import json
import logging

import httpx
import pytest

import afterglow.motion_art as M
from afterglow.motion_art import MotionFinder

DAY = 86400.0
NOW = 1_800_000_000.0


def b64(obj) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj, separators=(",", ":")).encode()).decode().rstrip("=")


def jwt(payload) -> str:
    return b64({"typ": "JWT", "alg": "ES256", "kid": "X"}) + "." + b64(payload) + ".c2lnbmF0dXJl"


WEB_TOKEN = jwt({"iss": "AMPWebPlay", "iat": NOW - DAY, "exp": NOW + 70 * DAY})
OTHER_TOKEN = jwt({"iss": "SomethingElse", "exp": NOW + 70 * DAY})
PAGE = '<html><head><script type="module" crossorigin src="/assets/index~a1b2c3.js"></script></head></html>'
BUNDLE = f'var a="{OTHER_TOKEN}",b=1;const t="{WEB_TOKEN}";'

MASTER = """#EXTM3U
#EXT-X-VERSION:7
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-STREAM-INF:BANDWIDTH=900000,AVERAGE-BANDWIDTH=800000,CODECS="avc1.64001f",RESOLUTION=720x{h720},FRAME-RATE=30.000
v720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=3000000,CODECS="avc1.640028",RESOLUTION=1080x{h1080},FRAME-RATE=30.000
v1080hi.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1500000,CODECS="avc1.640028",RESOLUTION=1080x{h1080},FRAME-RATE=30.000
v1080lo.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,CODECS="hvc1.2.4.L123.B0",RESOLUTION=1080x{h1080},FRAME-RATE=30.000
h1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=12000000,CODECS="avc1.640033",RESOLUTION=2048x{h2048},FRAME-RATE=30.000
v2048.m3u8
"""


def media_playlist(file="video.mp4", key=False):
    return ("#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:6\n"
            + ('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n' if key else "")
            + f'#EXT-X-MAP:URI="{file}",BYTERANGE="900@0"\n'
            + f"#EXTINF:6.0,\n#EXT-X-BYTERANGE:50000@900\n{file}\n"
            + f"#EXTINF:6.0,\n#EXT-X-BYTERANGE:50000@50900\n{file}\n#EXT-X-ENDLIST\n")


def song(sid, name, artist, album, album_id, dur=200_000):
    return {"id": sid, "type": "songs", "attributes": {
        "name": name, "artistName": artist, "albumName": album, "durationInMillis": dur,
        "url": f"https://music.apple.com/us/album/x/{album_id}?i={sid}"}}


class FakeApple:
    """Routes requests like the real hosts; records them."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.songs = [song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100)]
        # album id -> (name, {editorialVideo key: master url})
        self.albums = {100: ("Night Harbour", {
            "motionDetailSquare": "https://mvod.example/sq/master.m3u8",
            "motionDetailTall": "https://mvod.example/tall/master.m3u8"})}
        self.fail: dict[str, int] = {}   # path prefix -> status
        self.auth_fail = 0               # how many catalog requests get 401
        self.raise_on: str | None = None
        self.video = b"\x00\x00\x00\x18ftypiso5" + b"m" * 5000
        self.media_key = False

    def count(self, part):
        return sum(1 for r in self.requests if part in str(r.url))

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url)
        path = request.url.path
        if self.raise_on and self.raise_on in url:
            raise httpx.ConnectError("no route", request=request)
        for prefix, status in self.fail.items():
            if prefix in url:
                return httpx.Response(status)
        host = request.url.host
        if host == "music.apple.com":
            if path == "/us/browse":
                return httpx.Response(200, text=PAGE)
            if path == "/assets/index~a1b2c3.js":
                return httpx.Response(200, text=BUNDLE)
        if host == "amp-api.music.apple.com":
            assert request.headers["origin"] == "https://music.apple.com"
            assert request.headers["authorization"].startswith("Bearer ")
            assert "Mozilla" in request.headers["user-agent"]
            if self.auth_fail:
                self.auth_fail -= 1
                return httpx.Response(401)
            if path.endswith("/search"):
                return httpx.Response(200, json={"results": {"songs": {"data": self.songs}}})
            if "/albums/" in path:
                aid = int(path.rsplit("/", 1)[1])
                name, ev = self.albums[aid]
                attrs = {"name": name, "artistName": "Odd Lanterns"}
                if ev:
                    attrs["editorialVideo"] = {k: {"video": v, "previewFrame": {"url": "x"}}
                                               for k, v in ev.items()}
                return httpx.Response(200, json={"data": [{"id": str(aid), "attributes": attrs}]})
        if host == "mvod.example":
            if path.endswith("master.m3u8"):
                h = {"h720": 720, "h1080": 1080, "h2048": 2048}
                if "/tall/" in path:
                    h = {"h720": 960, "h1080": 1440, "h2048": 2730}
                return httpx.Response(200, text=MASTER.format(**h))
            if path.endswith(".m3u8"):
                return httpx.Response(200, text=media_playlist(key=self.media_key))
            if path.endswith("video.mp4"):
                return httpx.Response(200, content=self.video)
        return httpx.Response(404)


class Clock:
    def __init__(self):
        self.wall = NOW
        self.mono = 1000.0
        self.sleeps: list[float] = []
        self.catalog_times: list[float] = []

    async def sleep(self, s):
        self.sleeps.append(s)
        self.mono += s


def make(tmp_path, apple=None, **kw):
    apple = apple or FakeApple()
    clock = Clock()
    client = httpx.AsyncClient(transport=httpx.MockTransport(apple.handler), follow_redirects=True)
    finder = MotionFinder(tmp_path / "motion", client=client, clock=lambda: clock.wall,
                          monotonic=lambda: clock.mono, sleep=clock.sleep, **kw)
    return finder, apple, clock


def run(coro):
    return asyncio.run(asyncio.wait_for(coro, 10))


FIND = ("Glass Rivers", "Odd Lanterns", "Night Harbour", 200_500)


# -- pure helpers -----------------------------------------------------------------
def test_token_extraction_picks_the_web_player_token():
    assert M.extract_token(BUNDLE) == (WEB_TOKEN, int(NOW + 70 * DAY))
    assert M.extract_token(f'x="{OTHER_TOKEN}"') is None
    assert M.extract_token("no tokens here") is None
    assert M.extract_token("eyJ0eXAiOiJKV1Q.bm90IGpzb24.x") is None  # payload not JSON


def test_rendition_choice_prefers_h264_nearest_1080_never_hevc():
    square = M.parse_master(MASTER.format(h720=720, h1080=1080, h2048=2048), "https://mvod.example/sq/master.m3u8")
    assert len(square) == 5
    best = M.choose_rendition(square)
    assert best.uri == "https://mvod.example/sq/v1080hi.m3u8" and best.codecs.startswith("avc1")
    tall = M.parse_master(MASTER.format(h720=960, h1080=1440, h2048=2730), "https://mvod.example/t/master.m3u8")
    assert (M.choose_rendition(tall).width, M.choose_rendition(tall).height) == (1080, 1440)
    hevc_only = [r for r in square if r.codecs.startswith("hvc1")]
    assert M.choose_rendition(hevc_only) is None
    assert M.choose_rendition([]) is None
    assert M.parse_master("garbage", "https://x/") == []


def test_media_playlist_single_file_and_encrypted():
    assert M.media_file_uri(media_playlist(), "https://mvod.example/sq/v.m3u8") == "https://mvod.example/sq/video.mp4"
    assert M.media_file_uri(media_playlist(key=True), "https://mvod.example/sq/v.m3u8") is None
    two = media_playlist() + "#EXTINF:6.0,\nother.mp4\n"
    assert M.media_file_uri(two, "https://mvod.example/sq/v.m3u8") is None
    assert M.media_file_uri("#EXTM3U\n", "https://x/") is None


def test_edition_names():
    assert M.edition_base("Night Harbour (Deluxe)") == M.edition_base("Night Harbour [Explicit]") == "night harbour"
    assert M.edition_base("Night Harbour - Expanded Edition") == "night harbour"
    assert M.edition_base("Night Harbour (10th Anniversary Edition)") == "night harbour"
    assert M.edition_base("Night Harbour - Single") != M.edition_base("Night Harbour")
    assert M.album_similarity("Night Harbour", "Night Harbour") == 1.0
    assert M.album_similarity("Night Harbour", "Night Harbour (Deluxe)") == 0.95
    assert M.album_similarity("Night Harbour", "Greatest Hits") < M.ALBUM_MATCH


# -- lookup ---------------------------------------------------------------------------
def test_finds_downloads_and_caches(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)

    async def go():
        finder, apple, clock = make(tmp_path)
        art = await finder.find_motion(*FIND)
        assert art == M.MotionArt("100", "Night Harbour", "100-square.mp4", "100-tall.mp4")
        cache = tmp_path / "motion"
        assert (cache / "100-square.mp4").read_bytes() == apple.video
        assert (cache / "100-tall.mp4").read_bytes() == apple.video
        assert not list(cache.glob("*.part"))
        index = json.loads((cache / "index.json").read_text())
        assert index["albums"]["100"]["variants"] == {"square": "100-square.mp4", "tall": "100-tall.mp4"}
        assert index["albums"]["100"]["name"] == "Night Harbour"
        assert index["albums"]["100"]["fetched_at"] == NOW
        # Only the chosen renditions (H.264 1080, higher bandwidth) were fetched.
        assert apple.count("v1080hi.m3u8") == 2 and apple.count("h1080") == 0 and apple.count("v2048") == 0
        # Token: on disk in the cache dir only, never logged.
        assert json.loads((cache / "token.json").read_text())["token"] == WEB_TOKEN
        assert WEB_TOKEN not in caplog.text
        # Catalog requests at most 2 per second (fake clock: the waits were asked for).
        assert clock.sleeps and all(s <= M.CATALOG_MIN_INTERVAL_S for s in clock.sleeps)
        n = len(apple.requests)
        # Again (another song of the same album): from the cache, no request.
        again = await finder.find_motion("Another Song", "Odd Lanterns", "Night Harbour", 180_000)
        assert again == art and len(apple.requests) == n
        assert finder.file_path("100-square.mp4") == cache / "100-square.mp4"
        await finder.aclose()

    run(go())


def test_catalog_requests_are_spaced(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        times = []
        real = apple.handler

        def timed(request):
            if request.url.host == "amp-api.music.apple.com":
                times.append(clock.mono)
            return real(request)

        finder._client = httpx.AsyncClient(transport=httpx.MockTransport(timed))
        await finder.find_motion(*FIND)
        assert len(times) == 2  # search, album
        assert all(b - a >= M.CATALOG_MIN_INTERVAL_S - 1e-9 for a, b in zip(times, times[1:]))

    run(go())


def test_token_reused_from_disk_until_near_expiry(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        await finder.find_motion(*FIND)
        assert apple.count("/us/browse") == 1
        # A new process: the saved token is used, no page fetch.
        finder2, apple2, clock2 = make(tmp_path)
        apple2.albums[100] = ("Night Harbour", {})
        await finder2.find_motion("Other", "Odd Lanterns", "Night Harbour 2", None)
        assert apple2.count("/us/browse") == 0
        # Within a day of expiry: fetched again.
        finder3, apple3, clock3 = make(tmp_path)
        clock3.wall = NOW + 69.5 * DAY
        apple3.songs = [song("12", "Other", "Odd Lanterns", "Elsewhere", 300)]
        apple3.albums[300] = ("Elsewhere", {})
        await finder3.find_motion("Other", "Odd Lanterns", "Elsewhere", None)
        assert apple3.count("/us/browse") == 1
        assert finder3.backoff_until > clock3.mono  # the fetched token is just as old: refused

    run(go())


def test_token_refused_once_is_refetched(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        apple.auth_fail = 1
        art = await finder.find_motion(*FIND)
        assert art is not None
        assert apple.count("/us/browse") == 2  # first token, then the refetch after the 401

    run(go())


def test_token_refused_twice_gives_up_and_backs_off(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        apple.auth_fail = 5
        assert await finder.find_motion(*FIND) is None
        assert apple.count("/us/browse") == 2
        assert not (tmp_path / "motion" / "token.json").exists()
        assert finder.backoff_until == clock.mono + M.BACKOFF_S

    run(go())


def test_edition_choice_follows_the_players_album_name(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [
            song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100),
            song("21", "Glass Rivers", "Odd Lanterns", "Night Harbour (Deluxe)", 200),
        ]
        apple.albums = {100: ("Night Harbour", {}),
                        200: ("Night Harbour (Deluxe)", {"motionSquareVideo1x1": "https://mvod.example/sq/master.m3u8"})}
        finder, _, _ = make(tmp_path, apple)
        art = await finder.find_motion("Glass Rivers", "Odd Lanterns", "Night Harbour (Deluxe)", 200_000)
        assert art is not None and art.album_id == "200" and art.square == "200-square.mp4" and art.tall is None
        assert apple.count("/albums/100") == 0  # the right edition was checked first

    run(go())


def test_other_edition_borrowed_only_when_names_match_apart_from_edition_words(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [
            song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100),
            song("21", "Glass Rivers", "Odd Lanterns", "Night Harbour (Deluxe)", 200),
        ]
        apple.albums = {100: ("Night Harbour", {}),
                        200: ("Night Harbour (Deluxe)", {"motionDetailSquare": "https://mvod.example/sq/master.m3u8"})}
        finder, _, _ = make(tmp_path, apple)
        art = await finder.find_motion("Glass Rivers", "Odd Lanterns", "Night Harbour", 200_000)
        assert art is not None and art.album_id == "200"  # same album apart from "(Deluxe)"
        index = json.loads((tmp_path / "motion" / "index.json").read_text())
        assert index["albums"]["100"]["variants"] == {}  # "none" remembered for the plain edition

    run(go())


def test_one_edition_has_it_the_other_does_not_and_names_differ(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [
            song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100),
            song("31", "Glass Rivers", "Odd Lanterns", "Best of the Lanterns", 300),
        ]
        apple.albums = {100: ("Night Harbour", {}),
                        300: ("Best of the Lanterns", {"motionDetailSquare": "https://mvod.example/sq/master.m3u8"})}
        finder, _, _ = make(tmp_path, apple)
        assert await finder.find_motion("Glass Rivers", "Odd Lanterns", "Night Harbour", 200_000) is None
        assert apple.count("/albums/300") == 0 and apple.count("mvod.example") == 0

    run(go())


def test_no_edition_named_like_the_players_album(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [song("31", "Glass Rivers", "Odd Lanterns", "Best of the Lanterns", 300)]
        finder, _, _ = make(tmp_path, apple)
        assert await finder.find_motion(*FIND) is None
        assert apple.count("/albums/") == 0

    run(go())


def test_candidates_are_scored_title_artist_duration(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [
            song("41", "Glass Rivers", "Someone Else", "Night Harbour", 100),            # wrong artist
            song("42", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100, dur=260_000),  # wrong length
        ]
        finder, _, _ = make(tmp_path, apple)
        assert await finder.find_motion(*FIND) is None
        assert apple.count("/albums/") == 0
        # Without a known duration the length is not checked.
        finder2, apple2, _ = make(tmp_path / "b", apple)
        assert await finder2.find_motion("Glass Rivers", "Odd Lanterns", "Night Harbour", None) is not None

    run(go())


def test_album_id_from_song_endpoint_when_search_has_none(tmp_path):
    async def go():
        apple = FakeApple()
        s = song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100)
        del s["attributes"]["url"]
        apple.songs = [s]
        real = apple.handler

        def handler(request):
            if "/songs/11" in request.url.path:
                apple.requests.append(request)
                return httpx.Response(200, json={"data": [{"id": "11", "relationships": {
                    "albums": {"data": [{"id": "100", "type": "albums"}]}}}]})
            return real(request)

        finder, _, clock = make(tmp_path, apple)
        finder._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        art = await finder.find_motion(*FIND)
        assert art is not None and art.album_id == "100"
        assert apple.count("include=albums") == 1

    run(go())


def test_negative_results_cached_for_30_days(tmp_path):
    async def go():
        apple = FakeApple()
        apple.albums = {100: ("Night Harbour", {})}
        finder, _, clock = make(tmp_path, apple)
        assert await finder.find_motion(*FIND) is None
        n = len(apple.requests)
        assert await finder.find_motion("Another Song", "Odd Lanterns", "Night Harbour", None) is None
        assert len(apple.requests) == n  # the album is known to have none
        clock.wall += 29 * DAY
        assert await finder.find_motion(*FIND) is None and len(apple.requests) == n
        clock.wall += 2 * DAY
        assert await finder.find_motion(*FIND) is None and len(apple.requests) > n  # asked again

    run(go())


def test_positive_results_kept_indefinitely(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        assert await finder.find_motion(*FIND) is not None
        n = len(apple.requests)
        clock.wall += 400 * DAY
        assert await finder.find_motion(*FIND) is not None and len(apple.requests) == n

    run(go())


def test_size_cap_removes_oldest_first(tmp_path):
    async def go():
        apple = FakeApple()
        apple.songs = [song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100),
                       song("51", "Paper Moons", "Odd Lanterns", "Far Coast", 500)]
        apple.albums[500] = ("Far Coast", {"motionDetailSquare": "https://mvod.example/sq/master.m3u8"})
        size = len(apple.video)
        finder, _, clock = make(tmp_path, apple, cache_cap_bytes=int(size * 2.5))
        assert await finder.find_motion(*FIND) is not None  # two files
        cache = tmp_path / "motion"
        import os
        old = 1_000_000_000  # long ago: square oldest, then tall
        os.utime(cache / "100-square.mp4", (old, old))
        os.utime(cache / "100-tall.mp4", (old + 10, old + 10))
        art = await finder.find_motion("Paper Moons", "Odd Lanterns", "Far Coast", 200_000)
        assert art is not None and art.square == "500-square.mp4"
        left = sorted(p.name for p in cache.glob("*.mp4"))
        assert left == ["500-square.mp4"]  # oldest first; its album's other variant goes with it
        index = json.loads((cache / "index.json").read_text())
        assert "100" not in index["albums"]  # forgotten: looked up again when played
        assert finder.file_path("100-tall.mp4") is None

    run(go())


def test_backoff_after_an_error_then_retry(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        apple.fail["/search"] = 500
        assert await finder.find_motion(*FIND) is None
        n = len(apple.requests)
        clock.mono += 9 * 60
        assert await finder.find_motion(*FIND) is None and len(apple.requests) == n  # backing off
        clock.mono += 2 * 60
        del apple.fail["/search"]
        assert await finder.find_motion(*FIND) is not None

    run(go())


def test_cache_hits_still_work_while_backing_off(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        assert await finder.find_motion(*FIND) is not None
        finder.backoff_until = clock.mono + 600
        n = len(apple.requests)
        assert await finder.find_motion(*FIND) is not None and len(apple.requests) == n

    run(go())


@pytest.mark.parametrize("breakage", ["connect", "bad_json", "bad_page", "bad_master", "encrypted",
                                      "video_500", "too_big", "garbage_search"])
def test_never_raises(tmp_path, monkeypatch, breakage):
    async def go():
        apple = FakeApple()
        real = apple.handler

        def handler(request):
            url = str(request.url)
            if breakage == "bad_json" and "/search" in url:
                return httpx.Response(200, text="{not json")
            if breakage == "bad_page" and url.endswith("/us/browse"):
                return httpx.Response(200, text="<html>nothing</html>")
            if breakage == "bad_master" and url.endswith("master.m3u8"):
                return httpx.Response(200, text="#EXTM3U\n#EXT-X-STREAM-INF:CODECS=\"hvc1\",RESOLUTION=1x1\nx\n")
            if breakage == "video_500" and url.endswith("video.mp4"):
                return httpx.Response(500)
            if breakage == "garbage_search" and "/search" in url:
                return httpx.Response(200, json={"results": [1, 2]})
            return real(request)

        if breakage == "connect":
            apple.raise_on = "amp-api"
        if breakage == "encrypted":
            apple.media_key = True
        if breakage == "too_big":
            monkeypatch.setattr(M, "MAX_FILE_BYTES", 1000)
        finder, _, clock = make(tmp_path, apple)
        finder._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        assert await finder.find_motion(*FIND) is None
        assert not list((tmp_path / "motion").glob("*.part"))
        if breakage != "bad_master":  # HEVC-only: simply none, no error
            assert finder.backoff_until > clock.mono

    run(go())


def test_bad_inputs_and_empty_fields(tmp_path):
    async def go():
        finder, apple, _ = make(tmp_path)
        assert await finder.find_motion("", "Odd Lanterns", "Night Harbour", None) is None
        assert await finder.find_motion("Glass Rivers", "Odd Lanterns", "", None) is None
        assert apple.requests == []

    run(go())


def test_one_lookup_at_a_time(tmp_path):
    async def go():
        finder, apple, _ = make(tmp_path)
        active = 0
        peak = 0
        real = finder._find

        async def tracked(*a):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0.01)
            try:
                return await real(*a)
            finally:
                active -= 1

        finder._find = tracked
        await asyncio.gather(finder.find_motion(*FIND), finder.find_motion(*FIND))
        assert peak == 1

    run(go())


def test_file_path_rejects_traversal_and_unknown_names(tmp_path):
    async def go():
        finder, _, _ = make(tmp_path)
        await finder.find_motion(*FIND)
        cache = tmp_path / "motion"
        (cache / "999-square.mp4").write_bytes(b"x")  # on disk but not in the index
        for bad in ("../index.json", "..\\100-square.mp4", "index.json", "token.json",
                    "999-square.mp4", "100-square.mp4/..", "/etc/passwd", "100-other.mp4", ""):
            assert finder.file_path(bad) is None, bad
        assert finder.file_path("100-tall.mp4") == cache / "100-tall.mp4"

    run(go())


# -- the cover lookup's catalog search (coverlookup.py's second source) -------------
ART_TEMPLATE = "https://is1-ssl.mzstatic.com/image/thumb/Music/x/{w}x{h}bb.jpg"


def test_catalog_songs_are_every_song_the_search_answers(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        apple.songs = [song("12", "Glass Rivers", "Odd Lanterns", "Glass Rivers - Single", 101, dur=260_000),
                       song("11", "Glass Rivers", "Odd Lanterns", "Night Harbour", 100)]
        apple.songs[1]["attributes"]["artwork"] = {"url": ART_TEMPLATE, "width": 3000, "height": 3000}
        del apple.songs[1]["attributes"]["durationInMillis"]  # no length: kept for the cover lookup
        songs = await finder.catalog_songs(*FIND)
        # unmatched, in the catalog's order: coverlookup.catalog_rank decides
        assert [(s["name"], s["album"], s["album_id"], s["artwork"], s["duration_ms"]) for s in songs] == [
            ("Glass Rivers", "Glass Rivers - Single", "101", None, 260_000),
            ("Glass Rivers", "Night Harbour", "100", ART_TEMPLATE, None)]
        assert apple.count("/search") == 1 and apple.count("/albums/") == 0  # nothing downloaded

        apple.fail["/search"] = 500  # a failure: None ("can't ask"), and backs off like any other
        assert await finder.catalog_songs(*FIND) is None
        n = len(apple.requests)
        assert await finder.catalog_songs(*FIND) is None and len(apple.requests) == n

    run(go())


def test_motions_own_search_still_drops_songs_without_a_length(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        del apple.songs[0]["attributes"]["durationInMillis"]
        assert await finder.find_motion(*FIND) is None
        assert apple.count("/albums/") == 0

    run(go())


def test_catalog_songs_without_a_token_is_none(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        apple.fail["/us/browse"] = 500  # the web player page (and so its token) can't be had
        assert await finder.catalog_songs(*FIND) is None
        assert apple.count("amp-api") == 0

    run(go())


def test_the_token_is_fetched_once_for_requests_at_the_same_time(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        a, b = await asyncio.gather(finder.catalog_songs(*FIND), finder.catalog_songs(*FIND))
        assert a and b
        assert apple.count("/us/browse") == 1  # a cold start fetched the token once
        assert clock.sleeps and clock.sleeps[-1] == pytest.approx(M.CATALOG_MIN_INTERVAL_S)  # spaced

    run(go())


def test_a_token_refused_for_two_requests_is_refetched_once(tmp_path):
    """Both requests carry the old token and are refused; the first refetches,
    the second uses that new token instead of fetching again."""
    fresh = jwt({"iss": "AMPWebPlay", "iat": NOW, "exp": NOW + 80 * DAY, "n": 2})
    apple = FakeApple()
    revoked = {WEB_TOKEN}
    plain = apple.handler

    def handler(request):
        if request.url.path.startswith("/assets/") and apple.count("/us/browse") > 1:
            apple.requests.append(request)
            return httpx.Response(200, text=f'const t="{fresh}";')
        if request.url.host == "amp-api.music.apple.com" and                 request.headers["authorization"].split()[-1] in revoked:
            apple.requests.append(request)
            return httpx.Response(401)
        return plain(request)

    apple.handler = handler

    async def go():
        finder, _, clock = make(tmp_path, apple)
        await finder._get_token()  # the old token, as both requests start
        a, b = await asyncio.gather(finder.catalog_songs(*FIND), finder.catalog_songs(*FIND))
        assert a and b
        assert apple.count("/us/browse") == 2  # the first fetch, and one refetch
        assert finder._token == fresh

    run(go())


def test_a_catalog_song_without_a_length_reaches_the_cover_finder(tmp_path):
    """Through the real catalog parser: a song with no length, on the
    player's album, gives its cover when the public search misses."""
    import io

    from PIL import Image

    from afterglow import coverlookup as C

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 20, 30)).save(buf, "JPEG")
    image = buf.getvalue()

    def itunes(request):
        if request.url.host == "itunes.apple.com":
            return httpx.Response(200, json={"resultCount": 0, "results": []})
        if request.url.host == "is1-ssl.mzstatic.com":
            return httpx.Response(200, content=image)
        return httpx.Response(404)

    async def go():
        finder, apple, clock = make(tmp_path)
        apple.songs[0]["attributes"]["artwork"] = {"url": ART_TEMPLATE}
        del apple.songs[0]["attributes"]["durationInMillis"]
        covers = C.CoverFinder(transport=httpx.MockTransport(itunes), catalog=finder.catalog_songs)
        try:
            assert await covers.find("k", *FIND) == image
        finally:
            await covers.aclose()
            await finder.aclose()

    run(go())


def test_a_malformed_result_is_skipped_not_the_whole_answer(tmp_path):
    async def go():
        finder, apple, clock = make(tmp_path)
        bad = song("13", "Glass Rivers", "Odd Lanterns", "Night Harbour", 102)
        bad["relationships"] = {"albums": [{"id": "102"}]}  # a list where an object belongs
        no_attrs = {"id": "15", "attributes": ["not", "an", "object"]}
        apple.songs = [bad, no_attrs, *apple.songs]
        songs = await finder.catalog_songs(*FIND)
        assert [s["id"] for s in songs] == ["11"]
        assert await finder.find_motion(*FIND) is not None  # motion's own lookup too

    run(go())
