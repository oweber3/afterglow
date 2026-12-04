"""The online cover lookup (afterglow/coverlookup.py) against a fake iTunes
Search API (httpx.MockTransport): no network. Songs are made up."""

from __future__ import annotations

import asyncio
import io

import httpx
from PIL import Image

from afterglow import coverlookup as C

ART100 = "https://is1-ssl.mzstatic.com/image/thumb/Music/aa/bb/cc/source/100x100bb.jpg"
ART600 = ART100.replace("100x100bb", "600x600bb")
RESULTS = [
    {"trackName": "Something Else", "artistName": "Other Folk", "collectionName": "Elsewhere",
     "trackTimeMillis": 200_000, "artworkUrl100": "https://is1-ssl.mzstatic.com/x/100x100bb.jpg"},
    {"trackName": "Paper Lanterns", "artistName": "The Made-Up Band", "collectionName": "Night Garden",
     "trackTimeMillis": 215_000, "artworkUrl100": ART100},
]


def jpeg(color=(40, 40, 200), size=8):
    buf = io.BytesIO()
    Image.new("RGB", (size, size), color).save(buf, "JPEG")
    return buf.getvalue()


IMAGE = jpeg()


class FakeApi:
    """The search answers RESULTS; any 600 px image URL answers `image`.
    `routes` (url -> response) override both."""

    def __init__(self, results=RESULTS, fail=False, image=IMAGE):
        self.results, self.fail, self.image = results, fail, image
        self.routes: dict[str, httpx.Response] = {}
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail:
            raise httpx.ConnectError("offline")
        url = str(request.url).split("?")[0]
        if url in self.routes:
            return self.routes[url]
        if request.url.host == "itunes.apple.com":
            return httpx.Response(200, json={"resultCount": len(self.results), "results": self.results})
        if request.url.path.endswith("/600x600bb.jpg"):
            return httpx.Response(200, content=self.image)
        return httpx.Response(404)


def finder(api, clock=None):
    clock = clock or {"now": 0.0}
    f = C.CoverFinder(transport=httpx.MockTransport(api), clock=lambda: clock["now"])
    return f, clock


def find(f, key="t1", title="Paper Lanterns", artist="The Made-Up Band", album="Night Garden", dur=215_500):
    return asyncio.run(f.find(key, title, artist, album, dur))


def test_the_best_match_is_downloaded_at_600_px():
    api = FakeApi()
    f, _ = finder(api)
    assert find(f) == IMAGE
    search, image = api.requests
    assert search.url.params["entity"] == "song"
    assert search.url.params["term"] == "The Made-Up Band Paper Lanterns"  # only the song, nothing else
    assert "Cookie" not in search.headers and "Authorization" not in search.headers
    assert str(image.url) == ART600


def test_a_found_cover_is_remembered_by_key():
    api = FakeApi()
    f, _ = finder(api)
    assert find(f) == IMAGE and find(f) == IMAGE
    assert len(api.requests) == 2  # one search, one download
    assert find(f, key="t1|180000") == IMAGE and len(api.requests) == 4  # another key asks again


def test_no_match_is_a_miss_remembered_only_briefly():
    api = FakeApi(results=RESULTS[:1])
    f, clock = finder(api)
    assert find(f) is None
    assert find(f) is None and len(api.requests) == 1  # not asked again at once
    clock["now"] += C.MISS_TTL_S + 1
    api.results = RESULTS
    assert find(f) == IMAGE  # asked again later, and found


def test_a_network_failure_recovers():
    api = FakeApi(fail=True)
    f, clock = finder(api)
    assert find(f) is None
    clock["now"] += C.ERROR_TTL_S + 1
    api.fail = False
    assert find(f) == IMAGE


