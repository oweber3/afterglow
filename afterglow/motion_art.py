"""Motion artwork (unofficial, optional, on by default).

Some Apple Music albums have "motion artwork": a short silent looping video in
place of the still cover. Windows only tells us title, artist, album and
duration, so the video is looked up in Apple's catalog with the developer
token the Apple Music web player embeds in its public JavaScript bundle. No
account, login, cookie or user token is used. This is not sanctioned by Apple
and can stop working at any time; every failure ends in "no motion artwork".

Standalone: nothing here knows about the engine or server. Public API:

    finder = MotionFinder(cache_dir)
    art = await finder.find_motion(title, artist, album, duration_ms)  # MotionArt | None
    finder.file_path(name)  # cached file to serve, or None

``find_motion`` never raises (except asyncio.CancelledError, so a caller can
cancel it). The token is never logged and is only stored in the cache
directory (outside the repo).
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import difflib
import json
import logging
import os
import re
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urljoin, urlparse

import httpx

from . import platform as plat
from .lyrics import MATCH_THRESHOLD, TrackQuery, clean_title, score_candidate, shared_ssl_context

log = logging.getLogger("afterglow.motion")

WEB_URL = "https://music.apple.com"
BROWSE_URL = WEB_URL + "/us/browse"
API_URL = "https://amp-api.music.apple.com/v1/catalog/us"
# An ordinary browser; the catalog refuses unusual clients.
BROWSER_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
TOKEN_ISSUER = "AMPWebPlay"
JWT_RE = re.compile(r"eyJ0eXAi[\w-]+\.[\w-]+\.[\w-]+")
BUNDLE_RE = re.compile(r"""["'](/assets/index[^"'\s>]*\.js)["']""")

REQUEST_TIMEOUT_S = 20.0
LOOKUP_TIMEOUT_S = 90.0
MAX_FILE_BYTES = 60 * 1024 * 1024
CATALOG_MIN_INTERVAL_S = 0.5      # at most 2 catalog requests per second
BACKOFF_S = 10 * 60               # after any HTTP error or parse failure
TOKEN_MARGIN_S = 24 * 60 * 60     # refetch this long before the token expires
NEGATIVE_TTL_S = 30 * 24 * 60 * 60
NO_MATCH_TTL_S = 7 * 24 * 60 * 60
DEFAULT_CACHE_CAP_BYTES = 1024 ** 3
TARGET_SHORT_SIDE = 1080
SEARCH_LIMIT = 10
MAX_EDITIONS_CHECKED = 3
# The player's album text and the chosen edition's name, edition words removed,
# must be at least this similar (else the cover would not match).
ALBUM_MATCH = 0.8
INDEX_VERSION = 1

VARIANTS = ("square", "tall")
# editorialVideo keys per shape, preferred first.
VARIANT_KEYS = {
    "square": ("motionDetailSquare", "motionSquareVideo1x1"),
    "tall": ("motionDetailTall", "motionTallVideo3x4"),
}
FILE_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,64}-(?:square|tall)\.mp4$")


class MotionError(Exception):
    """A request failed or a response could not be read: back off."""


class AuthError(MotionError):
    """The catalog refused the token (401/403)."""


@dataclass(frozen=True)
class MotionArt:
    """Cached motion artwork for one album. ``square`` / ``tall``: file names
    in the cache directory (``<album id>-<variant>.mp4``), or None."""
    album_id: str
    album_name: str
    square: str | None = None
    tall: str | None = None


@dataclass(frozen=True)
class Rendition:
    uri: str
    width: int
    height: int
    bandwidth: int
    codecs: str


# --------------------------------------------------------------------------
# Pure helpers
# --------------------------------------------------------------------------

def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").casefold()
    text = re.sub(r"[^\w\s]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


_EDITION_WORDS = (
    r"deluxe|super deluxe|explicit|clean|expanded|extended|edition|version|remaster(?:ed)?|"
    r"anniversary|bonus(?: tracks?)?|special|collector'?s|platinum|complete|limited|"
    r"international|standard|reissue|\d+(?:st|nd|rd|th)"
)
_EDITION_BRACKET = re.compile(r"\s*[\(\[][^\)\]]*\b(?:" + _EDITION_WORDS + r")\b[^\)\]]*[\)\]]",
                              re.IGNORECASE)
_EDITION_DASH = re.compile(r"\s+[-–—]\s+[^-–—]*\b(?:" + _EDITION_WORDS + r")\b.*$", re.IGNORECASE)
_EDITION_BARE = re.compile(r"\b(?:" + _EDITION_WORDS + r")\b", re.IGNORECASE)
_SINGLE_EP = re.compile(r"\s+[-–—]\s+(?:single|ep)\s*$", re.IGNORECASE)


def edition_base(name: str) -> str:
    """An album name without edition words: "After Hours (Deluxe)" and
    "After Hours [Explicit]" are both "after hours". " - Single" / " - EP"
    are kept (a single is not an edition of the album)."""
    text = name or ""
    text = _EDITION_BRACKET.sub("", text)
    if not _SINGLE_EP.search(text):
        text = _EDITION_DASH.sub("", text)
    text = _norm(text)
    stripped = _norm(_EDITION_BARE.sub(" ", text))
    return stripped or text


def album_similarity(a: str, b: str) -> float:
    """0..1: exact name 1.0; same name apart from edition words 0.95;
    otherwise how alike the edition-less names are."""
    na, nb = _norm(a), _norm(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ba, bb = edition_base(a), edition_base(b)
    if ba and ba == bb:
        return 0.95
    return 0.9 * difflib.SequenceMatcher(None, ba, bb).ratio()


def jwt_payload(token: str) -> dict[str, Any] | None:
    try:
        part = token.split(".")[1]
        part += "=" * (-len(part) % 4)
        data = json.loads(base64.urlsafe_b64decode(part))
    except (IndexError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def extract_token(bundle: str) -> tuple[str, int] | None:
    """The web player's token (issuer AMPWebPlay) and its expiry (Unix s)."""
    for match in JWT_RE.findall(bundle or ""):
        payload = jwt_payload(match)
        if payload and payload.get("iss") == TOKEN_ISSUER and isinstance(payload.get("exp"), (int, float)):
            return match, int(payload["exp"])
    return None


