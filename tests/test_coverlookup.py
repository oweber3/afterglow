"""The online cover lookup (afterglow/coverlookup.py) against a fake iTunes
Search API (httpx.MockTransport): no network. Songs are made up."""

from __future__ import annotations

import asyncio

import httpx

from afterglow import coverlookup as C

ART100 = "https://is1-ssl.mzstatic.com/image/thumb/Music/aa/bb/cc/source/100x100bb.jpg"
RESULTS = [
    {"trackName": "Something Else", "artistName": "Other Folk", "collectionName": "Elsewhere",
     "trackTimeMillis": 200_000, "artworkUrl100": "https://is1-ssl.mzstatic.com/x/100x100bb.jpg"},
    {"trackName": "Paper Lanterns", "artistName": "The Made-Up Band", "collectionName": "Night Garden",
     "trackTimeMillis": 215_000, "artworkUrl100": ART100},
]
IMAGE = b"\xff\xd8 made-up cover"


class FakeApi:
    def __init__(self, results=RESULTS, fail=False):
        self.results, self.fail = results, fail
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail:
            raise httpx.ConnectError("offline")
        if request.url.host == "itunes.apple.com":
            return httpx.Response(200, json={"resultCount": len(self.results), "results": self.results})
        if request.url.path.endswith("/600x600bb.jpg"):
            return httpx.Response(200, content=IMAGE)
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
    assert str(image.url) == ART100.replace("100x100bb", "600x600bb")


def test_a_found_cover_is_remembered_by_track():
    api = FakeApi()
    f, _ = finder(api)
    assert find(f) == IMAGE and find(f) == IMAGE
    assert len(api.requests) == 2  # one search, one download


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


def test_only_apple_image_urls_are_used():
    assert C.art_url("http://is1-ssl.mzstatic.com/a/100x100bb.jpg") is None
    assert C.art_url("https://evil.example/a/100x100bb.jpg") is None
    assert C.art_url("https://is5.mzstatic.com/a/b/100x100bb.png") == "https://is5.mzstatic.com/a/b/600x600bb.png"


def test_a_different_song_is_not_matched():
    assert C.best_match(RESULTS, "Lantern Song", "Nobody We Know", "", None) is None
    assert C.best_match(RESULTS, "Paper Lanterns", "The Made-Up Band", "", 215_000) is RESULTS[1]