def test_a_corrupt_image_is_an_error_not_a_cover():
    api = FakeApi(image=IMAGE[: len(IMAGE) // 2])  # cut short, as a dropped connection leaves it
    f, clock = finder(api)
    assert find(f) is None
    assert find(f) is None and len(api.requests) == 2  # waits out the error window
    clock["now"] += C.ERROR_TTL_S + 1
    api.image = IMAGE
    assert find(f) == IMAGE


def test_redirects_are_followed_only_within_apples_https_hosts():
    api = FakeApi()
    other = "https://is2-ssl.mzstatic.com/image/elsewhere/600x600bb.jpg"
    api.routes[ART600] = httpx.Response(302, headers={"location": other})
    f, _ = finder(api)
    assert find(f) == IMAGE  # an Apple image host to another: followed
    assert str(api.requests[-1].url) == other

    for bad in ("http://is2-ssl.mzstatic.com/x/600x600bb.jpg", "https://evil.example/600x600bb.jpg"):
        api = FakeApi()
        api.routes[ART600] = httpx.Response(302, headers={"location": bad})
        f, _ = finder(api)
        assert find(f) is None
        assert all(r.url.host != "evil.example" and r.url.scheme == "https" for r in api.requests)

    api = FakeApi()  # the search redirected off Apple
    api.routes[C.SEARCH_URL] = httpx.Response(301, headers={"location": "https://evil.example/search"})
    f, _ = finder(api)
    assert find(f) is None and len(api.requests) == 1


def test_an_oversized_image_is_dropped_while_it_streams(monkeypatch):
    monkeypatch.setattr(C, "MAX_ART_BYTES", 1000)
    read = {"bytes": 0}

    async def chunks():
        for _ in range(100):  # 100 kB, with no length header
            read["bytes"] += 1000
            yield b"\0" * 1000

    api = FakeApi()
    api.routes[ART600] = httpx.Response(200, content=chunks())
    f, _ = finder(api)
    assert find(f) is None
    assert read["bytes"] <= 3000  # stopped soon after the cap, not read to the end

    api = FakeApi(image=jpeg(size=64))
    api.routes[ART600] = httpx.Response(200, content=b"\0" * 5000, headers={"content-length": "5000"})
    f, _ = finder(api)
    assert find(f) is None  # a declared length past the cap isn't read at all


def test_the_memory_cache_has_a_byte_budget(monkeypatch):
    monkeypatch.setattr(C, "KEEP_BYTES", 3 * len(IMAGE))
    f, _ = finder(FakeApi())
    for i in range(6):
        assert find(f, key=f"t{i}") == IMAGE
    assert len(f._found) == 3 and f._found_bytes == 3 * len(IMAGE)
    assert list(f._found) == ["t3", "t4", "t5"]  # the oldest went first


def test_only_apple_image_urls_are_used():
    assert C.art_url("http://is1-ssl.mzstatic.com/a/100x100bb.jpg") is None
    assert C.art_url("https://evil.example/a/100x100bb.jpg") is None
    assert C.art_url("https://is5.mzstatic.com/a/b/100x100bb.png") == "https://is5.mzstatic.com/a/b/600x600bb.png"


def test_the_match_uses_album_and_duration():
    assert C.best_match(RESULTS, "Lantern Song", "Nobody We Know", "", None) is None
    assert C.best_match(RESULTS, "Paper Lanterns", "The Made-Up Band", "", 215_000) is RESULTS[1]
    live = {**RESULTS[1], "collectionName": "Live at the Made-Up Hall", "trackTimeMillis": 260_000,
            "artworkUrl100": "https://is1-ssl.mzstatic.com/live/100x100bb.jpg"}
    # the studio song: its length rules the live recording out
    assert C.best_match([live, RESULTS[1]], "Paper Lanterns", "The Made-Up Band", "Night Garden", 215_000) is RESULTS[1]
    same_length_live = {**live, "trackTimeMillis": 215_000}
    # same length: the album decides
    assert C.best_match([same_length_live, RESULTS[1]], "Paper Lanterns", "The Made-Up Band",
                        "Night Garden", 215_000) is RESULTS[1]