_ATTR = re.compile(r'([A-Z0-9-]+)=("[^"]*"|[^,]*)')


def parse_master(text: str, base_url: str) -> list[Rendition]:
    """The renditions of an HLS master playlist (absolute URIs)."""
    out: list[Rendition] = []
    lines = [ln.strip() for ln in (text or "").splitlines()]
    for i, line in enumerate(lines):
        if not line.startswith("#EXT-X-STREAM-INF:"):
            continue
        attrs = {k: v.strip('"') for k, v in _ATTR.findall(line.split(":", 1)[1])}
        uri = next((ln for ln in lines[i + 1:] if ln and not ln.startswith("#")), None)
        res = re.fullmatch(r"(\d+)x(\d+)", attrs.get("RESOLUTION", ""))
        if uri is None or res is None:
            continue
        try:
            bw = int(attrs.get("AVERAGE-BANDWIDTH") or attrs.get("BANDWIDTH") or 0)
        except ValueError:
            bw = 0
        out.append(Rendition(urljoin(base_url, uri), int(res.group(1)), int(res.group(2)),
                             bw, attrs.get("CODECS", "")))
    return out


def is_h264(r: Rendition) -> bool:
    codecs = [c.strip().lower() for c in r.codecs.split(",") if c.strip()]
    video = [c for c in codecs if not c.startswith("mp4a") and not c.startswith("ac-3")
             and not c.startswith("ec-3")]
    return bool(video) and all(c.startswith("avc1") or c.startswith("avc3") for c in video)


def choose_rendition(renditions: list[Rendition]) -> Rendition | None:
    """The H.264 rendition whose short side is nearest 1080 (never HEVC);
    the highest bandwidth among equals."""
    h264 = [r for r in renditions if is_h264(r)]
    if not h264:
        return None
    return min(h264, key=lambda r: (abs(min(r.width, r.height) - TARGET_SHORT_SIDE), -r.bandwidth))


def media_file_uri(text: str, base_url: str) -> str | None:
    """The single MP4 file a byte-range media playlist addresses, or None if
    it uses several files (or none)."""
    files: set[str] = set()
    for line in (text or "").splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-MAP:"):
            m = re.search(r'URI="([^"]+)"', line)
            if m:
                files.add(urljoin(base_url, m.group(1)))
        elif line and not line.startswith("#"):
            files.add(urljoin(base_url, line))
        elif line.startswith("#EXT-X-KEY:") and "METHOD=NONE" not in line:
            return None  # encrypted: not usable
    if len(files) != 1:
        return None
    uri = files.pop()
    return uri if urlparse(uri).path.lower().endswith(".mp4") else None


