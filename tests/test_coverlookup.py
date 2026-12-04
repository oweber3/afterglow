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


# -- the Apple Music catalog, when the public search has no match ------------------
TEMPLATE = "https://is1-ssl.mzstatic.com/image/thumb/Music/cat/alog/{w}x{h}bb.jpg"
CAT600 = TEMPLATE.replace("{w}x{h}", "600x600")


def cat_song(name="Paper Lanterns", artist="The Made-Up Band", album="Night Garden",
             dur=215_000, artwork=TEMPLATE, album_id="1234"):
    return {"name": name, "artist": artist, "album": album, "duration_ms": dur,
            "album_id": album_id, "artwork": artwork, "score": 0.9}


class FakeCatalog:
    """Catalog stand-in (motion_art.MotionFinder.catalog_songs): answers `songs`
    (None: "can't ask", e.g. no web player token)."""

    def __init__(self, songs=None):
        self.songs = songs
        self.calls = []

    async def __call__(self, title, artist, album, duration_ms):
        self.calls.append((title, artist, album, duration_ms))
        return self.songs


def cat_finder(api, catalog):
    return C.CoverFinder(transport=httpx.MockTransport(api), clock=lambda: 0.0, catalog=catalog)


def test_the_catalog_finds_a_cover_the_search_misses(caplog):
    caplog.set_level("INFO", logger="afterglow.cover")
    api = FakeApi(results=RESULTS[:1])  # the search doesn't have the song
    catalog = FakeCatalog([cat_song()])
    assert find(cat_finder(api, catalog)) == IMAGE
    assert catalog.calls == [("Paper Lanterns", "The Made-Up Band", "Night Garden", 215_500)]
    assert [str(r.url).split("?")[0] for r in api.requests] == [C.SEARCH_URL, CAT600]
    found = [r.getMessage() for r in caplog.records if "found" in r.getMessage()]
    assert found == ["cover lookup: found Paper Lanterns \u2014 The Made-Up Band (Night Garden) "
                     "via the Apple Music catalog"]


def test_the_search_source_is_logged_and_the_catalog_is_not_asked(caplog):
    caplog.set_level("INFO", logger="afterglow.cover")
    api = FakeApi()
    catalog = FakeCatalog([cat_song()])
    assert find(cat_finder(api, catalog)) == IMAGE
    assert catalog.calls == [] and len(api.requests) == 2  # one search, one download
    assert any(r.getMessage().endswith("via the iTunes search") for r in caplog.records)


def test_without_a_token_the_catalog_changes_nothing():
    for catalog in (None, FakeCatalog(None), FakeCatalog([])):
        api = FakeApi(results=RESULTS[:1])
        assert find(cat_finder(api, catalog)) is None
        assert len(api.requests) == 1  # the search only, as without the catalog

    async def broken(*args):
        raise RuntimeError("catalog broke")

    api = FakeApi(results=RESULTS[:1])
    assert find(cat_finder(api, broken)) is None and len(api.requests) == 1


def test_the_catalog_match_is_as_strict_as_the_search():
    single = cat_song(album="Paper Lanterns - Single", dur=250_000)  # another release's length
    stranger = cat_song(artist="Nobody We Know")
    renamed = cat_song(name="Something Else Entirely")
    for wrong in (single, stranger, renamed):
        api = FakeApi(results=RESULTS[:1])
        assert find(cat_finder(api, FakeCatalog([wrong]))) is None, wrong
        assert len(api.requests) == 1  # no image fetched
    # the album's recording after the single: that one is used
    api = FakeApi(results=RESULTS[:1])
    assert find(cat_finder(api, FakeCatalog([single, cat_song()]))) == IMAGE
    assert str(api.requests[-1].url) == CAT600
    # no length from the catalog: title and artist decide
    api = FakeApi(results=RESULTS[:1])
    assert find(cat_finder(api, FakeCatalog([cat_song(dur=None)]))) == IMAGE


