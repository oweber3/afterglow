"""A song's cover from Apple's public iTunes Search API, for when the player
gives none.

Apple Music on a Mac reports `count of artworks` = 0 for many streamed songs
whose cover isn't in its local artwork cache (seen for 48 s and longer; after
the Mac sleeps and Afterglow restarts, for nearly every song). Windows' media
controls can have no thumbnail too. The engine then asks this module.

Only the song's title and artist go out (as the search term); no account,
token, cookie or anything about the user. Matching reuses the lyrics lookup's
scoring (afterglow/lyrics.py score_candidate: title, artist, album and, when
known, duration).

Some songs in Apple's catalogue are missing from the public search, or only
their single (a different length, so rejected) is found. When the search has
no acceptable match and a `catalog` is given (the engine passes the motion
artwork module's Apple Music catalog search, motion_art.MotionFinder.
catalog_songs, which uses the web player's public token), the song is looked
up there with stricter rules (catalog_rank: the same title, the same artist,
the same length when both are known, and the same album preferred), and its
cover taken from the catalog's
artwork URL (or, without one, from itunes.apple.com/lookup?id=<album>). No
catalog, or it can't answer: a miss, as without it.

Every request made here goes only to Apple over https: the search and lookup
to itunes.apple.com, images to *.mzstatic.com. Redirects are followed by hand,
each hop checked against the same rule. Images are read in a stream and
dropped past MAX_ART_BYTES, and must decode (Pillow) before they count.

Public API:

    finder = CoverFinder(catalog=None)
    data = await finder.find(key, title, artist, album, duration_ms)  # bytes | None
    await finder.aclose()

`find` never raises (except asyncio.CancelledError). Covers found are kept in
memory by `key` (the engine passes its track id and the duration), at most
KEEP covers and KEEP_BYTES in all; a miss or an error is remembered only for
MISS_TTL_S / ERROR_TTL_S, so a later ask looks again.
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable
from urllib.parse import urljoin, urlparse

import httpx

from .lyrics import (DURATION_TOLERANCE_MS, MATCH_THRESHOLD, USER_AGENT, TrackQuery, _normalize,
                     _similarity, clean_title, score_candidate)

log = logging.getLogger("afterglow.cover")

SEARCH_URL = "https://itunes.apple.com/search"
LOOKUP_URL = "https://itunes.apple.com/lookup"
SEARCH_HOST = "itunes.apple.com"
IMAGE_HOST_SUFFIX = ".mzstatic.com"
SEARCH_LIMIT = 10
ART_SIZE = "600x600bb"
REQUEST_TIMEOUT_S = 8.0
MAX_REDIRECTS = 3
MAX_SEARCH_BYTES = 1024 * 1024
MAX_ART_BYTES = 5 * 1024 * 1024
MISS_TTL_S = 120.0    # "no match": asked again after this
ERROR_TTL_S = 30.0    # network, HTTP or image error: asked again after this
KEEP = 64             # covers kept in memory...
KEEP_BYTES = 32 * 1024 * 1024  # ...and at most this much in all


class RequestFailed(Exception):
    """A request that failed (network, HTTP status, size, redirect, bad data)."""


def search_host_ok(url: str) -> bool:
    try:
        u = urlparse(url)
        return u.scheme == "https" and u.hostname == SEARCH_HOST and u.port is None
    except ValueError:  # e.g. an unmatched "[" (urlparse takes it for an IPv6 address)
        return False


def image_host_ok(url: str) -> bool:
    try:
        u = urlparse(url)
        return u.scheme == "https" and (u.hostname or "").endswith(IMAGE_HOST_SUFFIX) and u.port is None
    except ValueError:  # also a port that isn't a number
        return False


def art_url(artwork_url_100: str) -> str | None:
    """The search result's 100 px artwork URL at ART_SIZE; None unless it is an
    https URL on Apple's image servers."""
    if not isinstance(artwork_url_100, str) or not image_host_ok(artwork_url_100):
        return None
    head, sep, tail = artwork_url_100.rpartition("/")
    if not sep or "x" not in tail:
        return None
    ext = tail.rsplit(".", 1)[-1] if "." in tail else "jpg"
    return f"{head}/{ART_SIZE}.{ext}"


