"""AMLL TTML DB lyrics provider: per-word (syllable) timed lyrics, source "amll".

The AMLL TTML DB (https://github.com/amll-dev/amll-ttml-db, CC0, formerly
Steve-xmh/amll-ttml-db) is a community collection of TTML lyric files with
per-word timing, about 3,500 files at the time of writing, mostly Chinese,
Japanese and Western pop; far fewer hip-hop. Files are keyed by streaming-
platform ids (NetEase, QQ, Spotify, Apple Music, ISRC), but Windows' media
session only tells us title, artist, album and duration, so the lookup goes by
metadata:

1. One index file, ``metadata/raw-lyrics-index.jsonl`` (about 1.7 MB, one JSON
   line per TTML with title/artists/album/platform ids and the file name), is
   downloaded once and cached under ``%LOCALAPPDATA%\\Afterglow\\cache\\amll``
   (refreshed at most weekly). On a cold cache the download runs in the
   background and AMLL is skipped for that song (the chain moves on to LRCLIB);
   it is used from the next song.
2. The index is matched by title and artist (``score_candidate``, duration
   not known yet). The best few candidates' TTML files
   (``raw-lyrics/<file>.ttml``) are fetched in turn.
3. A TTML file states the song's length (``<body dur=...>``), so each is
   scored again with that duration (within +-2 s of the player's) before use.

Only open GitHub raw URLs are used; no Apple, NetEase, QQ, Spotify or
Musixmatch API, and no token.

``parse_ttml`` / ``read_ttml`` turn TTML into the common line/word shape.
Main vocal text only for ``text`` / ``words`` (syllable spans with no space
between them are merged into one word). Singer roles and timed ``x-bg`` spans
are kept separately per line. Optional
``translation`` and ``roman`` (from ``ttm:role="x-translation"`` / ``x-roman``
spans or iTunes-style ``<translations>`` / ``<transliterations>`` head
metadata) are kept separately per line without affecting main text or timing.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import tempfile
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from . import platform as plat
from .lyrics import (
    MATCH_THRESHOLD,
    STATUS_SYNCED,
    USER_AGENT,
    LookupFailed,
    LyricsResult,
    TrackQuery,
    _normalize,
    _squash,
    assemble_word_lines,
    clean_title,
    score_candidate,
    shared_ssl_context,
    timing_problem,
)

log = logging.getLogger("afterglow.lyrics.amll")

SOURCE_AMLL = "amll"

_RAW_BASE = "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main"
INDEX_URL = f"{_RAW_BASE}/metadata/raw-lyrics-index.jsonl"
TTML_URL = f"{_RAW_BASE}/raw-lyrics/{{file}}"

INDEX_MAX_AGE_S = 7 * 24 * 60 * 60   # refresh the cached index at most weekly
INDEX_RETRY_S = 10 * 60              # after a failed index download, wait before trying again
INDEX_TIMEOUT_S = 30.0
MAX_INDEX_BYTES = 40_000_000
MAX_TTML_BYTES = 2_000_000
MAX_CANDIDATES = 3                   # TTML files fetched for one song, at most
LOOKUP_BUDGET_S = 6.0                # the whole AMLL step for one song
BACKOFF_S = 60.0                     # skip AMLL this long after a network failure
MAX_PREFILTERED = 150

_FILE_NAME = re.compile(r"^[A-Za-z0-9_.\-]+\.ttml$")


def default_amll_cache_dir() -> Path:
    return plat.cache_dir("amll")


# --------------------------------------------------------------------------
# TTML parsing
# --------------------------------------------------------------------------

_CLOCK = re.compile(r"^(?:(\d+):)?(?:(\d+):)?(\d+(?:[.,]\d+)?)$")
_OFFSET = re.compile(r"^(\d+(?:\.\d+)?)(ms|s|m|h)$")
_OFFSET_MS = {"ms": 1, "s": 1000, "m": 60_000, "h": 3_600_000}


def _time_ms(value: str | None) -> int | None:
    """A TTML time ("1:02.345", "01:02:03.5", "12.5", "12.5s", "1500ms") in ms, or None."""
    if not value:
        return None
    value = value.strip()
    m = _OFFSET.match(value)
    if m:
        return int(round(float(m.group(1)) * _OFFSET_MS[m.group(2)]))
    m = _CLOCK.match(value)
    if not m:
        return None
    a, b, secs = m.groups()
    if a is not None and b is None:
        hours, minutes = 0, int(a)
    else:
        hours, minutes = int(a or 0), int(b or 0)
    return int(round((hours * 3600 + minutes * 60 + float(secs.replace(",", "."))) * 1000))


def _local(tag: Any) -> str:
    return tag.rpartition("}")[2] if isinstance(tag, str) else ""


def _attr(node: ET.Element, name: str) -> str | None:
    """An attribute by local name (the files mix namespaced and bare names)."""
    for key, value in node.attrib.items():
        if _local(key) == name:
            return value
    return None


@dataclass
class TtmlDoc:
    """A parsed TTML file: ``rows`` as ``assemble_word_lines`` takes them,
    the song length the file states (``<body dur>``), if any, plus per-row
    optional ``extras`` (translation, roman, singer, bg) and chosen language codes."""
    rows: list[tuple[int, str, int | None, Any]]
    duration_ms: int | None
    extras: list[dict[str, Any] | None] = field(default_factory=list)
    translation_lang: str | None = None
    roman_lang: str | None = None


class _Line:
    """Words of one ``<p>`` being collected."""

    def __init__(self) -> None:
        self.words: list[list[Any]] = []   # [text, start_ms, end_ms]
        self.pending_space = False
        self.timed = True                  # False once a word span lacks its times

    def add(self, text: str, start: int | None, end: int | None) -> None:
        if not text.strip():
            self.pending_space = self.pending_space or bool(text)
            return
        if start is None or end is None or end < start:
            self.timed = False
            start, end = start or 0, end or 0
        lead, trail = text[0].isspace(), text[-1].isspace()
        if self.words and not self.pending_space and not lead:
            self.words[-1][0] += text.strip()        # a syllable of the same word
            self.words[-1][2] = end
        else:
            self.words.append([text.strip(), start, end])
        self.pending_space = trail

    def gap(self, tail: str | None) -> None:
        """Text after an element: whitespace there separates words."""
        if tail and tail[0].isspace():
            self.pending_space = True


def _plain_text(node: ET.Element) -> str:
    """All text inside ``node``, skipping ``ttm:role="x-bg"`` spans."""
    parts: list[str] = []
    if node.text:
        parts.append(node.text)
    for child in node:
        if _local(child.tag) == "span" and (_attr(child, "role") or "").lower() == "x-bg":
            if child.tail:
                parts.append(child.tail)
            continue
        parts.append(_plain_text(child))
        if child.tail:
            parts.append(child.tail)
    return _squash("".join(parts))


def _read_roman_element(el: ET.Element) -> tuple[str, list[tuple[str, int]] | None]:
    """Whole-line romanisation text and, when timed word spans are clean, per-word tokens."""
    txt = _plain_text(el)
    if not txt or not any(_local(c.tag) == "span" for c in el):
        return txt, None
    rline = _Line()
    _collect(el, rline)
    if rline.words and rline.timed and all(" " not in w[0] for w in rline.words):
        return txt, [(w[0], w[1]) for w in rline.words]
    return txt, None


def _collect(
    node: ET.Element,
    line: _Line,
    inline_tr: dict[str, str] | None = None,
    inline_ro: dict[str, tuple[str, list[tuple[str, int]] | None]] | None = None,
    background: list[ET.Element] | None = None,
) -> None:
    for child in node:
        if _local(child.tag) == "span":
            role = (_attr(child, "role") or "").lower()
            if role == "x-translation" and inline_tr is not None:
                tlang = (_attr(child, "lang") or "").strip()
                txt = _plain_text(child)
                if txt:
                    inline_tr.setdefault(tlang, txt)
            elif role == "x-roman" and inline_ro is not None:
                rlang = (_attr(child, "lang") or "").strip()
                txt, rwords = _read_roman_element(child)
                if txt:
                    inline_ro.setdefault(rlang, (txt, rwords))
            elif role == "x-bg" and background is not None:
                background.append(child)
            elif role.startswith("x-"):
                pass  # these layers are separate from the words being collected
            elif any(_local(c.tag) == "span" for c in child):
                _collect(child, line, inline_tr, inline_ro, background)
            else:
                line.add(child.text or "", _time_ms(_attr(child, "begin")), _time_ms(_attr(child, "end")))
        line.gap(child.tail)


def _read_background(spans: list[ET.Element]) -> dict[str, Any] | None:
    words = []
    starts, ends = [], []
    for span in spans:
        line = _Line()
        try:
            _collect(span, line)
            begin, end = _time_ms(_attr(span, "begin")), _time_ms(_attr(span, "end"))
        except (ValueError, ArithmeticError):
            continue
        if not line.timed or not line.words:
            continue
        if line.words[0][0].startswith("(") and line.words[-1][0].endswith(")"):
            line.words[0][0] = line.words[0][0][1:].lstrip()
            line.words[-1][0] = line.words[-1][0][:-1].rstrip()
        timed = [(text, start, stop) for text, start, stop in line.words if text]
        if not timed:
            continue
        words.extend({"text": text, "start_ms": start, "end_ms": stop} for text, start, stop in timed)
        starts.extend(start for _, start, _ in timed)
        ends.extend(stop for _, _, stop in timed)
        if begin is not None:
            starts.append(begin)
        if end is not None:
            ends.append(end)
    if not words:
        return None
    words.sort(key=lambda word: word["start_ms"])
    return {"text": _squash(" ".join(word["text"] for word in words)),
            "start_ms": min(starts), "end_ms": max(ends), "words": words}


def _read_p(
    p: ET.Element,
) -> tuple[
    tuple[int, str, int | None, Any],
    dict[str, str],
    dict[str, tuple[str, list[tuple[str, int]] | None]],
    dict[str, Any] | None,
] | None:
    p_begin, p_end = _time_ms(_attr(p, "begin")), _time_ms(_attr(p, "end"))
    line = _Line()
    inline_tr: dict[str, str] = {}
    inline_ro: dict[str, tuple[str, list[tuple[str, int]] | None]] = {}
    background: list[ET.Element] = []
    _collect(p, line, inline_tr, inline_ro, background)
    bg = _read_background(background)
    words = line.words
    if words and line.timed:
        text = _squash(" ".join(w[0] for w in words))
        start = words[0][1] if p_begin is None else min(p_begin, words[0][1])
        sung_end = max(w[2] for w in words)
        raw = [{"text": w[0] + " ", "start_ms": w[1]} for w in words]
        return (start, text, sung_end, raw), inline_tr, inline_ro, bg
    # No usable word timing: a line-timed file (text straight in the <p>), or broken spans.
    text = _squash("".join(words_text for words_text in (w[0] + " " for w in words))) if words \
        else _squash(p.text or "")
    if not text or p_begin is None:
        return None
    row = (p_begin, text, p_end if p_end is not None and p_end >= p_begin else None, None)
    return row, inline_tr, inline_ro, bg


def _lang_match(avail: list[str], target: str) -> str | None:
    norm_target = target.strip().casefold().replace("_", "-")
    if not norm_target:
        return None
    norm_avail = [(a, a.strip().casefold().replace("_", "-")) for a in avail if a]
    for orig, norm in norm_avail:
        if norm == norm_target:
            return orig
    for orig, norm in norm_avail:
        if norm.startswith(norm_target + "-") or norm_target.startswith(norm + "-"):
            return orig
    primary = norm_target.split("-")[0]
    for orig, norm in norm_avail:
        if norm.split("-")[0] == primary:
            return orig
    return None


def _pick_lang(avail: list[str], preferred: str | None) -> str | None:
    """Pick the best language from ``avail``: ``preferred`` if any, else English, else first."""
    if not avail:
        return None
    if preferred:
        hit = _lang_match(avail, preferred)
        if hit is not None:
            return hit
    hit = _lang_match(avail, "en")
    if hit is not None:
        return hit
    for lang in avail:
        if lang:
            return lang
    return avail[0]


def _read_head_extras(
    root: ET.Element,
) -> tuple[
    dict[str, dict[str, str]],
    dict[str, dict[str, tuple[str, list[tuple[str, int]] | None]]],
    list[str],
    list[str],
]:
    head_tr: dict[str, dict[str, str]] = {}
    head_ro: dict[str, dict[str, tuple[str, list[tuple[str, int]] | None]]] = {}
    tr_langs: list[str] = []
    ro_langs: list[str] = []
    for node in root.iter():
        name = _local(node.tag)
        if name == "translations":
            for child in node:
                if _local(child.tag) != "translation":
                    continue
                tlang = (_attr(child, "lang") or "").strip()
                for t_el in child:
                    if _local(t_el.tag) != "text":
                        continue
                    key = (_attr(t_el, "for") or "").strip()
                    txt = _plain_text(t_el)
                    if key and txt:
                        head_tr.setdefault(key, {}).setdefault(tlang, txt)
                        if tlang not in tr_langs:
                            tr_langs.append(tlang)
        elif name == "transliterations":
            for child in node:
                if _local(child.tag) != "transliteration":
                    continue
                rlang = (_attr(child, "lang") or "").strip()
                for t_el in child:
                    if _local(t_el.tag) != "text":
                        continue
                    key = (_attr(t_el, "for") or "").strip()
                    txt, rwords = _read_roman_element(t_el)
                    if key and txt:
                        head_ro.setdefault(key, {}).setdefault(rlang, (txt, rwords))
                        if rlang not in ro_langs:
                            ro_langs.append(rlang)
    return head_tr, head_ro, tr_langs, ro_langs


def _singer_roles(rows: list[tuple[int, str, int | None, Any]], agents: list[str],
                  groups: set[str]) -> dict[str, int]:
    """Assign solo roles in the order they are first heard."""
    heard = dict.fromkeys(agent for _, agent in sorted(zip(rows, agents), key=lambda p: p[0][0]) if agent)
    if len(heard) < 2:
        return {}
    solo = [agent for agent in heard if agent not in groups]
    roles = dict.fromkeys(heard, 0)
    roles.update(zip(solo, (1, 2)))
    return roles


def read_ttml(ttml: str | bytes, *, lang: str | None = None) -> TtmlDoc | None:
    """Parse a TTML file into rows plus the stated duration and optional
    translations / romanisations. None (never raises) when it is not usable
    TTML or has no lines."""
    if isinstance(ttml, str):
        ttml = ttml.encode("utf-8")
    if not isinstance(ttml, (bytes, bytearray)) or not ttml.strip() or len(ttml) > MAX_TTML_BYTES:
        return None
    low = bytes(ttml).lower()
    if b"<!doctype" in low or b"<!entity" in low:
        return None  # no DTDs: nothing legitimate needs them, and entities can blow up
    try:
        root = ET.fromstring(bytes(ttml))
    except (ET.ParseError, ValueError, RecursionError):
        return None
    head_tr, head_ro, head_tr_langs, head_ro_langs = _read_head_extras(root)
    duration_ms = None
    rows: list[tuple[int, str, int | None, Any]] = []
    row_maps: list[tuple[dict[str, str], dict[str, tuple[str, list[tuple[str, int]] | None]]]] = []
    agents: list[str] = []
    groups = {"v1000"}
    backgrounds: list[dict[str, Any] | None] = []
    inline_tr_langs: list[str] = []
    inline_ro_langs: list[str] = []
    for node in root.iter():
        name = _local(node.tag)
        if name == "body" and duration_ms is None:
            dur = _time_ms(_attr(node, "dur"))
            duration_ms = dur if dur and dur > 0 else None
        elif name == "agent" and (_attr(node, "type") or "").lower() == "group":
            groups.add((_attr(node, "id") or "").strip())
        elif name == "p":
            try:
                parsed = _read_p(node)
            except (ValueError, TypeError, ArithmeticError):
                parsed = None
            if parsed is None:
                continue
            row, in_tr, in_ro, bg = parsed
            p_key = (_attr(node, "key") or "").strip()
            p_tr = {**(head_tr.get(p_key) or {}), **in_tr} if p_key else dict(in_tr)
            p_ro = {**(head_ro.get(p_key) or {}), **in_ro} if p_key else dict(in_ro)
            for k in in_tr:
                if k not in inline_tr_langs:
                    inline_tr_langs.append(k)
            for k in in_ro:
                if k not in inline_ro_langs:
                    inline_ro_langs.append(k)
            rows.append(row)
            row_maps.append((p_tr, p_ro))
            agents.append((_attr(node, "agent") or "").strip())
            backgrounds.append(bg)
    if not rows:
        return None

    used_tr_langs = [k for k in head_tr_langs if any(k in m[0] for m in row_maps)]
    for k in inline_tr_langs:
        if k not in used_tr_langs:
            used_tr_langs.append(k)
    used_ro_langs = [k for k in head_ro_langs if any(k in m[1] for m in row_maps)]
    for k in inline_ro_langs:
        if k not in used_ro_langs:
            used_ro_langs.append(k)

    chosen_tr = _pick_lang(used_tr_langs, lang)
    chosen_ro = _pick_lang(used_ro_langs, lang)

    singers = _singer_roles(rows, agents, groups)
    extras: list[dict[str, Any] | None] = []
    for (p_tr, p_ro), agent, bg in zip(row_maps, agents, backgrounds):
        extra: dict[str, Any] = {}
        if agent in singers:
            extra["singer"] = singers[agent]
        if bg is not None:
            extra["bg"] = bg
        if chosen_tr is not None and chosen_tr in p_tr:
            extra["translation"] = p_tr[chosen_tr]
        if chosen_ro is not None and chosen_ro in p_ro:
            ro_text, ro_words = p_ro[chosen_ro]
            extra["roman"] = ro_text
            if ro_words:
                extra["word_romans"] = ro_words
        extras.append(extra or None)

    return TtmlDoc(
        rows,
        duration_ms,
        extras=extras,
        translation_lang=chosen_tr or None,
        roman_lang=chosen_ro or None,
    )


def parse_ttml(ttml: str | bytes, duration_ms: int | None = None, *,
               lang: str | None = None) -> list[dict[str, Any]] | None:
    """Lines (``[{start_ms, end_ms, text, sung_end_ms?, words?, translation?, roman?, singer?, bg?}]``,
    the shape of ``lyrics.parse_lyricsfile``) from TTML text. ``duration_ms``
    ends the last line (default: the file's own ``dur``). None when unusable."""
    doc = read_ttml(ttml, lang=lang)
    if doc is None:
        return None
    return _lines_for(doc, duration_ms)


def _lines_for(doc: TtmlDoc, duration_ms: int | None) -> list[dict[str, Any]] | None:
    extras = doc.extras if len(doc.extras) == len(doc.rows) else None
    lines = assemble_word_lines(doc.rows, duration_ms or doc.duration_ms,
                                require_words=False, extras=extras)
    if lines and not any("words" in line for line in lines):
        for line in lines:  # line timing only: no word-level fields
            line.pop("sung_end_ms", None)
    return lines or None


# --------------------------------------------------------------------------
# Index
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class IndexEntry:
    file: str
    titles: tuple[str, ...]
    artists: tuple[str, ...]
    album: str
    tokens: frozenset[str]


def _strings(value: Any, limit: int = 12) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    out: list[str] = []
    for item in value:
        if isinstance(item, str) and item.strip() and item.strip() not in out:
            out.append(item.strip())
        if len(out) >= limit:
            break
    return tuple(out)


def parse_index(data: bytes | str) -> list[IndexEntry]:
    """Entries of ``raw-lyrics-index.jsonl`` (oldest first); bad lines are skipped."""
    text = data.decode("utf-8", errors="replace") if isinstance(data, (bytes, bytearray)) else data
    entries: list[IndexEntry] = []
    for raw in text.splitlines():
        try:
            row = json.loads(raw)
            file = row["rawLyricFile"]
            meta = {k: v for k, v in row["metadata"] if isinstance(k, str)}
        except (ValueError, KeyError, TypeError):
            continue
        if not isinstance(file, str) or not _FILE_NAME.match(file):
            continue
        titles, artists = _strings(meta.get("musicName")), _strings(meta.get("artists"))
        if not titles or not artists:
            continue
        albums = _strings(meta.get("album"), 1)
        tokens = frozenset(t for title in titles for t in _normalize(clean_title(title)).split())
        entries.append(IndexEntry(file, titles, artists, albums[0] if albums else "", tokens))
    return entries


@dataclass(frozen=True)
class _Candidate:
    entry: IndexEntry
    title: str
    artist: str
    score: float
    order: int


def match_index(entries: list[IndexEntry], wanted: TrackQuery,
                limit: int = MAX_CANDIDATES) -> list[_Candidate]:
    """The best entries for a song by title/artist/album alone (the index has
    no durations), best first; newer entries first on equal scores."""
    no_duration = TrackQuery(wanted.title, wanted.artist, wanted.album, None)
    wanted_tokens = set(_normalize(clean_title(wanted.title)).split())
    if not wanted_tokens:
        return []
    shortlist = [(i, e) for i, e in enumerate(entries) if e.tokens & wanted_tokens]
    if len(shortlist) > MAX_PREFILTERED:  # a very common word: keep the closest by overlap
        shortlist.sort(key=lambda ie: len(ie[1].tokens & wanted_tokens) / len(ie[1].tokens), reverse=True)
        shortlist = shortlist[:MAX_PREFILTERED]
    found: list[_Candidate] = []
    for i, entry in shortlist:
        joined = ", ".join(entry.artists)
        best_title = max(entry.titles, key=lambda t: score_candidate(
            no_duration, TrackQuery(t, joined, entry.album)))
        best: tuple[float, str] | None = None
        for artist in (joined, " & ".join(entry.artists), *entry.artists):
            score = score_candidate(no_duration, TrackQuery(best_title, artist, entry.album))
            if best is None or score > best[0]:
                best = (score, artist)
        if best and best[0] >= MATCH_THRESHOLD:
            found.append(_Candidate(entry, best_title, best[1], best[0], i))
    found.sort(key=lambda c: (c.score, c.order), reverse=True)
    seen: set[str] = set()
    out: list[_Candidate] = []
    for cand in found:
        if cand.entry.file not in seen:
            seen.add(cand.entry.file)
            out.append(cand)
        if len(out) >= limit:
            break
    return out


# --------------------------------------------------------------------------
# Provider
# --------------------------------------------------------------------------

class AmllProvider:
    """AMLL TTML DB, looked up by title/artist through a cached index (see the
    module docstring). ``cache_dir`` holds the index (default
    ``%LOCALAPPDATA%\\Afterglow\\cache\\amll``); ``transport`` is for the index
    download's own HTTP client (tests, the coverage tool's rate limiter); TTML
    files are fetched with the client the chain passes in."""
    name = SOURCE_AMLL

    def __init__(self, cache_dir: Path | str | None = None, *, index_url: str = INDEX_URL,
                 ttml_url: str = TTML_URL, transport: httpx.AsyncBaseTransport | None = None,
                 max_age_s: float = INDEX_MAX_AGE_S, backoff_s: float = BACKOFF_S) -> None:
        self._cache_dir = Path(cache_dir) if cache_dir is not None else None
        self.index_url = index_url
        self.ttml_url = ttml_url
        self._transport = transport
        self._max_age_s = max_age_s
        self._backoff_s = backoff_s
        self._index: list[IndexEntry] | None = None
        self._disk_checked = False
        self._task: asyncio.Task | None = None
        self._task_loop: asyncio.AbstractEventLoop | None = None
        self._retry_at = 0.0       # time.monotonic() before which the index is not downloaded again
        self._backoff_until = 0.0  # time.monotonic() before which AMLL is skipped

    # -- index ---------------------------------------------------------

    @property
    def cache_dir(self) -> Path:
        return self._cache_dir if self._cache_dir is not None else default_amll_cache_dir()

    @property
    def index_path(self) -> Path:
        return self.cache_dir / "raw-lyrics-index.jsonl"

    def _read_disk_index(self) -> tuple[list[IndexEntry] | None, float | None]:
        try:
            age = max(0.0, time.time() - self.index_path.stat().st_mtime)
            entries = parse_index(self.index_path.read_bytes())
        except OSError:
            return None, None
        return (entries or None), age

    async def _index_now(self) -> list[IndexEntry] | None:
        """The index if there is one (starting a background download when it
        is missing or older than a week), else None. Never waits for a download."""
        age: float | None = None
        if not self._disk_checked:
            self._disk_checked = True
            entries, age = await asyncio.to_thread(self._read_disk_index)
            if entries:
                self._index = entries
        elif self._index is not None:
            try:
                age = time.time() - self.index_path.stat().st_mtime
            except OSError:
                age = None
        if self._index is None or (age is not None and age > self._max_age_s):
            self._start_download()
        return self._index

    def _start_download(self) -> None:
        loop = asyncio.get_running_loop()
        if self._task is not None and not self._task.done() and self._task_loop is loop:
            return
        if time.monotonic() < self._retry_at:
            return
        self._task_loop = loop
        self._task = loop.create_task(self._download_index())

    async def _download_index(self) -> None:
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(INDEX_TIMEOUT_S), transport=self._transport,
                                         follow_redirects=True, verify=shared_ssl_context()) as http:
                resp = await http.get(self.index_url, headers={"User-Agent": USER_AGENT})
            if resp.status_code != 200:
                raise LookupFailed(f"HTTP {resp.status_code}")
            data = resp.content
            if len(data) > MAX_INDEX_BYTES:
                raise LookupFailed("index too large")
            entries = parse_index(data)
            if not entries:
                raise LookupFailed("index has no usable entries")
            await asyncio.to_thread(self._write_index, data)
            self._index = entries
            self._disk_checked = True
            log.info("amll: index downloaded (%d entries)", len(entries))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._retry_at = time.monotonic() + INDEX_RETRY_S
            log.warning("amll: index download failed: %r", exc)

    def _write_index(self, data: bytes) -> None:
        tmp_name = None
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(dir=self.cache_dir, suffix=".tmp")
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
            os.replace(tmp_name, self.index_path)
            tmp_name = None
        except OSError as exc:
            log.warning("amll: could not write the index cache: %s", exc)
        finally:
            if tmp_name:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass

    async def warm(self, timeout: float | None = 120.0) -> bool:
        """Wait until an index is available and any download in progress is
        done (downloading if needed): for the coverage tool, not the app.
        True if there is an index."""
        await self._index_now()
        task = self._task
        if task is not None and not task.done() and self._task_loop is asyncio.get_running_loop():
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout)
            except (asyncio.TimeoutError, Exception):
                pass
        return self._index is not None

    # -- lookup --------------------------------------------------------

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        if time.monotonic() < self._backoff_until:
            raise LookupFailed("amll: backing off after a failure")
        index = await self._index_now()
        if index is None:
            raise LookupFailed("amll: index not downloaded yet (downloading in the background)")
        candidates = match_index(index, query)
        if not candidates:
            return None
        try:
            return await asyncio.wait_for(self._try_candidates(candidates, query, client), LOOKUP_BUDGET_S)
        except asyncio.TimeoutError:
            self._backoff_until = time.monotonic() + self._backoff_s
            raise LookupFailed("amll: timed out") from None
        except LookupFailed:
            self._backoff_until = time.monotonic() + self._backoff_s
            raise

    async def _try_candidates(self, candidates: list[_Candidate], query: TrackQuery,
                              client: httpx.AsyncClient) -> LyricsResult | None:
        for cand in candidates:
            data = await self._download(cand.entry.file, client)
            doc = read_ttml(data, lang=query.lang) if data else None
            if doc is None:
                continue
            # The file states the song's length; check it the way every provider's result is checked.
            score = score_candidate(query, TrackQuery(cand.title, cand.artist, cand.entry.album,
                                                      doc.duration_ms))
            if score < MATCH_THRESHOLD:
                continue
            lines = _lines_for(doc, query.duration_ms)
            if not lines:
                continue
            problem = timing_problem(lines, query.duration_ms or doc.duration_ms)
            if problem:
                log.info("amll: skipping %s: %s", cand.entry.file, problem)
                continue
            word_synced = any("words" in line for line in lines)
            return LyricsResult(
                STATUS_SYNCED,
                lines,
                None,
                word_synced,
                SOURCE_AMLL,
                score,
                translation_lang=doc.translation_lang,
                roman_lang=doc.roman_lang,
            )
        return None

    async def _download(self, file: str, client: httpx.AsyncClient) -> bytes | None:
        url = self.ttml_url.format(file=file)
        try:
            resp = await client.get(url, headers={"User-Agent": USER_AGENT})
        except httpx.HTTPError as exc:
            raise LookupFailed(f"{url}: {exc!r}") from exc
        if resp.status_code == 404:
            return None
        if resp.status_code != 200:
            raise LookupFailed(f"{url}: HTTP {resp.status_code}")
        return resp.content if len(resp.content) <= MAX_TTML_BYTES else None