def test_the_catalog_cover_without_artwork_comes_from_the_album_lookup():
    api = FakeApi(results=RESULTS[:1])
    api.routes[C.LOOKUP_URL] = httpx.Response(200, json={"resultCount": 1, "results": [
        {"collectionId": 1234, "collectionName": "Night Garden", "artworkUrl100": ART100}]})
    assert find(cat_finder(api, FakeCatalog([cat_song(artwork=None)]))) == IMAGE
    lookup, image = api.requests[1:]
    assert str(lookup.url) == C.LOOKUP_URL + "?id=1234"
    assert str(image.url) == ART600


def test_catalog_artwork_must_be_an_apple_image_url():
    assert C.catalog_art_url(TEMPLATE) == CAT600
    assert C.catalog_art_url("https://is1-ssl.mzstatic.com/a/{w}x{h}{c}.{f}") == \
        "https://is1-ssl.mzstatic.com/a/600x600bb.jpg"
    assert C.catalog_art_url("http://is1-ssl.mzstatic.com/a/{w}x{h}bb.jpg") is None
    assert C.catalog_art_url("https://evil.example/a/{w}x{h}bb.jpg") is None
    assert C.catalog_art_url("https://is1-ssl.mzstatic.com/a/{w}x{h}{x}.jpg") is None
    assert C.catalog_art_url(None) is None
    api = FakeApi(results=RESULTS[:1])  # an off-Apple artwork URL is never fetched
    bad = cat_song(artwork="https://evil.example/{w}x{h}bb.jpg", album_id=None)
    assert find(cat_finder(api, FakeCatalog([bad]))) is None
    assert all(r.url.host != "evil.example" for r in api.requests)


def rank_of(song, album="Night Garden", dur=215_000, title="Paper Lanterns"):
    return C.catalog_rank(song, title, "The Made-Up Band", album, dur)


def test_the_catalog_needs_the_same_title_not_a_near_one():
    # "Home Again" contains "Home": the lyrics scoring calls that close; the catalog path does not
    home_again = cat_song(name="Home Again", artist="The Made-Up Band", album="Night Garden")
    api = FakeApi(results=[])
    assert find(cat_finder(api, FakeCatalog([home_again])), title="Home") is None
    assert len(api.requests) == 1
    assert rank_of(home_again, title="Home") == 0
    assert rank_of(cat_song(name="Home"), title="Home") > 0
    # only noise apart: case, punctuation, "(feat. X)", "- Remastered", "[Explicit]"
    for same in ("paper lanterns", "Paper Lanterns (feat. Someone Else)", "Paper Lanterns - Remastered 2011",
                 "Paper Lanterns [Explicit]", "Paper-Lanterns!"):
        assert rank_of(cat_song(name=same)) > 0, same
    for other in ("Paper Lanterns Reprise", "Paper Lanterns (Live)", "Paper", "Lanterns",
                  "Paper Lanterns (Stereo Live)", "Paper Lanterns - Acoustic Remastered",
                  "Paper Lanterns [Demo] [Explicit]"):
        assert rank_of(cat_song(name=other)) == 0, other
    # the same version words on both sides: the same song
    assert rank_of(cat_song(name="Paper Lanterns (Live)"), title="Paper Lanterns (Live)") > 0


def test_the_catalog_needs_the_same_artist():
    rank = lambda a: rank_of(cat_song(artist=a))
    assert rank("the made-up band") > 0
    assert rank("The Made-Up Band feat. A Friend") > 0  # a guest
    assert rank("The Made-Up Band with Friends") > 0
    assert rank("The Made-Up Band x Someone") > 0
    assert rank("The Made-Up Band & A Friend") == 0  # "&" may be one name: not split
    assert rank("The Made-Up Bandits") == 0
    assert rank("Made-Up") == 0
    assert rank("Someone feat. The Made-Up Band") == 0  # another lead artist
    assert not C._same_artist("Earth", "Earth, Wind & Fire")
    assert not C._same_artist("Earth, Wind & Fire", "Earth")
    assert C._same_artist("Earth, Wind & Fire feat. A Guest", "Earth, Wind & Fire")
    assert not C._same_artist("Sandy Waxwing", "S")
    assert not C._same_artist("Max Wax", "Max")  # "x" inside a word doesn't split


