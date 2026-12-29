"""A song's tempo (BPM) from Deezer's public API, as a hint for the beat clock.

The beat clock (afterglow/rhythm.py) works out the tempo from the kicks it
hears, which can take several seconds and can pick twice or half the real
tempo when a bassline is busy or the drums are sparse. Deezer lists a BPM for
many songs; given one, the clock starts at that tempo and only has to find
where the beats fall (rhythm.BeatClock.set_hint).

Only the song's title and artist go out (as the search), then the matching
track's id; no account, key, cookie or anything about the user. Requests go
only to https://api.deezer.com, no redirects, answers over MAX_BYTES dropped.
Matching reuses the lyrics lookup's scoring (afterglow/lyrics.py
score_candidate: title, artist, album and, when known, length within 2 s), so
a cover version, a live take or a remix of another length is not used. A
track listed with BPM 0 (unknown) is passed over for the next match.

Public API:

    finder = TempoFinder()
    bpm = await finder.find(title, artist, album, duration_ms)  # float | None
    await finder.aclose()

`find` never raises (except asyncio.CancelledError). Tempos found are kept in
memory (KEEP songs); a miss is remembered for MISS_TTL_S, an error for
ERROR_TTL_S.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import OrderedDict
from typing import Any, Callable

import httpx

from .lyrics import MATCH_THRESHOLD, USER_AGENT, TrackQuery, clean_title, score_candidate

log = logging.getLogger("afterglow.tempo")

API = "https://api.deezer.com"
SEARCH_LIMIT = 10
TRACKS_TRIED = 3  # matching tracks asked for their BPM, best first
REQUEST_TIMEOUT_S = 6.0
MAX_BYTES = 512 * 1024
MIN_BPM, MAX_BPM = 40.0, 250.0  # anything else is a listing error
MISS_TTL_S = 600.0
ERROR_TTL_S = 30.0
KEEP = 256


class RequestFailed(Exception):
    """A request that failed (network, HTTP status, size, an error answer, bad data)."""


def _candidate(record: dict[str, Any]) -> TrackQuery:
    artist = record.get("artist") if isinstance(record.get("artist"), dict) else {}
    album = record.get("album") if isinstance(record.get("album"), dict) else {}
    duration = record.get("duration")
    ms = int(duration * 1000) if isinstance(duration, (int, float)) and not isinstance(duration, bool) \
        and duration > 0 else None
    return TrackQuery(str(record.get("title") or ""), str(artist.get("name") or ""),
                      str(album.get("title") or ""), ms)


def ranked_matches(results: Any, title: str, artist: str, album: str,
                   duration_ms: int | None) -> list[dict[str, Any]]:
    """The search results that match the song (score >= MATCH_THRESHOLD), best first."""
    wanted = TrackQuery(title, artist, album, duration_ms)
    scored = []
    for r in results if isinstance(results, list) else []:
        if not isinstance(r, dict) or not isinstance(r.get("id"), int) or isinstance(r.get("id"), bool):
            continue
        score = score_candidate(wanted, _candidate(r))
        if score >= MATCH_THRESHOLD:
            scored.append((score, r))
    scored.sort(key=lambda s: -s[0])  # stable: Deezer's order within a score
    return [r for _, r in scored]


def usable_bpm(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and MIN_BPM <= value <= MAX_BPM:
        return float(value)
    return None


def _key(title: str, artist: str, duration_ms: int | None) -> str:
    return "\n".join((title.strip().lower(), artist.strip().lower(), str(duration_ms or "")))


class TempoFinder:
    def __init__(self, *, client: httpx.AsyncClient | None = None,
                 transport: httpx.AsyncBaseTransport | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._client = client
        self._own_client = client is None
        self._transport = transport
        self._clock = clock
        self._found: OrderedDict[str, float] = OrderedDict()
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

    async def find(self, title: str, artist: str, album: str, duration_ms: int | None) -> float | None:
        key = _key(title, artist, duration_ms)
        if key in self._found:
            self._found.move_to_end(key)
            return self._found[key]
        until = self._missed.get(key)
        if until is not None and self._clock() < until:
            return None
        try:
            bpm, ttl = await self._lookup(title, artist, album, duration_ms)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # never let a tempo lookup break anything
            log.info("tempo lookup failed for %s — %s: %r", title, artist, e)
            bpm, ttl = None, ERROR_TTL_S
        if bpm is None:
            self._missed[key] = self._clock() + ttl
            if len(self._missed) > 4 * KEEP:
                now = self._clock()
                self._missed = {k: t for k, t in self._missed.items() if t > now}
            return None
        self._missed.pop(key, None)
        self._found[key] = bpm
        while len(self._found) > KEEP:
            self._found.popitem(last=False)
        return bpm

    async def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        """GET API + `path` as JSON. Raises RequestFailed."""
        try:
            async with self._http().stream("GET", API + path, params=params) as resp:
                if resp.status_code != 200:
                    raise RequestFailed(f"HTTP {resp.status_code}")
                body = bytearray()
                async for chunk in resp.aiter_bytes():
                    body += chunk
                    if len(body) > MAX_BYTES:
                        raise RequestFailed(f"too big (over {MAX_BYTES} bytes)")
        except httpx.HTTPError as e:
            raise RequestFailed(repr(e)) from None
        try:
            data = json.loads(body)
        except ValueError:
            raise RequestFailed("not JSON") from None
        if not isinstance(data, dict):
            raise RequestFailed("not a JSON object")
        if "error" in data:  # e.g. {"error": {"code": 4, "message": "Quota limit exceeded"}}
            raise RequestFailed(f"error answer: {data['error']!r}"[:200])
        return data

    async def _lookup(self, title: str, artist: str, album: str,
                      duration_ms: int | None) -> tuple[float | None, float]:
        """(BPM or None, how long a None is remembered)."""
        name = clean_title(title).strip()
        if not name or not artist.strip():
            return None, MISS_TTL_S
        query = f'artist:"{artist.strip()}" track:"{name}"'.replace("\n", " ")
        try:
            found = await self._get("/search", {"q": query, "limit": SEARCH_LIMIT})
            matches = ranked_matches(found.get("data"), title, artist, album, duration_ms)
            if not matches:  # the strict search finds nothing for some spellings
                found = await self._get("/search", {"q": f"{artist.strip()} {name}", "limit": SEARCH_LIMIT})
                matches = ranked_matches(found.get("data"), title, artist, album, duration_ms)
            for match in matches[:TRACKS_TRIED]:
                track = await self._get(f"/track/{match['id']}")
                bpm = usable_bpm(track.get("bpm"))
                if bpm is not None:
                    log.info("tempo lookup: %s — %s is %.1f BPM (Deezer)", title, artist, bpm)
                    return bpm, 0.0
        except RequestFailed as e:
            log.info("tempo lookup: %s", e)
            return None, ERROR_TTL_S
        log.info("tempo lookup: no tempo listed for %s — %s", title, artist)
        return None, MISS_TTL_S


class TempoHints:
    """The current song's listed tempo for the beat clock (audio.audio_stream's
    `tempo_hint`): looked up once per song (title, artist and length) in the
    background; None until the answer comes, and for a song with none.

    Called from the event loop (the audio stream's tick)."""

    def __init__(self, track: Callable[[], Any], finder: TempoFinder | None = None) -> None:
        self.track = track  # () -> protocol.Track | None
        self.finder = finder or TempoFinder()
        self._key: str | None = None
        self._bpm: float | None = None
        self._task: asyncio.Task[None] | None = None

    def __call__(self) -> float | None:
        t = self.track()
        if t is None or not getattr(t, "title", ""):
            return None
        key = _key(t.title, t.artist, t.duration_ms)
        if key != self._key:
            self._key, self._bpm = key, None
            if self._task is not None:
                self._task.cancel()
            self._task = asyncio.get_running_loop().create_task(
                self._look(key, t.title, t.artist, t.album, t.duration_ms), name="afterglow-tempo")
        return self._bpm

    async def _look(self, key: str, title: str, artist: str, album: str, duration_ms: int | None) -> None:
        bpm = await self.finder.find(title, artist, album, duration_ms)
        if key == self._key:
            self._bpm = bpm

    async def aclose(self) -> None:
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        await self.finder.aclose()