def _album_id_from_url(url: Any) -> str | None:
    if not isinstance(url, str):
        return None
    m = re.search(r"/album/(?:[^/?#]+/)?(\d+)(?:[/?#]|$)", url)
    return m.group(1) if m else None


def _safe_id(album_id: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9_.]{1,48}", album_id or "")) and ".." not in album_id


def lookup_key(artist: str, album: str) -> str:
    return "a:" + _norm(artist) + "|" + _norm(album)


def track_key(title: str, artist: str, album: str) -> str:
    return "t:" + _norm(clean_title(title)) + "|" + _norm(artist) + "|" + _norm(album)


# --------------------------------------------------------------------------
# The finder
# --------------------------------------------------------------------------

class MotionFinder:
    """Looks up, downloads and caches motion artwork. One per process."""

    def __init__(self, cache_dir: Path, *, client: httpx.AsyncClient | None = None,
                 cache_cap_bytes: int = DEFAULT_CACHE_CAP_BYTES,
                 clock: Callable[[], float] = time.time,
                 monotonic: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], Any] = asyncio.sleep) -> None:
        self.cache_dir = Path(cache_dir)
        self.cache_cap_bytes = cache_cap_bytes
        self._client = client
        self._own_client = client is None
        self._clock = clock
        self._monotonic = monotonic
        self._sleep = sleep
        self._token: str | None = None
        self._token_exp = 0
        self._lock = asyncio.Lock()       # at most one lookup in flight
        # catalog_songs runs beside a lookup: the request spacing and the token
        # (fetch, refetch, forget) each go one at a time on their own.
        self._throttle_lock = asyncio.Lock()
        self._token_lock = asyncio.Lock()
        self._last_catalog = -1e9          # monotonic time of the last catalog request
        self.backoff_until = 0.0           # monotonic; no network before this
        self._index: dict[str, Any] | None = None

    # -- public ----------------------------------------------------------------
    async def find_motion(self, title: str, artist: str, album: str,
                          duration_ms: int | None) -> MotionArt | None:
        """The album's motion artwork (downloaded and cached), or None. Never
        raises except CancelledError; failures back off for 10 minutes."""
        try:
            async with self._lock:
                return await asyncio.wait_for(
                    self._find(title or "", artist or "", album or "", duration_ms),
                    LOOKUP_TIMEOUT_S)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001  HTTP, parse, disk, timeout: never raise
            self._fail(e)
        return None

    async def catalog_songs(self, title: str, artist: str, album: str,
                            duration_ms: int | None) -> list[dict[str, Any]] | None:
        """The catalog search's songs for the song, unmatched and in the
        catalog's order (see _search_all; songs with no length or album are
        kept): the caller, the cover lookup (coverlookup.py) when the public
        search has no match, does its own, stricter matching. Shares the
        motion lookup's token and request spacing, but not its lock, so it
        never waits for a video download.

        None when the catalog can't be asked: backing off after a failure, no
        web player token, or the request failed (which backs off like any
        other failure). Never raises except CancelledError."""
        if not title or not artist or self._monotonic() < self.backoff_until:
            return None
        try:
            songs = await asyncio.wait_for(
                self._search_all(TrackQuery(title, artist, album, duration_ms)), 2 * REQUEST_TIMEOUT_S)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001  token, HTTP, parse, timeout: never raise
            self._fail(e)
            return None
        return songs

    def file_path(self, name: str) -> Path | None:
        """The cached file for ``name`` if it is a plain file name listed in
        the index and present on disk; else None."""
        if not isinstance(name, str) or not FILE_NAME.fullmatch(name):
            return None
        listed = any(name in (a.get("variants") or {}).values()
                     for a in self._load_index()["albums"].values())
        if not listed:
            return None
        path = self.cache_dir / name
        return path if path.is_file() else None

    async def aclose(self) -> None:
        if self._client is not None and self._own_client:
            await self._client.aclose()
            self._client = None

    # -- lookup ----------------------------------------------------------------
    def _fail(self, e: BaseException) -> None:
        self.backoff_until = self._monotonic() + BACKOFF_S
        log.info("motion artwork: lookup failed (%s); pausing lookups for 10 minutes",
                 type(e).__name__ if not isinstance(e, MotionError) else e)

    async def _find(self, title: str, artist: str, album: str,
                    duration_ms: int | None) -> MotionArt | None:
        if not title or not artist or not album:
            return None
        index = self._load_index()
        now = self._clock()
        akey, tkey = lookup_key(artist, album), track_key(title, artist, album)
        for key in (akey, tkey):
            hit = index["queries"].get(key)
            if hit is None:
                continue
            album_id = hit.get("album_id")
            if album_id is None:
                ttl = NEGATIVE_TTL_S if key == akey else NO_MATCH_TTL_S
                if now - hit.get("at", 0) < ttl:
                    return None
                continue
            art = self._cached_album(album_id, now)
            if art is not None or self._album_negative(album_id, now):
                return art
        if self._monotonic() < self.backoff_until:
            return None  # cache hits only while backing off

        wanted = TrackQuery(title, artist, album, duration_ms)
        songs = await self._search(wanted)
        if not songs:
            index["queries"][tkey] = {"album_id": None, "at": now}
            await self._save_index()
            return None
        # Editions in order: the album name nearest the player's first.
        ranked = sorted(songs, key=lambda s: (-album_similarity(album, s["album"]), -s["score"]))
        best = ranked[0]
        if album_similarity(album, best["album"]) < ALBUM_MATCH:
            log.info("motion artwork: no edition named like %r", album)
            index["queries"][akey] = {"album_id": None, "at": now}
            await self._save_index()
            return None
        tried: set[str] = set()
        result: MotionArt | None = None
        chosen_id: str | None = None
        for song in ranked:
            if len(tried) >= MAX_EDITIONS_CHECKED:
                break
            # Another edition only when its name is the same apart from edition words.
            if song is not best and edition_base(song["album"]) != edition_base(best["album"]):
                continue
            album_id = song["album_id"] or await self._song_album_id(song["id"])
            if not album_id or album_id in tried or not _safe_id(album_id):
                continue
            tried.add(album_id)
            if chosen_id is None:
                chosen_id = album_id
            cached = self._cached_album(album_id, now)
            if cached is not None:
                result = cached
                break
            if self._album_negative(album_id, now):
                continue
            name, videos = await self._album_videos(album_id)
            if not videos:
                self._index_album(album_id, name, artist, {})
                continue
            result = await self._download(album_id, name, artist, videos)
            if result is not None:
                break
        index["queries"][akey] = {"album_id": result.album_id if result else chosen_id, "at": now}
        if result is None and chosen_id is not None:
            # Remember "none" for the chosen edition (borrowing failed too).
            self._index_album(chosen_id, self._album_name(chosen_id) or best["album"], artist, {},
                              keep_variants=True)
        await self._save_index()
        if result is not None:
            log.info("motion artwork: %s (%s)", result.album_name,
                     ", ".join(v for v in VARIANTS if getattr(result, v)))
        return result

    async def _search(self, wanted: TrackQuery) -> list[dict[str, Any]]:
        """The catalog's songs that match `wanted` (score_candidate) and have an album."""
        out = []
        for song in await self._search_all(wanted):
            cand = TrackQuery(song["name"], song["artist"], song["album"], song["duration_ms"])
            score = score_candidate(wanted, cand)
            if score < MATCH_THRESHOLD or not cand.album:
                continue
            out.append({**song, "score": score})
        return out

    async def _search_all(self, wanted: TrackQuery) -> list[dict[str, Any]]:
        """Every song the catalog search answers for `wanted`, unmatched, in
        the catalog's order: dicts with "id", "name", "artist", "album",
        "duration_ms" (or None), "album_id" (or None) and "artwork" (the
        artwork URL template, or None)."""
        term = f"{clean_title(wanted.title)} {wanted.artist}"
        data = await self._catalog("/search", {"term": term, "types": "songs", "limit": SEARCH_LIMIT})
        try:
            items = ((data.get("results") or {}).get("songs") or {}).get("data") or []
        except AttributeError as e:
            raise MotionError("search: unexpected response") from e
        out = []
        for item in items if isinstance(items, list) else []:
            try:
                if not isinstance(item, dict):
                    continue
                a = item.get("attributes") or {}
                if not isinstance(a, dict):
                    continue
                dur = a.get("durationInMillis")
                cand = TrackQuery(str(a.get("name") or ""), str(a.get("artistName") or ""),
                                  str(a.get("albumName") or ""),
                                  int(dur) if isinstance(dur, (int, float)) and not isinstance(dur, bool) else None)
                rel_albums = ((item.get("relationships") or {}).get("albums") or {}).get("data") or []
                album_id = next((str(x["id"]) for x in rel_albums if isinstance(x, dict) and x.get("id")), None)
                art = a.get("artwork")
                art_template = art.get("url") if isinstance(art, dict) else None
                out.append({"id": str(item.get("id") or ""), "album": cand.album,
                            "album_id": album_id or _album_id_from_url(a.get("url")),
                            "name": cand.title, "artist": cand.artist, "duration_ms": cand.duration_ms,
                            "artwork": art_template if isinstance(art_template, str) else None})
            except (AttributeError, TypeError, KeyError, ValueError, OverflowError):
                continue  # one malformed result never drops the others
        return out

    async def _song_album_id(self, song_id: str) -> str | None:
        if not song_id.isdigit():
            return None
        data = await self._catalog(f"/songs/{song_id}", {"include": "albums"})
        try:
            albums = data["data"][0]["relationships"]["albums"]["data"]
            return str(albums[0]["id"])
        except (KeyError, IndexError, TypeError) as e:
            raise MotionError("song: no album in response") from e

    async def _album_videos(self, album_id: str) -> tuple[str, dict[str, str]]:
        """(album name, {variant: master playlist URL}) for the album."""
        data = await self._catalog(f"/albums/{album_id}", {"extend": "editorialVideo"})
        try:
            attrs = data["data"][0]["attributes"]
        except (KeyError, IndexError, TypeError) as e:
            raise MotionError("album: unexpected response") from e
        name = str(attrs.get("name") or "")
        ev = attrs.get("editorialVideo") or {}
        videos: dict[str, str] = {}
        if isinstance(ev, dict):
            for variant, keys in VARIANT_KEYS.items():
                for k in keys:
                    entry = ev.get(k)
                    url = entry.get("video") if isinstance(entry, dict) else None
                    if isinstance(url, str) and url.startswith("https://"):
                        videos[variant] = url
                        break
        return name, videos

    async def _download(self, album_id: str, name: str, artist: str,
                        videos: dict[str, str]) -> MotionArt | None:
        files: dict[str, str] = {}
        for variant in VARIANTS:
            master_url = videos.get(variant)
            if not master_url:
                continue
            master = await self._get_text(master_url)
            rendition = choose_rendition(parse_master(master, master_url))
            if rendition is None:
                log.info("motion artwork: no H.264 rendition for %s %s", album_id, variant)
                continue
            media = await self._get_text(rendition.uri)
            file_url = media_file_uri(media, rendition.uri)
            if file_url is None:
                raise MotionError("media playlist: not a single unencrypted MP4")
            fname = f"{album_id}-{variant}.mp4"
            await self._fetch_file(file_url, self.cache_dir / fname)
            files[variant] = fname
        self._index_album(album_id, name, artist, files)
        removed = await asyncio.to_thread(self._enforce_cap)
        self._forget_files(removed)
        if not files:
            return None
        return MotionArt(album_id, name, files.get("square"), files.get("tall"))

    # -- HTTP --------------------------------------------------------------------
    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(REQUEST_TIMEOUT_S), follow_redirects=True, verify=shared_ssl_context(),
                headers={"User-Agent": BROWSER_UA})
        return self._client

    async def _throttle(self) -> None:
        async with self._throttle_lock:
            wait = self._last_catalog + CATALOG_MIN_INTERVAL_S - self._monotonic()
            if wait > 0:
                await self._sleep(wait)
            self._last_catalog = self._monotonic()

    async def _catalog(self, path: str, params: dict[str, Any]) -> Any:
        refused: str | None = None
        for attempt in range(2):
            token = await self._get_token(refused=refused)
            await self._throttle()
            try:
                resp = await self._http().get(API_URL + path, params=params, headers={
                    "Authorization": f"Bearer {token}", "Origin": WEB_URL,
                    "User-Agent": BROWSER_UA, "Accept": "application/json"})
            except httpx.HTTPError as e:
                raise MotionError(f"catalog request failed: {type(e).__name__}") from None
            if resp.status_code in (401, 403):
                refused = token
                async with self._token_lock:
                    if self._token in (token, None):  # not already replaced by another request
                        self._forget_token()
                if attempt == 0:
                    continue
                raise AuthError(f"catalog refused the token ({resp.status_code})")
            if resp.status_code == 404:
                return {}
            if resp.status_code != 200:
                raise MotionError(f"catalog HTTP {resp.status_code}")
            try:
                return resp.json()
            except ValueError:
                raise MotionError("catalog: bad JSON") from None
        raise AuthError("catalog refused the token")

    async def _get_text(self, url: str) -> str:
        try:
            resp = await self._http().get(url, headers={"User-Agent": BROWSER_UA})
        except httpx.HTTPError as e:
            raise MotionError(f"request failed: {type(e).__name__}") from None
        if resp.status_code != 200:
            raise MotionError(f"HTTP {resp.status_code} for {urlparse(url).netloc}")
        return resp.text

    async def _fetch_file(self, url: str, dest: Path) -> None:
        """Stream ``url`` to ``dest`` (via a temp file); at most MAX_FILE_BYTES."""
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".part")
        size = 0
        try:
            async with self._http().stream("GET", url, headers={"User-Agent": BROWSER_UA}) as resp:
                if resp.status_code != 200:
                    raise MotionError(f"video HTTP {resp.status_code}")
                declared = resp.headers.get("content-length")
                if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
                    raise MotionError("video larger than 60 MB")
                with open(tmp, "wb") as f:
                    async for chunk in resp.aiter_bytes(256 * 1024):
                        size += len(chunk)
                        if size > MAX_FILE_BYTES:
                            raise MotionError("video larger than 60 MB")
                        f.write(chunk)
            if size == 0:
                raise MotionError("empty video")
            os.replace(tmp, dest)
        except httpx.HTTPError as e:
            raise MotionError(f"video download failed: {type(e).__name__}") from None
        finally:
            with contextlib.suppress(OSError):
                tmp.unlink()

    # -- token -------------------------------------------------------------------
    def _token_path(self) -> Path:
        return self.cache_dir / "token.json"

    def _forget_token(self) -> None:
        self._token, self._token_exp = None, 0
        with contextlib.suppress(OSError):
            self._token_path().unlink()

    async def _get_token(self, refused: str | None = None) -> str:
        """The token, fetched at most once at a time. `refused`: a token the
        catalog just refused; a newer one (another request refetched it
        meanwhile) is used, else a new one is fetched."""
        async with self._token_lock:
            if refused is not None and self._token and self._token != refused \
                    and self._token_exp - self._clock() > TOKEN_MARGIN_S:
                return self._token
            return await self._get_token_locked(refresh=refused is not None)

    async def _get_token_locked(self, refresh: bool = False) -> str:
        now = self._clock()
        if not refresh:
            if self._token and self._token_exp - now > TOKEN_MARGIN_S:
                return self._token
            try:
                saved = json.loads(self._token_path().read_text("utf-8"))
                tok, exp = saved["token"], int(saved["exp"])
                if isinstance(tok, str) and exp - now > TOKEN_MARGIN_S:
                    self._token, self._token_exp = tok, exp
                    return tok
            except (OSError, ValueError, KeyError, TypeError):
                pass
        tok, exp = await self._fetch_token()
        if exp - now <= TOKEN_MARGIN_S:
            raise MotionError("web player token is about to expire")
        self._token, self._token_exp = tok, exp
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            tmp = self._token_path().with_suffix(".tmp")
            tmp.write_text(json.dumps({"token": tok, "exp": exp}), "utf-8")
            os.replace(tmp, self._token_path())
        except OSError:
            pass  # memory copy still works
        return tok

    async def _fetch_token(self) -> tuple[str, int]:
        page = await self._get_text(BROWSE_URL)
        m = BUNDLE_RE.search(page)
        if not m:
            raise MotionError("web player page: no script bundle found")
        bundle = await self._get_text(urljoin(WEB_URL, m.group(1)))
        found = extract_token(bundle)
        if found is None:
            raise MotionError("web player bundle: no token found")
        log.info("motion artwork: got a web player token (expires in %.0f days)",
                 (found[1] - self._clock()) / 86400)
        return found

    # -- cache index ---------------------------------------------------------------
    def _index_path(self) -> Path:
        return self.cache_dir / "index.json"

    def _load_index(self) -> dict[str, Any]:
        if self._index is None:
            try:
                data = json.loads(self._index_path().read_text("utf-8"))
                if not isinstance(data, dict) or data.get("version") != INDEX_VERSION:
                    raise ValueError("old index")
                if not isinstance(data.get("albums"), dict) or not isinstance(data.get("queries"), dict):
                    raise ValueError("bad index")
                self._index = data
            except (OSError, ValueError):
                self._index = {"version": INDEX_VERSION, "albums": {}, "queries": {}}
        return self._index

    async def _save_index(self) -> None:
        data = json.dumps(self._load_index(), indent=1)
        await asyncio.to_thread(self._write_index, data)

    def _write_index(self, data: str) -> None:
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            tmp = self._index_path().with_suffix(".tmp")
            tmp.write_text(data, "utf-8")
            os.replace(tmp, self._index_path())
        except OSError as e:
            log.info("motion artwork: could not save the cache index (%s)", e)

    def _index_album(self, album_id: str, name: str, artist: str, files: dict[str, str],
                     keep_variants: bool = False) -> None:
        albums = self._load_index()["albums"]
        old = albums.get(album_id) or {}
        if keep_variants and old.get("variants"):
            return
        albums[album_id] = {"name": name, "artist": artist, "variants": dict(files),
                            "fetched_at": self._clock()}

    def _album_name(self, album_id: str) -> str | None:
        entry = self._load_index()["albums"].get(album_id)
        return entry.get("name") if isinstance(entry, dict) else None

    def _album_negative(self, album_id: str, now: float) -> bool:
        entry = self._load_index()["albums"].get(album_id)
        return (isinstance(entry, dict) and not entry.get("variants")
                and now - entry.get("fetched_at", 0) < NEGATIVE_TTL_S)

    def _cached_album(self, album_id: str, now: float) -> MotionArt | None:
        """A positive cache entry whose files all still exist (kept indefinitely)."""
        entry = self._load_index()["albums"].get(album_id)
        if not isinstance(entry, dict) or not entry.get("variants"):
            return None
        variants = entry["variants"]
        paths = [self.cache_dir / f for f in variants.values()]
        if not all(p.is_file() for p in paths):
            return None
        for p in paths:  # recently used files are kept longest under the size cap
            with contextlib.suppress(OSError):
                os.utime(p, (now, now))
        return MotionArt(album_id, str(entry.get("name") or ""), variants.get("square"),
                         variants.get("tall"))

    def _enforce_cap(self) -> set[str]:
        """Delete the oldest videos until the cache fits the size cap; returns
        the deleted file names. Disk only (runs on a worker thread)."""
        try:
            files = sorted((p for p in self.cache_dir.glob("*.mp4") if p.is_file()),
                           key=lambda p: p.stat().st_mtime)
            total = sum(p.stat().st_size for p in files)
        except OSError:
            return set()
        removed: set[str] = set()
        for p in files:
            if total <= self.cache_cap_bytes:
                break
            try:
                size = p.stat().st_size
                p.unlink()
            except OSError:
                continue
            total -= size
            removed.add(p.name)
        return removed

    def _forget_files(self, removed: set[str]) -> None:
        """Drop index entries whose files were deleted, so those albums are
        looked up again when played."""
        if not removed:
            return
        index = self._load_index()
        for album_id, entry in list(index["albums"].items()):
            variants = entry.get("variants") or {}
            if any(f in removed for f in variants.values()):
                for f in variants.values():  # its other variant goes too
                    if f not in removed:
                        with contextlib.suppress(OSError):
                            (self.cache_dir / f).unlink()
                del index["albums"][album_id]
                for key, q in list(index["queries"].items()):
                    if q.get("album_id") == album_id:
                        del index["queries"][key]


# --------------------------------------------------------------------------
# Module-level convenience
# --------------------------------------------------------------------------

def default_cache_dir() -> Path:
    return plat.cache_dir("motion")


_default_finder: MotionFinder | None = None


async def find_motion(title: str, artist: str, album: str,
                      duration_ms: int | None) -> MotionArt | None:
    """``MotionFinder.find_motion`` on a shared finder using the default cache
    directory (``%LOCALAPPDATA%/Afterglow/cache/motion``)."""
    global _default_finder
    if _default_finder is None:
        _default_finder = MotionFinder(default_cache_dir())
    return await _default_finder.find_motion(title, artist, album, duration_ms)