def test_the_catalog_prefers_the_players_album():
    other = cat_song(album="Greatest Made-Up Hits", artwork=TEMPLATE.replace("cat/alog", "other"))
    same = cat_song()
    api = FakeApi(results=[])
    assert find(cat_finder(api, FakeCatalog([other, same]))) == IMAGE
    assert str(api.requests[-1].url) == CAT600  # the same album's, though listed second
    # another album only with both lengths known and equal
    assert 0 < rank_of(other) < rank_of(same)
    assert rank_of({**other, "duration_ms": None}) == 0
    assert rank_of(other, dur=None) == 0
    # albums that differ only by edition words count as the same
    assert rank_of(cat_song(album="Night Garden (Deluxe Edition)", dur=None)) > 0
    # no album from the player: title, artist and length decide
    assert rank_of(other, album="") > 0


def test_the_exact_album_with_its_length_beats_a_similar_album_without_one():
    live = cat_song(album="Night Garden Live", dur=None, artwork=TEMPLATE.replace("cat/alog", "live"))
    exact = cat_song()
    assert rank_of(exact) > rank_of(live) > 0
    assert rank_of(exact) > rank_of(cat_song(dur=None)) > rank_of(live)
    api = FakeApi(results=[])
    assert find(cat_finder(api, FakeCatalog([live, exact]))) == IMAGE
    assert str(api.requests[-1].url) == CAT600


def test_no_album_and_no_length_is_rejected_when_the_player_gives_an_album():
    bare = cat_song(album="", dur=None)
    assert rank_of(bare) == 0
    assert rank_of(cat_song(album="")) > 0  # with a matching length: kept
    assert rank_of(bare, album="") > 0  # the player gives no album either


def test_a_template_with_a_port_is_refused_and_the_next_source_is_tried():
    assert C.catalog_art_url("https://is1-ssl.mzstatic.com:bad/a/{w}x{h}bb.jpg") is None
    assert C.catalog_art_url("https://is1-ssl.mzstatic.com:8443/a/{w}x{h}bb.jpg") is None
    assert not C.image_host_ok("https://is1-ssl.mzstatic.com:443/a.jpg")
    assert not C.search_host_ok("https://itunes.apple.com:444/search")
    # an image that fails to download: the album lookup, then the next song
    api = FakeApi(results=[])
    api.routes[CAT600] = httpx.Response(500)
    api.routes[C.LOOKUP_URL] = httpx.Response(200, json={"results": [{"artworkUrl100": ART100}]})
    assert find(cat_finder(api, FakeCatalog([cat_song()]))) == IMAGE
    assert str(api.requests[-1].url) == ART600
    api = FakeApi(results=[])
    second = TEMPLATE.replace("cat/alog", "second")
    api.routes[CAT600] = httpx.Response(500)
    assert find(cat_finder(api, FakeCatalog([cat_song(album_id=None), cat_song(artwork=second)]))) == IMAGE
    assert str(api.requests[-1].url) == second.replace("{w}x{h}", "600x600")


def test_a_malformed_artwork_template_falls_through():
    broken = cat_song(artwork="https://[is1-ssl.mzstatic.com/a/{w}x{h}bb.jpg", album_id="1234")
    assert C.catalog_art_url(broken["artwork"]) is None  # no exception
    api = FakeApi(results=[])
    api.routes[C.LOOKUP_URL] = httpx.Response(200, json={"results": [{"artworkUrl100": ART100}]})
    assert find(cat_finder(api, FakeCatalog([broken]))) == IMAGE  # its album's cover instead
    assert str(api.requests[-1].url) == ART600

    no_album = cat_song(artwork="https://[broken/{w}x{h}bb.jpg", album_id=None)
    api = FakeApi(results=[])
    assert find(cat_finder(api, FakeCatalog([no_album, cat_song()]))) == IMAGE  # the next song's
    assert str(api.requests[-1].url) == CAT600