def catalog_art_url(template: Any) -> str | None:
    """A catalog artwork URL template ("https://.../{w}x{h}bb.jpg") at
    ART_SIZE; None unless it becomes an https URL on Apple's image servers."""
    if not isinstance(template, str) or "{w}" not in template or "{h}" not in template:
        return None
    w, h = ART_SIZE.split("bb")[0].split("x")
    url = (template.replace("{w}", w).replace("{h}", h)
           .replace("{c}", "bb").replace("{f}", "jpg"))
    if "{" in url or "}" in url or not image_host_ok(url):
        return None
    return url


_VERSION_WORDS = re.compile(r"\b(live|acoustic|demo|remix(?:ed)?|instrumental|reprise)\b", re.IGNORECASE)


def _same_title(a: str, b: str) -> bool:
    """Equal once case, punctuation and clean_title's noise ("(feat. X)",
    "- Remastered 2011", "[Explicit]", "- Single Version") are set aside:
    those name the same song. "Home" and "Home Again" are not the same, and
    words naming another version (live, acoustic, demo, remix, instrumental,
    reprise) must match even where clean_title would drop them ("(Stereo Live)")."""
    words = lambda t: sorted(w.lower() for w in _VERSION_WORDS.findall(t))
    if words(a) != words(b):
        return False
    return bool(_normalize(clean_title(a))) and _normalize(clean_title(a)) == _normalize(clean_title(b))


# Only clear guest joiners: "&", "," and "and" are often part of one name
# ("Earth, Wind & Fire").
_ARTIST_SPLIT = re.compile(r"\s+(?:feat\.?|ft\.?|featuring|with|x)\s+", re.IGNORECASE)


