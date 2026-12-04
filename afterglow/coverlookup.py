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

Every request goes only to Apple over https: the search to itunes.apple.com,
images to *.mzstatic.com. Redirects are followed by hand, each hop checked
against the same rule. Images are read in a stream and dropped past
MAX_ART_BYTES, and must decode (Pillow) before they count.

Public API:

    finder = CoverFinder()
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
import time
from collections import OrderedDict
from typing import Any, Callable
from urllib.parse import urljoin, urlparse

import httpx

from .lyrics import MATCH_THRESHOLD, USER_AGENT, TrackQuery, clean_title, score_candidate

log = logging.getLogger("afterglow.cover")

SEARCH_URL = "https://itunes.apple.com/search"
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
    u = urlparse(url)
    return u.scheme == "https" and u.hostname == SEARCH_HOST


def image_host_ok(url: str) -> bool:
    u = urlparse(url)
    return u.scheme == "https" and (u.hostname or "").endswith(IMAGE_HOST_SUFFIX)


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


class CoverFinder:
    def __init__(self, *, client: httpx.AsyncClient | None = None,
                 transport: httpx.AsyncBaseTransport | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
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
            log.info("cover lookup failed for %s â€” %s: %r", title, artist, e)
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
        if url is None:
            log.info("cover lookup: no match for %s â€” %s", title, artist)
            return None, MISS_TTL_S
        try:
            data = await self._get(url, None, image_host_ok, MAX_ART_BYTES)
        except RequestFailed as e:
            log.info("cover lookup: image download failed (%s)", e)
            return None, ERROR_TTL_S
        if not data or not await asyncio.to_thread(image_ok, data):
            log.info("cover lookup: the image for %s â€” %s did not decode", title, artist)
            return None, ERROR_TTL_S
        log.info("cover lookup: found %s â€” %s (%s)", match.get("trackName"), match.get("artistName"),
                 match.get("collectionName"))
        return data, 0.0
