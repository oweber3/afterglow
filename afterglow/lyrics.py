"""Lyrics lookup from LRCLIB, with an LRC parser and a small on-disk cache.

Standalone: nothing here knows about the server or engine. The result maps
directly onto the ``lyrics`` message of README "Message format v1"
(``status``, ``lines``, ``plain``); see ``LyricsResult.to_message``.

``fetch_lyrics`` never raises for network or parse problems. A lookup that
failed because of an error (as opposed to LRCLIB really having no entry) is
returned as ``not_found`` and is not cached.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import logging
import os
import re
import tempfile
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

log = logging.getLogger("afterglow.lyrics")

LRCLIB_URL = "https://lrclib.net/api"
USER_AGENT = "Afterglow"
REQUEST_TIMEOUT_S = 8.0

STATUS_SYNCED = "synced"
STATUS_PLAIN = "plain"
STATUS_INSTRUMENTAL = "instrumental"
STATUS_NOT_FOUND = "not_found"

NOT_FOUND_TTL_S = 24 * 60 * 60
DURATION_TOLERANCE_MS = 3000
# A search hit must look like the requested song at all to be considered.
MIN_TITLE_SIMILARITY = 0.6
MIN_ARTIST_SIMILARITY = 0.5
# Used for the last line when neither the player nor LRCLIB gives a duration.
DEFAULT_LAST_LINE_MS = 5000
CACHE_VERSION = 1


@dataclass
class LyricsResult:
    status: str = STATUS_NOT_FOUND
    lines: list[dict[str, Any]] = field(default_factory=list)
    plain: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"status": self.status, "lines": self.lines, "plain": self.plain}

    def to_message(self, track_id: str) -> dict[str, Any]:
        """The ``lyrics`` message of Message format v1."""
        return {
            "v": 1,
            "type": "lyrics",
            "track_id": track_id,
            "status": self.status,
            "lines": self.lines if self.status == STATUS_SYNCED else [],
            "plain": self.plain if self.status == STATUS_PLAIN else None,
        }


_NOT_FOUND = LyricsResult()


def default_cache_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(base) / "Afterglow" / "cache" / "lyrics"


# --------------------------------------------------------------------------
# Text helpers
# --------------------------------------------------------------------------

_NOISE_WORDS = (
    r"feat\.?|ft\.?|featuring|remaster(?:ed)?|explicit|clean|deluxe|bonus(?: track)?|"
    r"mono|stereo|single version|album version|radio edit|radio version"
)
_BRACKETED_NOISE = re.compile(
    r"\s*[\(\[][^\)\]]*\b(?:" + _NOISE_WORDS + r")\b[^\)\]]*[\)\]]", re.IGNORECASE)
_DASH_NOISE = re.compile(
    r"\s+[-–—]\s+(?:\d{4}\s+)?(?:" + _NOISE_WORDS + r")\b.*$", re.IGNORECASE)


def clean_title(title: str) -> str:
    """Strip '(feat. X)', '- Remastered 2011', '[Explicit]' and similar noise."""
    cleaned = _BRACKETED_NOISE.sub("", title or "")
    cleaned = _DASH_NOISE.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or (title or "").strip()


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").casefold()
    text = re.sub(r"[^\w\s]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _similarity(a: str, b: str) -> float:
    a, b = _normalize(a), _normalize(b)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ratio = difflib.SequenceMatcher(None, a, b).ratio()
    # "A & B" vs "A", or "Song" vs "Song live": containment counts as close.
    if a in b or b in a:
        ratio = max(ratio, 0.85)
    return ratio


def cache_key(title: str, artist: str) -> str:
    return _normalize(artist) + "\n" + _normalize(clean_title(title))


# --------------------------------------------------------------------------
# LRC parser
# --------------------------------------------------------------------------

_TIMESTAMP = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_WORD_TAG = re.compile(r"<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>")


def _timestamp_ms(minutes: str, seconds: str, fraction: str | None) -> int:
    ms = 0
    if fraction:
        # "5" = tenths, "50" = hundredths, "500" = milliseconds.
        ms = int(fraction.ljust(3, "0"))
    return (int(minutes) * 60 + int(seconds)) * 1000 + ms


def parse_lrc(lrc: str, duration_ms: int | None = None) -> list[dict[str, Any]]:
    """Parse LRC text into ``[{start_ms, end_ms, text}]``.

    Handles ``[mm:ss.xx]`` and ``[mm:ss.xxx]``, several timestamps on one line,
    and ignores metadata tags such as ``[ar:Artist]``. Empty lines are kept
    (text ""). ``end_ms`` is the next line's start; the last line ends at
    ``duration_ms`` (or a few seconds after it starts if that is unknown).
    """
    entries: list[tuple[int, str]] = []
    for raw in (lrc or "").splitlines():
        raw = raw.strip()
        stamps: list[int] = []
        pos = 0
        while True:
            m = _TIMESTAMP.match(raw, pos)
            if not m:
                break
            stamps.append(_timestamp_ms(m.group(1), m.group(2), m.group(3)))
            pos = m.end()
            while pos < len(raw) and raw[pos] == " ":
                pos += 1
        if not stamps:
            continue  # metadata tag, blank line without a timestamp, or junk
        text = re.sub(r"\s+", " ", _WORD_TAG.sub("", raw[pos:])).strip()
        for start in stamps:
            entries.append((start, text))
    entries.sort(key=lambda e: e[0])  # stable: keeps file order for equal times

    lines: list[dict[str, Any]] = []
    for i, (start, text) in enumerate(entries):
        if i + 1 < len(entries):
            end = entries[i + 1][0]
        elif duration_ms and duration_ms > start:
            end = duration_ms
        else:
            end = start + DEFAULT_LAST_LINE_MS
        lines.append({"start_ms": start, "end_ms": end, "text": text})
    return lines


# --------------------------------------------------------------------------
# Cache
# --------------------------------------------------------------------------

def _cache_path(cache_dir: Path, key: str) -> Path:
    return cache_dir / (hashlib.sha1(key.encode("utf-8")).hexdigest()[:20] + ".json")


def _cache_read(cache_dir: Path, key: str, now: float) -> LyricsResult | None:
    path = _cache_path(cache_dir, key)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("v") != CACHE_VERSION or data.get("key") != key:
            return None
        status = data["status"]
        if status == STATUS_NOT_FOUND:
            if now - float(data["saved_at"]) > NOT_FOUND_TTL_S:
                return None
            return LyricsResult(STATUS_NOT_FOUND)
        if status not in (STATUS_SYNCED, STATUS_PLAIN, STATUS_INSTRUMENTAL):
            return None
        lines = data.get("lines") or []
        plain = data.get("plain")
        if not isinstance(lines, list) or not (plain is None or isinstance(plain, str)):
            return None
        return LyricsResult(status, lines, plain)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def _cache_write(cache_dir: Path, key: str, result: LyricsResult, now: float) -> None:
    payload = {"v": CACHE_VERSION, "key": key, "saved_at": now, **result.to_dict()}
    tmp_name = None
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=cache_dir, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        os.replace(tmp_name, _cache_path(cache_dir, key))
        tmp_name = None
    except OSError as exc:
        log.warning("could not write lyrics cache: %s", exc)
    finally:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


# --------------------------------------------------------------------------
# LRCLIB
# --------------------------------------------------------------------------

class _LookupError(Exception):
    """A request failed (network, timeout, server error, bad JSON)."""


async def _get_json(client: httpx.AsyncClient, path: str, params: dict[str, Any]) -> Any:
    """GET and decode JSON. Returns None on 404; raises _LookupError on any failure."""
    try:
        resp = await client.get(f"{LRCLIB_URL}/{path}", params=params,
                                headers={"User-Agent": USER_AGENT})
    except httpx.HTTPError as exc:
        raise _LookupError(f"{path}: {exc!r}") from exc
    if resp.status_code == 404:
        return None
    if resp.status_code != 200:
        raise _LookupError(f"{path}: HTTP {resp.status_code}")
    try:
        return resp.json()
    except ValueError as exc:
        raise _LookupError(f"{path}: bad JSON") from exc


def _record_to_result(record: Any, duration_ms: int | None) -> LyricsResult | None:
    """Turn one LRCLIB record into a result, or None if it holds no lyrics."""
    if not isinstance(record, dict):
        return None
    if record.get("instrumental"):
        return LyricsResult(STATUS_INSTRUMENTAL)
    if not duration_ms:
        rec_dur = record.get("duration")
        if isinstance(rec_dur, (int, float)) and rec_dur > 0:
            duration_ms = int(rec_dur * 1000)
    synced = record.get("syncedLyrics")
    if isinstance(synced, str) and synced.strip():
        lines = parse_lrc(synced, duration_ms)
        if any(line["text"] for line in lines):
            return LyricsResult(STATUS_SYNCED, lines, None)
    plain = record.get("plainLyrics")
    if isinstance(plain, str) and plain.strip():
        return LyricsResult(STATUS_PLAIN, [], plain.replace("\r\n", "\n").strip())
    return None


def _has_synced(record: dict[str, Any]) -> bool:
    synced = record.get("syncedLyrics")
    return isinstance(synced, str) and bool(synced.strip())


def _pick_best(records: Any, title: str, artist: str,
               duration_ms: int | None) -> dict[str, Any] | None:
    """Best search hit: synced first, duration within +-3 s, then title/artist similarity."""
    if not isinstance(records, list):
        return None
    best: dict[str, Any] | None = None
    best_key: tuple[Any, ...] | None = None
    for rec in records:
        if not isinstance(rec, dict):
            continue
        title_sim = max(_similarity(title, str(rec.get("trackName") or "")),
                        _similarity(title, str(rec.get("name") or "")))
        artist_sim = _similarity(artist, str(rec.get("artistName") or ""))
        if title_sim < MIN_TITLE_SIMILARITY or artist_sim < MIN_ARTIST_SIMILARITY:
            continue
        if not (rec.get("instrumental") or _has_synced(rec) or rec.get("plainLyrics")):
            continue
        duration_ok = False
        rec_dur = rec.get("duration")
        if duration_ms and isinstance(rec_dur, (int, float)):
            duration_ok = abs(rec_dur * 1000 - duration_ms) <= DURATION_TOLERANCE_MS
        key = (_has_synced(rec), duration_ok, title_sim + artist_sim)
        if best_key is None or key > best_key:
            best, best_key = rec, key
    return best


async def _lookup_one_title(client: httpx.AsyncClient, title: str, artist: str,
                            album: str, duration_ms: int | None) -> LyricsResult | None:
    """Try /api/get, then /api/search, for one spelling of the title.

    Returns None when LRCLIB has nothing. Raises _LookupError on request failure.
    """
    params: dict[str, Any] = {"track_name": title, "artist_name": artist}
    if album:
        params["album_name"] = album
    if duration_ms:
        params["duration"] = round(duration_ms / 1000)
    result = _record_to_result(await _get_json(client, "get", params), duration_ms)
    if result:
        return result

    for search_params in ({"track_name": title, "artist_name": artist},
                          {"q": f"{artist} {title}".strip()}):
        hits = await _get_json(client, "search", search_params)
        best = _pick_best(hits, title, artist, duration_ms)
        result = _record_to_result(best, duration_ms) if best else None
        if result:
            return result
    return None


async def fetch_lyrics(title: str, artist: str, album: str = "",
                       duration_ms: int | None = None, *,
                       cache_dir: Path | str | None = None,
                       client: httpx.AsyncClient | None = None,
                       refresh: bool = False) -> LyricsResult:
    """Look up lyrics for a song. Never raises for network or data problems.

    ``cache_dir`` overrides the cache location (default
    ``%LOCALAPPDATA%\\Afterglow\\cache\\lyrics``). ``client`` lets callers (and
    tests) supply their own ``httpx.AsyncClient``. ``refresh`` skips reading
    the cache (the result is still saved), e.g. to retry once the player has
    corrected a placeholder duration.
    """
    title = (title or "").strip()
    artist = (artist or "").strip()
    album = (album or "").strip()
    duration_ms = int(duration_ms) if duration_ms and duration_ms > 0 else None
    if not title:
        return LyricsResult(STATUS_NOT_FOUND)

    directory = Path(cache_dir) if cache_dir is not None else default_cache_dir()
    key = cache_key(title, artist)
    now = time.time()
    cached = None if refresh else _cache_read(directory, key, now)
    if cached is not None:
        return cached

    titles = [title]
    cleaned = clean_title(title)
    if cleaned != title:
        titles.append(cleaned)

    own_client = client is None
    http = client or httpx.AsyncClient(timeout=httpx.Timeout(REQUEST_TIMEOUT_S))
    had_error = False
    result: LyricsResult | None = None
    try:
        for candidate in titles:
            try:
                result = await _lookup_one_title(http, candidate, artist, album, duration_ms)
            except _LookupError as exc:
                log.warning("lyrics lookup failed: %s", exc)
                had_error = True
                continue
            if result:
                break
    except Exception:  # last line of defence: never raise out of fetch_lyrics
        log.exception("unexpected error during lyrics lookup")
        had_error = True
    finally:
        if own_client:
            try:
                await http.aclose()
            except Exception:
                pass

    if result:
        _cache_write(directory, key, result, now)
        return result
    if not had_error and not refresh:  # a retry never overwrites an earlier find
        _cache_write(directory, key, _NOT_FOUND, now)
    return LyricsResult(STATUS_NOT_FOUND)