def _same_artist(a: str, b: str) -> bool:
    """Equal once case and punctuation are set aside, or one side is the
    other plus a guest ("A feat. B", "A with B", "A x B" for "A").
    "Earth" is not "Earth, Wind & Fire"; "Made-Up" is not "The Made-Up Band"."""
    na, nb = _normalize(a), _normalize(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    first = lambda s: _normalize(_ARTIST_SPLIT.split(s, 1)[0])
    return first(a) == nb or first(b) == na


def catalog_rank(song: dict[str, Any], title: str, artist: str, album: str,
                 duration_ms: int | None) -> int:
    """How well a catalog song matches, stricter than the search's scoring
    (the catalog answers loosely, and a near title there is another song):
    0 rejected; higher is better: the player's album exactly, then a
    similar album name, then an unknown album, then another album; within
    each, a song whose length is known (and equal) first.

    Always: the same title (_same_title) and artist (_same_artist), and the
    same length (within DURATION_TOLERANCE_MS) when both are known. A song
    with no length is taken only from the same album, or when the player
    gives no album; when the player gives one, a song with neither album nor
    length is rejected."""
    dur = song.get("duration_ms")
    dur = dur if isinstance(dur, int) and not isinstance(dur, bool) and dur > 0 else None
    if not _same_title(title, str(song.get("name") or "")) or \
            not _same_artist(artist, str(song.get("artist") or "")):
        return 0
    both = bool(duration_ms) and dur is not None
    if both and abs(dur - duration_ms) > DURATION_TOLERANCE_MS:
        return 0
    cand_album = str(song.get("album") or "")
    bonus = 1 if both else 0
    if not album.strip():
        return 3 + bonus
    if not cand_album.strip():
        return 3 + bonus if both else 0
    if _normalize(clean_title(album)) == _normalize(clean_title(cand_album)):
        return 7 + bonus
    if _similarity(clean_title(album), clean_title(cand_album)) >= 0.85:
        return 5 + bonus
    return 1 + bonus if both else 0


def best_match(results: list[Any], title: str, artist: str, album: str,
               duration_ms: int | None) -> dict[str, Any] | None:
    """The search result that best matches the song (score >= MATCH_THRESHOLD), or None."""
    wanted = TrackQuery(title, artist, album, duration_ms)
    best, best_score = None, 0.0
    for r in results:
        if not isinstance(r, dict) or not r.get("artworkUrl100"):
            continue
        dur = r.get("trackTimeMillis")
        cand = TrackQuery(str(r.get("trackName") or ""), str(r.get("artistName") or ""),
                          str(r.get("collectionName") or ""),
                          int(dur) if isinstance(dur, (int, float)) and dur > 0 else None)
        score = score_candidate(wanted, cand)
        if score >= MATCH_THRESHOLD and score > best_score:
            best, best_score = r, score
    return best


def image_ok(data: bytes) -> bool:
    """Does `data` decode as an image? (Pillow; a truncated or corrupt body doesn't.)"""
    from PIL import Image

    try:
        with Image.open(io.BytesIO(data)) as img:
            img.load()
        return True
    except Exception:
        return False


# catalog(title, artist, album, duration_ms) -> matching songs, best first
# (dicts with "name", "artist", "album", "duration_ms", "album_id", "artwork"), or None when
# the catalog can't be asked; like motion_art.MotionFinder.catalog_songs.
Catalog = Callable[[str, str, str, "int | None"], Awaitable["list[dict[str, Any]] | None"]]


class CoverFinder:
    def __init__(self, *, client: httpx.AsyncClient | None = None,
                 transport: httpx.AsyncBaseTransport | None = None,
                 clock: Callable[[], float] = time.monotonic,
                 catalog: Catalog | None = None) -> None:
        self._catalog = catalog
        self._client = client
        self._own_client = client is None
        self._transport = transport
        self._clock = clock
        self._found: OrderedDict[str, bytes] = OrderedDict()
        self._found_bytes = 0
        self._missed: dict[str, float] = {}  # key -> clock() when it may be asked again

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(REQUEST_TIMEOUT_S), follow_redirects=False,
                transport=self._transport, headers={"User-Agent": USER_AGENT})
        return self._client

    async def aclose(self) -> None:
        if self._own_client and self._client is not None:
            client, self._client = self._client, None
            await client.aclose()

    async def find(self, key: str, title: str, artist: str, album: str,
                   duration_ms: int | None) -> bytes | None:
        if key in self._found:
            self._found.move_to_end(key)
            return self._found[key]
        until = self._missed.get(key)
        if until is not None and self._clock() < until:
            return None
        try:
            data, ttl = await self._lookup(title, artist, album, duration_ms)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # never let a cover lookup break anything
            log.info("cover lookup failed for %s — %s: %r", title, artist, e)
            data, ttl = None, ERROR_TTL_S
        if data is None:
            self._missed[key] = self._clock() + ttl
            if len(self._missed) > 4 * KEEP:
                now = self._clock()
                self._missed = {k: t for k, t in self._missed.items() if t > now}
            return None
        self._missed.pop(key, None)
        self._remember(key, data)
        return data

    def _remember(self, key: str, data: bytes) -> None:
        old = self._found.pop(key, None)
        if old is not None:
            self._found_bytes -= len(old)
        self._found[key] = data
        self._found_bytes += len(data)
        while len(self._found) > 1 and (len(self._found) > KEEP or self._found_bytes > KEEP_BYTES):
            _, dropped = self._found.popitem(last=False)
            self._found_bytes -= len(dropped)

    async def _get(self, url: str, params: dict[str, Any] | None, host_ok: Callable[[str], bool],
                   max_bytes: int) -> bytes:
        """GET `url` (redirects followed by hand, every hop must pass `host_ok`),
        streaming the body and giving up past `max_bytes`. Raises RequestFailed."""
        client = self._http()
        for _ in range(MAX_REDIRECTS + 1):
            if not host_ok(url):
                raise RequestFailed(f"not an allowed address: {urlparse(url).scheme}://{urlparse(url).hostname}")
            try:
                async with client.stream("GET", url, params=params) as resp:
                    if resp.is_redirect:
                        location = resp.headers.get("location", "")
                        url, params = urljoin(str(resp.url), location), None
                        continue
                    if resp.status_code != 200:
                        raise RequestFailed(f"HTTP {resp.status_code}")
                    declared = resp.headers.get("content-length", "")
                    if declared.isdigit() and int(declared) > max_bytes:
                        raise RequestFailed(f"too big ({declared} bytes)")
                    body = bytearray()
                    async for chunk in resp.aiter_bytes():
                        body += chunk
                        if len(body) > max_bytes:
                            raise RequestFailed(f"too big (over {max_bytes} bytes)")
                    return bytes(body)
            except httpx.HTTPError as e:
                raise RequestFailed(repr(e)) from None
        raise RequestFailed("too many redirects")

    async def _lookup(self, title: str, artist: str, album: str,
                      duration_ms: int | None) -> tuple[bytes | None, float]:
        """(cover bytes or None, how long a None is remembered)."""
        import json

        term = " ".join(p for p in (artist.strip(), clean_title(title)) if p)
        if not term:
            return None, MISS_TTL_S
        try:
            raw = await self._get(SEARCH_URL, {"term": term, "entity": "song", "limit": SEARCH_LIMIT},
                                  search_host_ok, MAX_SEARCH_BYTES)
            results = json.loads(raw).get("results") or []
        except RequestFailed as e:
            log.info("cover lookup: search failed (%s)", e)
            return None, ERROR_TTL_S
        except (ValueError, AttributeError):
            log.info("cover lookup: search answer was not JSON")
            return None, ERROR_TTL_S
        match = best_match(results if isinstance(results, list) else [], title, artist, album, duration_ms)
        url = art_url(match["artworkUrl100"]) if match else None
        source = "iTunes search"
        if url is None and self._catalog is not None:
            data, found = await self._from_catalog(title, artist, album, duration_ms)
            if data is not None and found is not None:
                log.info("cover lookup: found %s — %s (%s) via the Apple Music catalog",
                         found.get("trackName"), found.get("artistName"), found.get("collectionName"))
                return data, 0.0
        if url is None or match is None:
            log.info("cover lookup: no match for %s — %s", title, artist)
            return None, MISS_TTL_S
        try:
            data = await self._get(url, None, image_host_ok, MAX_ART_BYTES)
        except RequestFailed as e:
            log.info("cover lookup: image download failed (%s)", e)
            return None, ERROR_TTL_S
        if not data or not await asyncio.to_thread(image_ok, data):
            log.info("cover lookup: the image for %s — %s did not decode", title, artist)
            return None, ERROR_TTL_S
        log.info("cover lookup: found %s — %s (%s) via the %s", match.get("trackName"),
                 match.get("artistName"), match.get("collectionName"), source)
        return data, 0.0

    async def _from_catalog(self, title: str, artist: str, album: str,
                            duration_ms: int | None) -> tuple[bytes | None, dict[str, Any] | None]:
        """(cover image, the song as a search-style result) from the catalog's
        best match (catalog_rank) whose cover downloads and decodes, or (None,
        None). A song's artwork that fails falls back to its album's, then to
        the next song."""
        assert self._catalog is not None
        try:
            songs = await self._catalog(title, artist, album, duration_ms)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # the catalog shouldn't raise; never let it break the lookup
            log.info("cover lookup: catalog search failed (%r)", e)
            return None, None
        ranked = []
        for song in songs if isinstance(songs, list) else []:
            if isinstance(song, dict):
                rank = catalog_rank(song, title, artist, album, duration_ms)
                if rank:
                    ranked.append((rank, song))
        ranked.sort(key=lambda r: -r[0])  # stable: the catalog's order within a rank
        for _, song in ranked:
            try:
                data = await self._catalog_song_art(song)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # one odd song never ends the search
                log.info("cover lookup: a catalog song's cover was unusable (%r)", e)
                continue
            if data is not None:
                return data, {"trackName": song.get("name"), "artistName": song.get("artist"),
                             "collectionName": song.get("album")}
        return None, None

    async def _image(self, url: str | None) -> bytes | None:
        """The image at `url` if it downloads (image_host_ok) and decodes; else None."""
        if url is None:
            return None
        try:
            data = await self._get(url, None, image_host_ok, MAX_ART_BYTES)
        except RequestFailed as e:
            log.info("cover lookup: catalog image download failed (%s)", e)
            return None
        return data if data and await asyncio.to_thread(image_ok, data) else None

    async def _catalog_song_art(self, song: dict[str, Any]) -> bytes | None:
        """The cover image for a catalog song: from its artwork template, else
        its album's from itunes.apple.com/lookup; None if neither works."""
        import json

        try:
            data = await self._image(catalog_art_url(song.get("artwork")))
        except ValueError:
            data = None
        if data is not None:
            return data
        url = None
        album_id = str(song.get("album_id") or "")
        if album_id.isdigit():
            try:
                raw = await self._get(LOOKUP_URL, {"id": album_id}, search_host_ok, MAX_SEARCH_BYTES)
                results = json.loads(raw).get("results") or []
                art100 = next((r.get("artworkUrl100") for r in results
                               if isinstance(r, dict) and r.get("artworkUrl100")), None)
            except (RequestFailed, ValueError, AttributeError, TypeError) as e:
                log.info("cover lookup: catalog album lookup failed (%s)", e)
                art100 = None
            url = art_url(art100) if isinstance(art100, str) else None
        return await self._image(url)
