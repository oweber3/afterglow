"""A song's cover from Apple's public iTunes Search API, for when the player
gives none.

Apple Music on a Mac reports `count of artworks` = 0 for many streamed songs
whose cover isn't in its local artwork cache (seen for 48 s and longer; after
the Mac sleeps and Afterglow restarts, for nearly every song). Windows' media
controls can have no thumbnail too. The engine then asks this module.

Only the song's title, artist and album go out (as the search term); no
account, token, cookie or anything about the user. Matching reuses the lyrics
lookup's scoring (afterglow/lyrics.py score_candidate).

Public API:

    finder = CoverFinder()
    data = await finder.find(key, title, artist, album, duration_ms)  # bytes | None
    await finder.aclose()

`find` never raises (except asyncio.CancelledError). Covers found are kept in
memory by `key` (the engine's track id); a miss or an error is remembered
only for MISS_TTL_S / ERROR_TTL_S, so a later ask looks again.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from typing import Any, Callable
from urllib.parse import urlparse

import httpx

from .lyrics import MATCH_THRESHOLD, USER_AGENT, TrackQuery, clean_title, score_candidate

log = logging.getLogger("afterglow.cover")

SEARCH_URL = "https://itunes.apple.com/search"
SEARCH_LIMIT = 10
ART_SIZE = "600x600bb"
REQUEST_TIMEOUT_S = 8.0
MAX_ART_BYTES = 5 * 1024 * 1024
MISS_TTL_S = 120.0    # "no match": asked again after this
ERROR_TTL_S = 30.0    # network or HTTP error: asked again after this
KEEP = 64             # covers kept in memory


def art_url(artwork_url_100: str) -> str | None:
    """The search result's 100 px artwork URL at ART_SIZE; None unless it is an
    https URL on Apple's image servers."""
    if not isinstance(artwork_url_100, str):
        return None
    u = urlparse(artwork_url_100)
    if u.scheme != "https" or not (u.hostname or "").endswith(".mzstatic.com"):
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


class CoverFinder:
    def __init__(self, *, client: httpx.AsyncClient | None = None,
                 transport: httpx.AsyncBaseTransport | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._client = client
        self._own_client = client is None
        self._transport = transport
        self._clock = clock
        self._found: OrderedDict[str, bytes] = OrderedDict()
        self._missed: dict[str, float] = {}  # key -> clock() when it may be asked again

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(REQUEST_TIMEOUT_S), follow_redirects=True,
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
        self._found[key] = data
        while len(self._found) > KEEP:
            self._found.popitem(last=False)
        return data

    async def _lookup(self, title: str, artist: str, album: str,
                      duration_ms: int | None) -> tuple[bytes | None, float]:
        """(cover bytes or None, how long a None is remembered)."""
        term = " ".join(p for p in (artist.strip(), clean_title(title)) if p)
        if not term:
            return None, MISS_TTL_S
        client = self._http()
        try:
            resp = await client.get(SEARCH_URL, params={"term": term, "entity": "song",
                                                        "limit": SEARCH_LIMIT})
        except httpx.HTTPError as e:
            log.info("cover lookup: search failed (%r)", e)
            return None, ERROR_TTL_S
        if resp.status_code != 200:
            log.info("cover lookup: search answered HTTP %s", resp.status_code)
            return None, ERROR_TTL_S
        try:
            results = resp.json().get("results") or []
        except (ValueError, AttributeError):
            log.info("cover lookup: search answer was not JSON")
            return None, ERROR_TTL_S
        match = best_match(results, title, artist, album, duration_ms)
        url = art_url(match["artworkUrl100"]) if match else None
        if url is None:
            log.info("cover lookup: no match for %s — %s", title, artist)
            return None, MISS_TTL_S
        try:
            img = await client.get(url)
        except httpx.HTTPError as e:
            log.info("cover lookup: image download failed (%r)", e)
            return None, ERROR_TTL_S
        if img.status_code != 200 or not img.content or len(img.content) > MAX_ART_BYTES:
            log.info("cover lookup: image download answered HTTP %s (%d bytes)",
                     img.status_code, len(img.content or b""))
            return None, ERROR_TTL_S
        log.info("cover lookup: found %s — %s (%s)", match.get("trackName"), match.get("artistName"),
                 match.get("collectionName"))
        return img.content, 0.0
