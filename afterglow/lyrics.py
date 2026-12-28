"""Lyrics lookup: a chain of lyric providers, parsers, matching and a small cache.

Standalone: nothing here knows about the server or engine. The result maps
directly onto the ``lyrics`` message of README "Message format v1"
(``status``, ``lines``, ``plain``, ``word_synced``, ``source``); see
``LyricsResult.to_message``.

Providers
    A provider is a small unit with a ``name`` and
    ``async fetch(query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None``
    (see ``LyricsProvider``). It returns its best match for the song, None when
    it has nothing, and raises ``LookupFailed`` when a request failed (so a
    "not found" is not cached). Every candidate is scored with
    ``score_candidate`` and rejected below ``MATCH_THRESHOLD``. Sources are
    optional KPoe (LyricsPlus), optional NetEase Cloud Music, AMLL TTML DB, and LRCLIB.

Chain
    ``fetch_lyrics`` runs the providers in order (optional KPoe, optional
    NetEase, AMLL, then LRCLIB; see ``default_providers``). A later provider's result
    replaces an earlier one only if it ranks higher (word-synced > line-synced
    > plain / instrumental), so a word-synced result beats a line-synced one
    from an earlier provider. It stops at the first word-synced result, and
    stops asking providers once the whole lookup has taken CHAIN_DEADLINE_S,
    keeping what a provider had already found (an LRCLIB answer is usable
    before its optional search has finished). The chosen result (with its
    ``source``) is cached per song. Whatever a provider returns first loses the
    lines at its start and end that are not lyrics (credits, sample citations,
    service notices, copyright lines, the file's own "Artist - Title" line), for
    every source and before ranking (see ``_without_non_lyrics``).

``fetch_lyrics`` never raises for network or parse problems. A lookup that
failed because of an error (as opposed to the providers really having no
entry) is returned as ``not_found`` and is not cached.
"""
from __future__ import annotations

import asyncio
import difflib
import hashlib
import json
import logging
import math
import os
import re
import ssl
import statistics
import tempfile
import time
import unicodedata
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from itertools import combinations
from pathlib import Path
from typing import Any, Iterable, Protocol

import httpx
import yaml

from . import platform as plat

log = logging.getLogger("afterglow.lyrics")

# The C build of PyYAML's safe loader when present (about 7x faster), else the
# pure-Python one. Both only build plain dicts / lists / scalars.
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)

LRCLIB_URL = "https://lrclib.net/api"
USER_AGENT = "Afterglow"
REQUEST_TIMEOUT_S = 8.0
# One lookup's limit across the whole provider chain. Every request has its own
# timeout, but they add up (LRCLIB alone can make six, AMLL has its own budget),
# and the app shows "loading" until the chain answers.
CHAIN_DEADLINE_S = 20.0
# No provider is asked with less than this much of the budget left: no request
# answers that fast, and starting one only delays the answer by its own timeout.
CHAIN_MIN_S = 0.01

_ssl_context: ssl.SSLContext | None = None


def shared_ssl_context() -> ssl.SSLContext:
    """The TLS settings every HTTP client here uses, made once.

    Each new httpx client otherwise loads the certificate store again (about a
    quarter of a second of CPU), and a lyrics lookup makes one for every new
    song. Same verification as httpx's default."""
    global _ssl_context
    if _ssl_context is None:
        _ssl_context = httpx.create_ssl_context()
    return _ssl_context

STATUS_SYNCED = "synced"
STATUS_PLAIN = "plain"
STATUS_INSTRUMENTAL = "instrumental"
STATUS_NOT_FOUND = "not_found"

SOURCE_LRCLIB = "lrclib"
SOURCE_KPOE = "kpoe"
SOURCE_NETEASE = "netease"

NOT_FOUND_TTL_S = 24 * 60 * 60
# A not-found answer is only remembered for lookups with at least this duration.
MIN_CACHEABLE_DURATION_MS = 30_000
# Plain and instrumental answers are looked up again after this long: a provider
# can gain timed lyrics for a song later, and a lookup without a duration can
# only have found the plain text. The old answer is kept if the lookup finds
# nothing (see _cache_read).
PLAIN_REFRESH_S = 7 * 24 * 60 * 60
# Line-synced lyrics are looked up again in the background, in case a source
# has since added word timing (new releases often get it days or weeks later):
# at most once every WORD_RECHECK_NEW_S during the first WORD_RECHECK_NEW_FOR_S
# after the lyrics were first found, then once every WORD_RECHECK_OLD_S. The
# lyrics on screen stay until something better turns up (recheck_word_sync).
WORD_RECHECK_NEW_S = 24 * 60 * 60
WORD_RECHECK_NEW_FOR_S = 30 * 24 * 60 * 60
WORD_RECHECK_OLD_S = 30 * 24 * 60 * 60
# Cache files nobody has written or read for this long are deleted, and so are
# leftover temp files. Checked at most once a day per process.
CACHE_MAX_AGE_S = 90 * 24 * 60 * 60
CACHE_PRUNE_INTERVAL_S = 24 * 60 * 60
# Matching (score_candidate). When the player reports a duration, a candidate
# must be within this of it.
DURATION_TOLERANCE_MS = 2000
MIN_TITLE_SIMILARITY = 0.6
MIN_ARTIST_SIMILARITY = 0.5
MATCH_THRESHOLD = 0.5
# Without a duration to confirm a match, two titles are one song only when they
# agree once catalog tags are ignored, when one is the other with whole words
# added that name a recording of it ("Song" / "Song (Live)"), or when they differ
# by a letter or two ("Paper Lantern" / "Paper Lanterns"). A title that is only
# part of the other at letter level ("Run" / "Runaway") is a different song, and
# so is one with a word of its own added ("Silver" / "Silver Lantern").
SAME_TITLE_SIMILARITY = 0.85
# A title that differs only in its accents or apostrophes ("Été" / "Ete"): the
# same song, but a hair under the exact spelling, so the exact one wins a tie
# between two catalog entries (see _similarity).
FOLDED_SIMILARITY = 0.99
# Used for the last line when neither the player nor the provider gives a duration.
DEFAULT_LAST_LINE_MS = 5000
# Word-synced files have no empty (gap) lines. A silence of at least this long
# between the end of one sung line and the start of the next becomes a gap
# line (text ""), starting GAP_HOLD_MS after the sung end, so views behave as
# with an LRC gap. Measured on LRCLIB files: silences where the LRC had a gap
# line were 4.4 s and longer; elsewhere almost all were under 4 s.
GAP_MIN_SILENCE_MS = 4000
GAP_HOLD_MS = 1000
# A held final syllable may ring briefly into the next line. Only its end
# can be trimmed. All starts still have to belong to the displayed line.
FINAL_NOTE_OVERLAP_MS = 500
# Completeness comparison across matching synced LRCLIB candidates of the same
# duration. A candidate is an outlier if it misses a large chunk of the song
# (>15 s later first sung line, >15 s earlier last sung line, or >15 s larger
# longest gap than the median of the other matches). A lone leading or trailing
# line separated by at least EDGE_CREDIT_GAP_MS (e.g. a "0:00 Artist - Title"
# credit) is ignored when computing start, end, and interior gaps.
LATE_START_OUTLIER_MS = 15_000
EARLY_END_OUTLIER_MS = 15_000
GAP_OUTLIER_MS = 15_000
EDGE_CREDIT_GAP_MS = 15_000
# Ignore occasional mistimed lines and require most of the text to match.
TIMING_OFFSET_PERCENTILE = 0.8
TIMING_MIN_MATCH_FRACTION = 0.6
# Close peers establish consensus, with room for ordinary timestamp variation.
TIMING_AGREEMENT_MS = 1000
TIMING_OUTLIER_MS = 2500
# Checks on one synced file on its own (timing_problem), for when there is no
# other file to compare it with. Any one of these makes the timing unusable:
# a sung line starts more than TIMING_PAST_END_MS after the song ends; at
# least CRAMMED_FRACTION of the sung lines (and CRAMMED_MIN_LINES or more) sit
# in one bunch whose starts follow each other by under CRAMMED_GAP_MS each
# (broken or placeholder timestamps; a translation or backing line stamped just
# after its original only makes a bunch of two); or, in a song of at least
# SPREAD_MIN_DURATION_MS with SPREAD_MIN_LINES distinct starts or more, every
# line starts within SPREAD_MIN_FRACTION of the song and within
# SPREAD_MAX_SPAN_MS (a long track with one real verse keeps its lyrics).
TIMING_PAST_END_MS = 5000
CRAMMED_GAP_MS = 200
CRAMMED_FRACTION = 0.5
CRAMMED_MIN_LINES = 4
SPREAD_MIN_DURATION_MS = 90_000
SPREAD_MIN_LINES = 8
SPREAD_MIN_FRACTION = 0.15
SPREAD_MAX_SPAN_MS = 30_000
# 2: word sync and source. 3: the AMLL provider joined the chain. 4: completeness
# filtering. 5: timing agreement. 6: single-file timing checks, copies of
# one upload count once for completeness. 7: clean/explicit preference.
# 8: translated and romanised lyrics (translation, roman, translation_lang, roman_lang).
# 9: TTML singer roles and timed backing vocals.
# 10: words masked with a dash ("b-") count as censored.
# 11: record the matched duration and retry outdated optional-source checks.
# 12: an uncensored find from a later provider beats a bleeped one; plural credit labels.
# 13: credit lines removed for every source and at the end.
# 14: more credit labels ("人声", "混音助理", "Mix assistant") and long credit blocks.
# 15: clean edits get their own cache entry, symbol-only titles no longer share one,
#     and a synced entry with no lines counts as a miss.
# 16: reject explicit text on clean edits and keep short overlapping final notes.
# Entries written by older versions are looked up again once (and kept if that
# lookup fails).
CACHE_VERSION = 16
# The last cache version whose key layout _legacy_cache_key reproduces, for
# entries written before the album and the clean edit had fields of their own.
# Versions 14 and before (the released 1.3 app wrote 13) all used it.
LEGACY_CACHE_VERSION = 14
# The first cache version whose entries had their credit lines removed with
# today's rules (see _without_non_lyrics); older ones are cleaned when kept.
CREDITS_CACHE_VERSION = 14


# --------------------------------------------------------------------------
# Common types
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class TrackQuery:
    """A song: what is playing (wanted), or what a provider offers (candidate)."""
    title: str
    artist: str
    album: str = ""
    duration_ms: int | None = None
    lang: str | None = None


@dataclass
class LyricsResult:
    """A provider's (or the chain's) answer.

    ``lines``: ``[{start_ms, end_ms, text, sung_end_ms?, words?, translation?, roman?, singer?, bg?}]`` with
    ``words`` = ``[{text, start_ms, end_ms, roman?}]`` (only for synced).
    ``score``: the match score of the candidate it came from (0..1).
    ``complete``: False when the provider could not finish checking for a
    better version (a request failed): used, but not cached.
    """
    status: str = STATUS_NOT_FOUND
    lines: list[dict[str, Any]] = field(default_factory=list)
    plain: str | None = None
    word_synced: bool = False
    source: str | None = None
    score: float = 0.0
    translation_lang: str | None = None
    roman_lang: str | None = None
    complete: bool = field(default=True, compare=False, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "lines": self.lines,
            "plain": self.plain,
            "word_synced": self.word_synced,
            "source": self.source,
            "score": self.score,
            "translation_lang": self.translation_lang,
            "roman_lang": self.roman_lang,
        }

    def to_message(self, track_id: str) -> dict[str, Any]:
        """The ``lyrics`` message of Message format v1. ``word_synced`` is
        sent with ``synced`` only; ``source`` only when something was found."""
        from .protocol import duet_fields

        msg: dict[str, Any] = {
            "v": 1,
            "type": "lyrics",
            "track_id": track_id,
            "status": self.status,
            "lines": self.lines if self.status == STATUS_SYNCED else [],
            "plain": self.plain if self.status == STATUS_PLAIN else None,
            "translation_lang": self.translation_lang if self.status == STATUS_SYNCED else None,
            "roman_lang": self.roman_lang if self.status == STATUS_SYNCED else None,
        }
        if self.status == STATUS_SYNCED:
            msg["word_synced"] = self.word_synced
            msg.update(duet_fields(line.get("singer") for line in self.lines))
        if self.status != STATUS_NOT_FOUND and self.source:
            msg["source"] = self.source
        return msg


class LookupFailed(Exception):
    """A provider's request failed (network, timeout, server error, bad JSON)."""


class LyricsProvider(Protocol):
    """One source of lyrics. See the module docstring for the contract."""
    name: str

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        ...


def result_rank(result: LyricsResult | None) -> int:
    """How good a result is, across providers: word-synced 3, line-synced 2,
    plain or instrumental 1, nothing 0."""
    if result is None:
        return 0
    if result.status == STATUS_SYNCED:
        return 3 if result.word_synced else 2
    return 1 if result.status in (STATUS_PLAIN, STATUS_INSTRUMENTAL) else 0


_NOT_FOUND = LyricsResult()

# The result a provider already had when the part of its work that followed ran
# out of the lookup's time (see LrclibProvider and fetch_lyrics). Per task, so
# two lookups at once cannot see each other's answers.
_obtained: ContextVar[LyricsResult | None] = ContextVar("afterglow_lyrics_obtained",
                                                        default=None)


def default_cache_dir() -> Path:
    return plat.cache_dir("lyrics")


# --------------------------------------------------------------------------
# Text helpers and matching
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
    """How alike two strings are, 0..1, ignoring accents and apostrophes as well
    as case and punctuation: a catalog and a player often spell one song apart
    ("Été" / "Ete", "L'été" / "Lete"), and the bare letters alone would leave
    those under every rule below. The exact spelling still scores higher
    (FOLDED_SIMILARITY for the rest), so it wins a tie between two entries that
    fold alike, as "Lete" and "L'été" do: picking the first of those would hand
    a song the art of another. Pure."""
    a_raw, b_raw = a, b
    a, b = _normalize(a), _normalize(b)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    a, b = _normalize(_fold(a_raw)), _normalize(_fold(b_raw))
    if not a or not b:
        return 0.0
    if a == b:
        return FOLDED_SIMILARITY
    ratio = difflib.SequenceMatcher(None, a, b).ratio()
    # "A & B" vs "A", or "Song" vs "Song live": containment counts as close.
    if a in b or b in a:
        ratio = max(ratio, 0.85)
    return ratio


def _same_title(wanted: str, candidate: str) -> bool:
    """Exact title after ignoring catalog tags, case, and punctuation."""
    def normalize_title(title: str) -> str:
        return _normalize(clean_title(title).replace("'", "").replace("’", ""))

    title = normalize_title(wanted)
    return bool(title) and title == normalize_title(candidate)


def _fold(text: str) -> str:
    """Text without accents ("Été" -> "Ete") or apostrophes ("I'm" -> "Im"),
    the two spellings a catalog and a player often disagree on."""
    decomposed = unicodedata.normalize("NFKD", text or "")
    stripped = "".join(char for char in decomposed if not unicodedata.combining(char))
    return stripped.replace("'", "").replace("’", "").replace("‘", "")


# "Pt. 1", "Part 2", "Vol. 3": a numbered part is a recording of its own.
_PART_MARKER = re.compile(r"\b(pt|part|vol|volume)\b\.?\s*(\d{1,3})\b", re.IGNORECASE)
_PART_KINDS = {"pt": "part", "part": "part", "vol": "volume", "volume": "volume"}


def _part_of(title: str) -> tuple[str, str] | None:
    """The numbered part a title names ("Song, Pt. 2" -> ("part", "2")), or None."""
    match = _PART_MARKER.search(_fold(clean_title(title)))
    if not match:
        return None
    return _PART_KINDS[match.group(1).casefold()], match.group(2)


def _title_words(title: str) -> list[tuple[str, int]]:
    """A title's core words (see ``_title_core``), each with the part of the
    title it sits in: 0 for the title itself, and a number of its own for each
    bracket and for each further title of a medley ("A (Live) / B"). A place
    note ends with its part, so the part a word came from has to travel with it.
    A nested bracket closes back into the bracket that holds it, and a slash
    outside them ends the part before it. Pure."""
    text = unicodedata.normalize("NFKC", _PART_MARKER.sub(" ", _fold(clean_title(title))))
    words: list[tuple[str, int]] = []
    part: list[str] = []

    def flush(group: int) -> None:
        words.extend((word, group) for word in _normalize("".join(part)).split())
        part.clear()

    group = 0  # the part the words being read sit in, 0 outside every bracket
    parts = 0
    open_parts: list[int] = []  # the part each open bracket was opened in, innermost last
    for char in text:
        if char in "([":
            flush(group)
            open_parts.append(group)
            if len(open_parts) == 1:
                # Only the outermost bracket starts a part: a bracket inside it
                # belongs to the note the outer one holds ("A (Live at [B])").
                parts += 1
                group = parts
        elif char in ")]":
            flush(group)
            # Closing a nested bracket goes back to the part it was opened in.
            group = open_parts.pop() if open_parts else 0
        elif char == "/" and not open_parts:
            # A slash between two titles is a medley ("A / B", "A/B", "A - Live
            # at Wembley / B"), so the part before it ends there and the place
            # note stops at the slash. Inside a bracket a slash names a second
            # place ("A (Live at Wembley / London)"), not another song.
            flush(group)
            parts += 1
            group = parts
        else:
            part.append(char)
    flush(group)
    return words


def _title_core(title: str) -> str:
    """A title's words, without its numbered part, accents or apostrophes."""
    return " ".join(word for word, _ in _title_words(title))


def _symbols_of(title: str) -> str:
    """A title made only of symbols ("!!!"), which has no words to compare."""
    return _squash(unicodedata.normalize("NFKC", _fold(clean_title(title))).casefold())


# Words that name a recording of a song, never another song: "Song (Live)",
# "Song - 2011 Remaster", "Song (Acoustic Mix)". One title adding words around
# the other is the same song only when every added word is one of these (or a
# year, or a guest credit), which is what keeps "Silver" and "Silver Lantern"
# apart in a catalog as deep as LRCLIB's.
_RECORDING_WORDS = frozenset({
    "acoustic", "alternate", "anniversary", "bonus", "clean", "demo", "digital",
    "edit", "explicit", "extended", "instrumental", "live", "mix", "mixed", "mono",
    "original", "radio", "recorded", "recording", "remaster", "remastered", "remix",
    "remixed", "session", "sessions", "single", "stereo", "take", "unplugged", "version",
})
# The small words a version note is written with ("the", "and").
_GLUE_WORDS = frozenset({"a", "an", "and", "or", "the"})
# What a guest credit starts with: the name after it is not a title word.
_GUEST_WORDS = frozenset({"feat", "featured", "featuring", "ft", "with"})
# A recording named by where (or when) it was made: "Live at Wembley",
# "Recorded at the Roundhouse", "Live in 1985", "Sessions from the Barn". The
# words after the place lead are a place, so anything may follow them there, up
# to the end of the part the note sits in.
_PLACE_MARKERS = frozenset({"live", "recorded", "recording", "session", "sessions",
                            "unplugged"})
_PLACE_LEADS = frozenset({"at", "from", "in", "on"})
# Every word a version or recording note is made of.
_NOTE_WORDS = _RECORDING_WORDS | _PLACE_MARKERS
_TITLE_YEAR = re.compile(r"^(?:19|20)\d{2}$")


def _qualifier_words(words: list[tuple[str, int]]) -> bool:
    """True when ``words`` (each with the part of the title it sits in, see
    ``_title_words``) only name a version or recording of a song (a qualifier, a
    year, a guest credit, or the place a recording was made), not another song.
    Pure."""
    rest = list(words)
    while rest and rest[0][0] in _GLUE_WORDS:
        rest = rest[1:]
    if not rest:
        return False
    if rest[0][0] in _GUEST_WORDS:
        return True
    # "Live at Wembley": what follows the place lead is that place, up to the
    # end of the part the note sits in. Outside it those words are title words
    # of their own, so "Song (Live at Wembley) / Other" stays a medley rather
    # than becoming a recording of "Song". Every note goes, so a recording that
    # names two places ("Song (Live at Wembley) (Live in London)") is the song.
    kept: list[tuple[str, int]] = []
    note: int | None = None  # the part whose place note is being left out
    for index, (word, group) in enumerate(rest):
        if note is not None:
            if group == note:
                continue
            note = None
        if index and word in _PLACE_LEADS and rest[index - 1][0] in _PLACE_MARKERS:
            note = group
            continue
        kept.append((word, group))
    rest = kept
    if not any(word in _NOTE_WORDS or _TITLE_YEAR.match(word) for word, _ in rest):
        return False
    return all(word in _NOTE_WORDS or word in _GLUE_WORDS or _TITLE_YEAR.match(word)
               for word, _ in rest)


def _extra_words(inner: list[tuple[str, int]],
                 outer: list[tuple[str, int]]) -> list[tuple[str, int]] | None:
    """The words ``outer`` adds around ``inner`` (whole words, each with the part
    of the title it sits in), or None when it does not contain it. Pure."""
    if len(inner) > len(outer):
        return None
    wanted = [word for word, _ in inner]
    for start in range(len(outer) - len(inner) + 1):
        if [word for word, _ in outer[start:start + len(inner)]] == wanted:
            return outer[:start] + outer[start + len(inner):]
    return None


def _title_agrees(wanted: str, candidate: str) -> bool:
    """Whether two titles can name one song when no duration confirms it.

    The strict rule, for LRCLIB alone (see ``score_candidate``): its catalog is
    deep enough that a near miss is usually another recording. True when the
    titles agree once accents, apostrophes and catalog tags are ignored, when
    one is the other with nothing but recording qualifiers added ("Song" /
    "Song (Live)", "Song" / "Song - 2011 Remaster", see ``_qualifier_words``),
    or when they differ only by spelling (SAME_TITLE_SIMILARITY). "Run" and
    "Runaway" do not agree: the shorter one is only part of the longer, letter by
    letter. "Silver" and "Silver Lantern" do not agree either: the added word
    names another song, and so does anything a place note leaves outside its
    part: another bracket, or a medley's slash ("Silver" / "Silver - Live at
    Wembley / Gold"). Neither do two numbered parts ("Pt. 1" / "Pt. 2"). A title
    of only symbols ("!!!") agrees with itself. Pure.
    """
    if _part_of(wanted) != _part_of(candidate):
        return False
    a, b = _title_core(wanted), _title_core(candidate)
    if not a or not b:
        # Nothing to compare but the symbols themselves.
        symbols = _symbols_of(wanted)
        return bool(symbols) and symbols == _symbols_of(candidate)
    if a == b:
        return True
    inner, outer = sorted((_title_words(wanted), _title_words(candidate)), key=len)
    extra = _extra_words(inner, outer)
    if extra is not None and _qualifier_words(extra):
        return True
    return difflib.SequenceMatcher(None, a, b).ratio() >= SAME_TITLE_SIMILARITY


def score_candidate(wanted: TrackQuery, candidate: TrackQuery, *,
                    strict_title: bool = False) -> float:
    """How well a provider's candidate matches the wanted song, 0..1.

    0 (rejected) when the title or artist is too different, when the wanted
    duration is known and the candidate's is unknown or more than
    DURATION_TOLERANCE_MS away, or, without a duration and with
    ``strict_title``, when the titles are not alike enough for one song (see
    ``_title_agrees``: "Run" must not match "Runaway"). Only the LRCLIB provider
    asks for the strict rule; the others (AMLL, KPoe, NetEase, and the cover and
    motion-art lookups) match titles loosely, as they always have. Otherwise a
    weighted mix: title 0.45 (noise like "(feat. X)" ignored), artist 0.35,
    album 0.1 and duration 0.1 (each 0.5 when unknown on either side). Use a
    candidate only if the score is at least MATCH_THRESHOLD. Pure.
    """
    title_sim = max(_similarity(wanted.title, candidate.title),
                    _similarity(clean_title(wanted.title), clean_title(candidate.title)))
    artist_sim = (_similarity(wanted.artist, candidate.artist)
                  if wanted.artist and candidate.artist else 0.5)
    if title_sim < MIN_TITLE_SIMILARITY or artist_sim < MIN_ARTIST_SIMILARITY:
        return 0.0
    if strict_title and not wanted.duration_ms and not _title_agrees(wanted.title, candidate.title):
        return 0.0
    if wanted.duration_ms:
        if not candidate.duration_ms:
            return 0.0
        diff = abs(candidate.duration_ms - wanted.duration_ms)
        if diff > DURATION_TOLERANCE_MS:
            return 0.0
        duration_score = 1.0 - 0.5 * diff / DURATION_TOLERANCE_MS
    else:
        duration_score = 0.5
    album_score = (_similarity(wanted.album, candidate.album)
                   if wanted.album and candidate.album else 0.5)
    return 0.45 * title_sim + 0.35 * artist_sim + 0.1 * album_score + 0.1 * duration_score


def cache_key(title: str, artist: str, album: str = "", *,
              with_edition: bool = False) -> str:
    """The cache entry a song belongs to.

    Without ``with_edition`` this is the public per-song offset key
    (``track.song_key`` in protocol.py), where the app files every saved timing
    nudge: it must keep meaning exactly what it always did, symbols and all.
    The lyrics cache asks for the fields it needs on top: the album and, for the
    clean edit, a separate edition field (the clean and explicit edits of one
    album share their titles and album, and must not share their lyrics).
    """
    if not with_edition:
        return _normalize(artist) + "\n" + _normalize(clean_title(title))
    key = _key_text(artist) + "\n" + _key_text(clean_title(title))
    album_text = _squash(unicodedata.normalize("NFKC", album).casefold())
    if album_text:
        # Its own field: an album *named* "Clean" is not the clean edit.
        key += "\nalbum:" + album_text
    if _clean_edition(title, album):
        key += "\nedition:clean"
    return key


def _legacy_cache_key(title: str, artist: str, album: str = "") -> str:
    """The key an older cache version (v14 and before) filed this song under.

    Version 15 gave the album and the clean edit their own fields
    (``album:`` / ``edition:clean``), so an entry from an older version sits
    under a key this version never computes. Reading that key too costs one
    lookup, while missing it offline would cost the lyrics of every song looked
    up before the upgrade. This is that version's key function, word for word:
    the bare album, and no edit marker at all (versions 14 and before filed the clean edit
    of a song under the same key as the explicit one). Pure.
    """
    key = _normalize(artist) + "\n" + _normalize(clean_title(title))
    legacy_album = _squash(unicodedata.normalize("NFKC", album).casefold())
    return key + "\n" + legacy_album if legacy_album else key


def _key_text(text: str) -> str:
    """Normalized text for the lyrics cache key, keeping titles and artists made
    only of symbols ("!!!", "???") apart: those normalize to nothing, and two
    such names are different songs."""
    normalized = _normalize(text)
    return normalized or _squash(unicodedata.normalize("NFKC", text or "").casefold())



def _squash(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _ms(value: Any) -> int | None:
    """A non-negative millisecond value, or None for anything else (bools too)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    # Times cross the wire as JSON numbers and must fit exactly in JavaScript.
    if not 0 <= value <= 2**53 - 1:
        return None
    return round(value)


def _words_for_line(raw: Any, text: str, start: int, sung_end: int | None,
                    source_end: int | None = None) -> list[dict[str, Any]] | None:
    """Validated words of one line, or None if they can't be trusted.

    ``raw``: ``[{text, start_ms, end_ms?}]``. Words must be in order, inside
    [start, sung_end], and their texts must join to the line's text. Each
    token may carry its own end, otherwise it ends where the next starts
    (at sung_end for the last). Texts are trimmed.
    """
    if sung_end is None or not isinstance(raw, list) or not raw:
        return None
    texts: list[str] = []
    starts: list[int] = []
    for w in raw:
        if not isinstance(w, dict) or not isinstance(w.get("text"), str):
            return None
        t, s = w["text"], _ms(w.get("start_ms"))
        if s is None or not t.strip():
            return None
        texts.append(t)
        starts.append(s)
    if starts[0] < start or starts[-1] > sung_end:
        return None
    if any(b < a for a, b in zip(starts, starts[1:])):
        return None
    if _squash("".join(texts)) != text:
        return None
    ends = []
    for token, token_start, default_end in zip(raw, starts, starts[1:] + [sung_end]):
        end = _ms(token.get("end_ms", default_end))
        # The line was shortened at the next line's start. Don't discard
        # every word over one trailing note that fit the original line.
        if (len(ends) == len(starts) - 1 and end is not None and source_end is not None
                and token_start < sung_end < end <= min(source_end, sung_end + FINAL_NOTE_OVERLAP_MS)):
            end = sung_end
        if end is None or not token_start <= end <= sung_end:
            return None
        ends.append(end)
    return _whole_words(texts, starts, ends)


def _whole_words(texts: list[str], starts: list[int], ends: list[int]) -> list[dict[str, Any]]:
    """Whole words from timed tokens. Consecutive tokens with no whitespace
    between them (syllables: "Hel", "lo") become one word, from the first
    token's start to the last token's end. A token with whitespace inside it
    ("run along") is split into its words, its time shared out by letter
    count."""
    groups: list[list[Any]] = []  # [text, start, end] of whole tokens
    glued = False  # the previous token ended without whitespace
    for t, s, e in zip(texts, starts, ends):
        if groups and glued and not t[:1].isspace():
            groups[-1][0] += t
            groups[-1][2] = e
        else:
            groups.append([t, s, e])
        glued = not t[-1:].isspace()
    words: list[dict[str, Any]] = []
    for t, s, e in groups:
        parts = t.split()
        if len(parts) <= 1:
            words.append({"text": _squash(t), "start_ms": s, "end_ms": e})
            continue
        total = sum(len(p) for p in parts)
        done = 0
        for p in parts:
            ws = s + round((e - s) * done / total)
            done += len(p)
            we = s + round((e - s) * done / total)
            words.append({"text": p, "start_ms": ws, "end_ms": we})
    return words


# --------------------------------------------------------------------------
# LRC parsers (plain LRC and enhanced LRC with <mm:ss.xx> word tags)
# --------------------------------------------------------------------------

# A time inside a stamp: mm:ss[.xx], or an hour stamp "[h:mm:ss.xx]" as long
# files write them. Three colon fields are ambiguous: "[00:03:50]" has always
# meant 3.50 s (mm:ss:cc) in the files people have, so three fields are an hour
# stamp only when a dot fraction leaves no doubt ("[1:02:03.45]", and with the
# two-digit middle field an hour stamp writes, "[0:02:03.45]" too). Two
# alternatives, one set of named groups; see _stamp_ms.
_TIME = (
    r"(?:(?P<hours>\d{1,3}):(?P<hmin>\d{1,3}):(?P<hsec>\d{1,2})(?:\.(?P<hfrac>\d{1,3}))?"
    r"|(?P<minutes>\d{1,3}):(?P<seconds>\d{1,2})(?:[.:](?P<fraction>\d{1,3}))?)"
)
_TIMESTAMP = re.compile(r"\[" + _TIME + r"\]")
_WORD_TAG = re.compile(r"<" + _TIME + r">")


def _stamp_ms(match: re.Match[str]) -> int:
    """Milliseconds from a ``_TIME`` match.

    ``[1:02:03.45]`` is an hour stamp: a dot fraction and three fields, as
    mm:ss:cc is written without a dot. A two-digit middle field settles a zero
    hour too, so ``[0:02:03.45]`` is 2 min 3.45 s, not 2.03 s. Any other three
    colon fields keep the older meaning, mm:ss:cc, so ``[00:03:50]`` still
    times 3.50 s.
    """
    groups = match.groupdict()
    hour_stamp = (groups["hours"] is not None and groups["hfrac"] is not None
                  and (len(groups["hmin"]) == 2 or int(groups["hours"]) >= 1))
    if hour_stamp:
        hours, minutes, seconds, fraction = (groups["hours"], groups["hmin"],
                                             groups["hsec"], groups["hfrac"])
    elif groups["hours"] is not None:
        # A leading zero without a dot fraction, or a one-digit middle field: mm:ss:cc.
        # A fourth field on such a malformed stamp is dropped so the line keeps a
        # usable time.
        hours, minutes, seconds, fraction = None, groups["hours"], groups["hmin"], groups["hsec"]
    else:
        hours, minutes, seconds, fraction = (None, groups["minutes"], groups["seconds"],
                                             groups["fraction"])
    ms = 0
    if fraction:
        # "5" = tenths, "50" = hundredths, "500" = milliseconds.
        ms = int(fraction.ljust(3, "0"))
    return ((int(hours or 0) * 3600) + int(minutes) * 60 + int(seconds)) * 1000 + ms


def _lrc_entries(lrc: str) -> list[tuple[int, int, str]]:
    """``(start, first stamp of its source line, raw text after the stamps)``,
    sorted by start (stable). A line with several stamps gives several entries."""
    entries: list[tuple[int, int, str]] = []
    for raw in (lrc or "").splitlines():
        raw = raw.strip()
        stamps: list[int] = []
        pos = 0
        while True:
            m = _TIMESTAMP.match(raw, pos)
            if not m:
                break
            stamps.append(_stamp_ms(m))
            pos = m.end()
            while pos < len(raw) and raw[pos] == " ":
                pos += 1
        if not stamps:
            continue  # metadata tag, blank line without a timestamp, or junk
        for start in stamps:
            entries.append((start, stamps[0], raw[pos:]))
    entries.sort(key=lambda e: e[0])
    return entries


def _line_ends(starts: list[int], duration_ms: int | None,
               last_sung_end: int | None = None) -> list[int]:
    """Each line ends where the next starts; the last at the song's end."""
    ends = starts[1:]
    if starts:
        last = starts[-1]
        if duration_ms and duration_ms > last:
            ends.append(duration_ms)
        else:
            ends.append(max(last_sung_end or 0, last + DEFAULT_LAST_LINE_MS))
    return ends


def parse_lrc(lrc: str, duration_ms: int | None = None) -> list[dict[str, Any]]:
    """Parse LRC text into ``[{start_ms, end_ms, text}]``.

    Handles ``[mm:ss.xx]``, ``[mm:ss.xxx]`` and hour stamps ``[h:mm:ss.xx]``
    (the unambiguous form: ``[1:02:03.45]``; a bare ``[00:03:50]`` keeps its
    older meaning, 3.50 s, see ``_stamp_ms``), several timestamps on one line,
    and ignores metadata tags such as ``[ar:Artist]`` and inline word tags.
    Empty lines are kept (text ""). ``end_ms`` is the next line's start; the
    last line ends at ``duration_ms`` (or a few seconds after it starts if
    that is unknown).
    """
    entries = _lrc_entries(lrc)
    ends = _line_ends([e[0] for e in entries], duration_ms)
    return [{"start_ms": start, "end_ms": end, "text": _squash(_WORD_TAG.sub("", raw))}
            for (start, _, raw), end in zip(entries, ends)]


def _tagged_words(raw: str, start: int, shift: int) -> tuple[list[dict[str, Any]], int | None] | None:
    """Words of one enhanced-LRC line as ``([{text, start_ms}], sung_end)``,
    or None if it has no word tags. Text before the first tag starts with the
    line; a final tag with no text after it is the sung end. ``shift`` moves
    the tags for a repeat of the line under another timestamp."""
    tags = list(_WORD_TAG.finditer(raw))
    if not tags:
        return None
    segs: list[tuple[str, int]] = []
    if raw[:tags[0].start()].strip():
        segs.append((raw[:tags[0].start()], start))
    for i, tag in enumerate(tags):
        after = tags[i + 1].start() if i + 1 < len(tags) else len(raw)
        segs.append((raw[tag.end():after], _stamp_ms(tag) + shift))
    sung_end = None
    if segs and not segs[-1][0].strip():
        sung_end = segs.pop()[1]
    words = [{"text": t, "start_ms": s} for t, s in segs if t.strip()]
    return words, sung_end


def parse_enhanced_lrc(lrc: str, duration_ms: int | None = None) -> list[dict[str, Any]] | None:
    """Enhanced LRC (``[mm:ss.xx]<mm:ss.xx>word <mm:ss.xx>word <mm:ss.xx>``)
    into lines like ``parse_lrc``'s plus ``words`` and, when the line ends
    with a bare tag, ``sung_end_ms``. A line whose words fail validation
    keeps its timing without words. None when no line has usable words."""
    entries = _lrc_entries(lrc)
    if not any(_WORD_TAG.search(raw) for _, _, raw in entries):
        return None
    lines = parse_lrc(lrc, duration_ms)
    found = False
    for line, (start, first, raw) in zip(lines, entries):
        tagged = _tagged_words(raw, start, start - first)
        if not tagged or not line["text"]:
            continue
        raw_words, sung_end = tagged
        limit = line["end_ms"]
        if sung_end is not None and start <= sung_end:
            limit = min(sung_end, limit)
            line["sung_end_ms"] = limit
        words = _words_for_line(raw_words, line["text"], start, limit)
        if words:
            line["words"] = words
            found = True
    return lines if found else None


# --------------------------------------------------------------------------
# Word-synced YAML (LRCLIB "lyricsfile")
# --------------------------------------------------------------------------

def parse_lyricsfile(lyricsfile: Any, duration_ms: int | None = None) -> list[dict[str, Any]] | None:
    """Lines with real word timing from an LRCLIB ``lyricsfile`` (YAML).

    Returns ``[{start_ms, end_ms, text, sung_end_ms?, words?}]`` like
    ``parse_lrc`` plus, per line, ``sung_end_ms`` (the file's end of the sung
    line) and ``words`` (``[{text, start_ms, end_ms}]``). ``end_ms`` keeps its
    meaning: the next line's start (``duration_ms`` for the last line). Gap
    lines (text "") are added for long silences. A line whose words fail
    validation keeps its timing but loses its words. Returns None (never
    raises) when the YAML is bad, oddly shaped, or no line has usable words.
    """
    if not isinstance(lyricsfile, str) or not lyricsfile.strip():
        return None
    try:
        doc = yaml.load(lyricsfile, Loader=_YAML_LOADER)  # a safe loader: see _YAML_LOADER
    except Exception:  # YAMLError, RecursionError on absurd nesting, ...
        return None
    raw_lines = doc.get("lines") if isinstance(doc, dict) else None
    if not isinstance(raw_lines, list) or not raw_lines:
        return None

    rows: list[tuple[int, str, int | None, Any]] = []  # start, text, sung end, raw words
    for raw in raw_lines:
        if not isinstance(raw, dict) or not isinstance(raw.get("text"), str):
            return None
        start = _ms(raw.get("start_ms"))
        if start is None:
            return None
        end = _ms(raw.get("end_ms"))
        rows.append((start, _squash(raw["text"]), end if end is not None and end >= start else None,
                     raw.get("words")))
    return assemble_word_lines(rows, duration_ms)


def assemble_word_lines(rows: list[tuple[int, str, int | None, Any]],
                        duration_ms: int | None = None, *,
                        require_words: bool = True,
                        extras: list[dict[str, Any] | None] | None = None) -> list[dict[str, Any]] | None:
    """Common last step of every word-timed parser (lyricsfile, TTML).

    ``rows``: ``(start_ms, text, sung_end_ms or None, raw_words)`` per sung
    line, ``raw_words`` being ``[{text, start_ms, end_ms?}]`` (see ``_words_for_line``)
    or None. Sorts them by start (stable), adds gap lines (text "") for long
    silences, gives each line ``end_ms`` = the next line's start (the song's end
    for the last), ``sung_end_ms`` and, when valid, ``words``. Optional
    ``extras`` (parallel to ``rows``) carries ``translation``, ``roman``, and
    optional ``word_romans`` (``[(text, start_ms), ...]``), plus independent
    ``singer`` and ``bg`` data. A line whose words
    fail validation keeps its timing but loses its words. None when there are
    no rows, or no line has words and ``require_words``.
    """
    if not rows:
        return None
    if extras is not None and len(extras) != len(rows):
        raise ValueError("extras must match rows length")
    paired = list(zip(rows, extras)) if extras is not None else [(r, None) for r in rows]
    paired.sort(key=lambda item: item[0][0])  # stable

    # Gap lines for long silences (and for a long outro, when the length is known).
    laid: list[tuple[tuple[int, str, int | None, Any], dict[str, Any] | None]] = []
    for i, (row, extra) in enumerate(paired):
        laid.append((row, extra))
        _, text, sung_end, _ = row
        if not text or sung_end is None:
            continue
        if i + 1 < len(paired):
            nxt_start, nxt_text = paired[i + 1][0][0], paired[i + 1][0][1]
            if nxt_text and nxt_start - sung_end >= GAP_MIN_SILENCE_MS:
                laid.append(((sung_end + GAP_HOLD_MS, "", None, None), None))
        elif duration_ms and duration_ms - sung_end >= GAP_MIN_SILENCE_MS:
            laid.append(((sung_end + GAP_HOLD_MS, "", None, None), None))

    ends = _line_ends([r[0] for r, _ in laid], duration_ms, laid[-1][0][2])
    lines: list[dict[str, Any]] = []
    for ((start, text, sung_end, raw_words), extra), end in zip(laid, ends):
        line: dict[str, Any] = {"start_ms": start, "end_ms": end, "text": text}
        if text and sung_end is not None:
            sung = min(sung_end, end)
            line["sung_end_ms"] = sung
            words = _words_for_line(raw_words, text, start, sung, source_end=sung_end)
            if words:
                line["words"] = words
        if text and extra:
            for key in ("singer", "bg"):
                if key in extra:
                    line[key] = extra[key]
            tr = extra.get("translation")
            ro = extra.get("roman")
            if isinstance(tr, str) and tr:
                line["translation"] = tr
            if isinstance(ro, str) and ro:
                line["roman"] = ro
            wro = extra.get("word_romans")
            if ("words" in line and isinstance(wro, list) and len(wro) == len(line["words"])
                    and all(isinstance(item, tuple) and len(item) == 2 and item[0]
                            and abs(item[1] - w["start_ms"]) <= 100
                            for item, w in zip(wro, line["words"]))):
                for w, (r_text, _) in zip(line["words"], wro):
                    w["roman"] = r_text
        lines.append(line)
    if require_words and not any("words" in line for line in lines):
        return None
    return lines


# --------------------------------------------------------------------------
# Cache
# --------------------------------------------------------------------------

def _cache_path(cache_dir: Path, key: str) -> Path:
    return cache_dir / (hashlib.sha1(key.encode("utf-8")).hexdigest()[:20] + ".json")


# When this process last pruned the cache (see _prune_cache), from time.time().
_last_prune = 0.0


def _prune_cache(cache_dir: Path, now: float) -> None:
    """Delete cache files and leftover temp files nobody has touched for a long
    time, at most once per CACHE_PRUNE_INTERVAL_S. Every new song adds one file,
    so an old cache would otherwise grow forever. Reading an entry counts as
    touching it (see _cache_read). Never raises."""
    global _last_prune
    if now - _last_prune < CACHE_PRUNE_INTERVAL_S:
        return
    _last_prune = now
    for suffix, max_age in (("*.json", CACHE_MAX_AGE_S), ("*.tmp", CACHE_PRUNE_INTERVAL_S)):
        try:
            found = list(cache_dir.glob(suffix))
        except OSError:
            continue
        for path in found:
            try:
                before = path.stat().st_mtime
            except OSError:
                continue  # gone already, or in use on another machine
            if now - before <= max_age:
                continue
            try:
                # Look again right before deleting: a read or a write since the
                # listing above must not cost the file.
                if path.stat().st_mtime != before:
                    continue
                path.unlink()
            except OSError:
                pass  # gone already, or in use on another machine


@dataclass(frozen=True)
class _CachedLyrics:
    result: LyricsResult
    duration_ms: int | None
    current: bool
    needs_provider_check: bool
    checked_sources: frozenset[str]
    # The cache version that wrote the entry: the legacy path reads only the
    # layout it reproduces.
    version: int
    # When lyrics were first found for this entry, and when the chain last ran
    # for it (both fall back to ``saved_at`` for entries written before these).
    found_at: float = 0.0
    word_checked_at: float = 0.0


def _timestamp(value: Any, fallback: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return fallback
    return float(value)


def _touch(path: Path, now: float) -> None:
    """Mark a cache file as read just now, so pruning keeps a song that is played
    every day while it drops one nobody has opened for months. Never raises."""
    try:
        os.utime(path, (now, now))
    except OSError:
        pass


def _cache_read(cache_dir: Path, key: str, now: float,
                duration_ms: int | None = None, *,
                check_kpoe: bool = False,
                check_netease: bool = False) -> _CachedLyrics | None:
    """Read a cache hit, marking it for refresh when its version or provider checks are
    outdated, or when a plain or instrumental answer has waited PLAIN_REFRESH_S for
    timed lyrics that a provider may have added since. A hit counts as a use for
    pruning (its mtime moves to ``now``)."""
    path = _cache_path(cache_dir, key)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        version = data.get("v")
        if (isinstance(version, bool) or not isinstance(version, int)
                or version > CACHE_VERSION or data.get("key") != key):
            return None
        current = version == CACHE_VERSION
        checked = frozenset(
            source for source in (SOURCE_KPOE, SOURCE_NETEASE)
            if current and data.get(f"{source}_checked") is True
        )
        needs_kpoe = check_kpoe and SOURCE_KPOE not in checked
        needs_netease = check_netease and SOURCE_NETEASE not in checked
        status = data["status"]
        stored_duration = _ms(data.get("duration_ms"))
        if duration_ms:
            if stored_duration and abs(stored_duration - duration_ms) > DURATION_TOLERANCE_MS:
                return None
            if current and not stored_duration:
                return None
        if status == STATUS_NOT_FOUND:
            if not current or needs_kpoe or needs_netease or now - float(data["saved_at"]) > NOT_FOUND_TTL_S:
                return None
            _touch(path, now)
            return _CachedLyrics(LyricsResult(STATUS_NOT_FOUND), stored_duration, True, False,
                                 checked, version)
        if status not in (STATUS_SYNCED, STATUS_PLAIN, STATUS_INSTRUMENTAL):
            return None
        lines = data.get("lines") or []
        plain = data.get("plain")
        source = data.get("source")
        if not isinstance(lines, list) or not (plain is None or isinstance(plain, str)):
            return None
        # A synced entry with nothing to draw (no lines, or only placeholders
        # and zero-width text) is a broken file, not an answer: look the song up
        # again instead of showing an empty screen.
        if status == STATUS_SYNCED and not _has_sung_line(lines):
            return None
        score = data.get("score")
        tlang = data.get("translation_lang")
        rlang = data.get("roman_lang")
        word_synced = data.get("word_synced") is True
        effective_source = source if isinstance(source, str) else SOURCE_LRCLIB
        needs_provider_check = (
            (needs_kpoe and effective_source != SOURCE_KPOE)
            or (needs_netease and effective_source not in (SOURCE_KPOE, "amll", SOURCE_NETEASE)
                and (not word_synced or effective_source == SOURCE_LRCLIB))
        )
        result = LyricsResult(
            status, lines, plain,
            word_synced=word_synced,
            # v1 entries predate providers: everything came from LRCLIB then.
            source=source if isinstance(source, str) else SOURCE_LRCLIB,
            score=float(score) if isinstance(score, (int, float)) else 0.0,
            translation_lang=tlang if isinstance(tlang, str) and tlang else None,
            roman_lang=rlang if isinstance(rlang, str) and rlang else None,
        )
        # Untimed text can gain timing later: look it up again once it is old,
        # and keep it if that lookup finds nothing better (see fetch_lyrics).
        aged = (status in (STATUS_PLAIN, STATUS_INSTRUMENTAL)
                and now - float(data["saved_at"]) > PLAIN_REFRESH_S)
        _touch(path, now)
        saved_at = float(data["saved_at"])
        return _CachedLyrics(result, stored_duration,
                             current and not needs_provider_check and not aged,
                             needs_provider_check, checked, version,
                             _timestamp(data.get("found_at"), saved_at),
                             _timestamp(data.get("word_checked_at"), saved_at))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        return None


def _cache_write(cache_dir: Path, key: str, result: LyricsResult, now: float,
                 duration_ms: int | None = None, *,
                 kpoe_checked: bool = False,
                 netease_checked: bool = False,
                 found_at: float | None = None) -> None:
    """Save a result, unless a synced one has nothing to draw (no lines, or only
    placeholders and zero-width text): that would be stored as an answer and read
    back as an empty screen, so it is looked up again next time. ``found_at``:
    when lyrics were first found for the entry (default ``now``)."""
    if result.status == STATUS_SYNCED and not _has_sung_line(result.lines):
        return
    payload = {"v": CACHE_VERSION, "key": key, "saved_at": now, **result.to_dict()}
    if result.status != STATUS_NOT_FOUND:
        payload["found_at"] = found_at if found_at is not None else now
        payload["word_checked_at"] = now
    if kpoe_checked:
        payload["kpoe_checked"] = True
    if netease_checked:
        payload["netease_checked"] = True
    if duration_ms:
        payload["duration_ms"] = duration_ms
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
    _prune_cache(cache_dir, now)


# --------------------------------------------------------------------------
# LRCLIB provider
# --------------------------------------------------------------------------

async def _get_json(client: httpx.AsyncClient, url: str, params: dict[str, Any]) -> Any:
    """GET and decode JSON. Returns None on 404; raises LookupFailed on any failure."""
    try:
        resp = await client.get(url, params=params, headers={"User-Agent": USER_AGENT})
    except httpx.HTTPError as exc:
        raise LookupFailed(f"{url}: {exc!r}") from exc
    if resp.status_code == 404:
        return None
    if resp.status_code != 200:
        raise LookupFailed(f"{url}: HTTP {resp.status_code}")
    try:
        return resp.json()
    except ValueError as exc:
        raise LookupFailed(f"{url}: bad JSON") from exc


# Kinds of LRCLIB record, best first.
_KIND_WORD_FILE = 4    # lyricsfile with per-word timing
_KIND_ENHANCED = 3     # syncedLyrics with inline <mm:ss.xx> word tags
_KIND_LINE = 2         # syncedLyrics, one timestamp per line
_KIND_PLAIN = 1        # plainLyrics, or instrumental


def _record_duration_ms(record: dict[str, Any]) -> int | None:
    rec_dur = record.get("duration")
    if isinstance(rec_dur, (int, float)) and not isinstance(rec_dur, bool) and rec_dur > 0:
        return int(rec_dur * 1000)
    return None


def _record_candidate(record: dict[str, Any]) -> TrackQuery:
    return TrackQuery(str(record.get("trackName") or record.get("name") or ""),
                      str(record.get("artistName") or ""), str(record.get("albumName") or ""),
                      _record_duration_ms(record))


def _has_synced(record: dict[str, Any]) -> bool:
    synced = record.get("syncedLyrics")
    return isinstance(synced, str) and bool(synced.strip())


def _optimistic_kind(record: dict[str, Any]) -> int:
    """The best kind a record could turn out to be (0: nothing usable)."""
    if record.get("hasWordSync") is True:
        return _KIND_WORD_FILE
    if _has_synced(record):
        return _KIND_ENHANCED if _WORD_TAG.search(record["syncedLyrics"]) else _KIND_LINE
    if record.get("instrumental") or record.get("plainLyrics"):
        return _KIND_PLAIN
    return 0


_LRC_TAG = re.compile(r"\[(?:\d{1,3}:)?\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]"
                      r"|<(?:\d{1,3}:)?\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>")


def _record_to_result(record: Any, duration_ms: int | None,
                      want_clean: bool = False) -> tuple[LyricsResult | None, int]:
    """One LRCLIB record as ``(result, kind)``, or ``(None, 0)`` if it holds no lyrics.

    Word-synced lyricsfile, else enhanced LRC, else line-synced, else plain. A record's
    word-synced file can be a clean edit while its LRC text is not; unless the clean
    edit is wanted, such a file is passed over for the uncensored text.
    """
    if not isinstance(record, dict):
        return None, 0
    if record.get("instrumental"):
        return LyricsResult(STATUS_INSTRUMENTAL, source=SOURCE_LRCLIB), _KIND_PLAIN
    if not duration_ms:
        duration_ms = _record_duration_ms(record)

    def usable(lines: list[dict[str, Any]] | None) -> bool:
        """The lines can be drawn: valid timing, and something sung in them.

        A timed file of placeholders ("♪") or stage directions is no synced
        answer, exactly like one of empty lines: the app would draw an empty
        screen. The record's plain text (or its next representation) is used
        instead, and only a record with neither is no lyrics at all.
        """
        if not lines:
            return False
        if not _has_sung_line(lines):
            log.info("lyrics: skipping LRCLIB record %s: nothing sung in its timed lines",
                     record.get("id"))
            return False
        if want_clean and _explicit_lines(lines):
            return False
        problem = timing_problem(lines, duration_ms)
        if problem:
            log.info("lyrics: skipping LRCLIB record %s timing: %s", record.get("id"), problem)
            return False
        return True

    def censored_only_here(lines: list[dict[str, Any]]) -> bool:
        text = "\n".join(str(ln.get("text") or "") for ln in lines)
        if want_clean or not is_censored_text(text):
            return False
        other = record.get("syncedLyrics") if _has_synced(record) else record.get("plainLyrics")
        other = _LRC_TAG.sub("", other) if isinstance(other, str) else ""
        return bool(other.strip()) and not is_censored_text(other)

    censored_words: list[dict[str, Any]] | None = None
    if record.get("hasWordSync") is True:
        lines = parse_lyricsfile(record.get("lyricsfile"), duration_ms)
        if usable(lines) and censored_only_here(lines):
            log.info("lyrics: LRCLIB record %s word file is a clean edit; using its LRC text",
                     record.get("id"))
            censored_words = lines
        elif usable(lines):
            return LyricsResult(STATUS_SYNCED, lines, None, True, SOURCE_LRCLIB), _KIND_WORD_FILE
    if _has_synced(record):
        synced = record["syncedLyrics"]
        lines = parse_enhanced_lrc(synced, duration_ms)
        if usable(lines):
            return LyricsResult(STATUS_SYNCED, lines, None, True, SOURCE_LRCLIB), _KIND_ENHANCED
        lines = parse_lrc(synced, duration_ms)
        if usable(lines):
            return LyricsResult(STATUS_SYNCED, lines, None, False, SOURCE_LRCLIB), _KIND_LINE
    if censored_words:
        # The uncensored text had no usable timing: the clean edit beats plain text or nothing.
        return LyricsResult(STATUS_SYNCED, censored_words, None, True, SOURCE_LRCLIB), _KIND_WORD_FILE
    plain = record.get("plainLyrics")
    if isinstance(plain, str) and plain.strip() and not (want_clean and _EXPLICIT_WORD.search(plain)):
        return (LyricsResult(STATUS_PLAIN, [], plain.replace("\r\n", "\n").strip(),
                             source=SOURCE_LRCLIB), _KIND_PLAIN)
    return None, 0


@dataclass(frozen=True)
class SyncCompleteness:
    """Completeness summary for a synced lyrics result (times in ms)."""
    line_count: int
    first_start_ms: int
    last_start_ms: int
    max_gap_ms: int


# A line that is only a placeholder ("♪", "...", a zero-width space pasted
# from a lyrics site) or a stage direction ("(Instrumental)", "[Guitar solo]") is
# not lyrics: it must not make a record look more complete than one that leaves
# the instrumental part empty, and it must not be what a synced file is saved
# for. A bracketed *sung* interjection ("(Oh!)", "(yeah!)") is lyrics.
_SUNG_CHAR = re.compile(r"[^\W_]")
_BRACKET_TAG_RE = re.compile(r"^\s*[\(\[]([^\)\]]*)[\)\]]\s*$")
_STAGE_WORDS = frozenset({
    "intro", "outro", "chorus", "verse", "bridge", "hook", "refrain", "interlude",
    "instrumental", "solo", "riff", "fill", "breakdown", "sample", "skit", "spoken",
    "silence", "music", "noise",
})


def _is_sung_text(text: str) -> bool:
    """True when ``text`` holds actual lyrics: some letter or digit, and not just
    a placeholder or a stage direction such as "(Instrumental)" or "[Bridge]".
    The same rule as hasLyricText in web/shared/timing.js, so the app and the
    backend agree on what counts as words to sing."""
    if not _SUNG_CHAR.search(text):
        return False
    tag = _BRACKET_TAG_RE.match(text)
    if tag is None:
        return True
    words = re.findall(r"[^\W\d_]+", tag.group(1).casefold())
    return not any(word in _STAGE_WORDS for word in words)


def _has_sung_line(lines: Iterable[Any]) -> bool:
    """True when at least one of ``lines`` has something sung in it."""
    return any(isinstance(line, dict) and _is_sung_text(str(line.get("text") or ""))
               for line in lines)


def measure_completeness(lines: Iterable[dict[str, Any]]) -> SyncCompleteness:
    """Measure completeness of synced ``lines`` from their sung line starts (pure).

    Counts non-empty (sung) lines, the first and last sung line starts (after
    ignoring a single leading or lone trailing line separated by
    ``EDGE_CREDIT_GAP_MS`` or more, such as a ``0:00 Artist - Title`` credit),
    and the longest gap between consecutive sung line starts.
    """
    starts: list[int] = []
    for line in lines:
        if not isinstance(line, dict):
            continue
        start = _ms(line.get("start_ms"))
        text = line.get("text")
        if start is not None and isinstance(text, str) and _is_sung_text(text):
            starts.append(start)
    starts.sort()
    if not starts:
        return SyncCompleteness(line_count=0, first_start_ms=0, last_start_ms=0, max_gap_ms=0)

    core = starts
    if len(core) >= 2 and core[1] - core[0] >= EDGE_CREDIT_GAP_MS:
        core = core[1:]
    if len(core) >= 2 and core[-1] - core[-2] >= EDGE_CREDIT_GAP_MS:
        core = core[:-1]

    max_gap_ms = max((b - a for a, b in zip(core, core[1:])), default=0)
    return SyncCompleteness(
        line_count=len(starts),
        first_start_ms=core[0],
        last_start_ms=core[-1],
        max_gap_ms=max_gap_ms,
    )


def timing_problem(lines: Iterable[dict[str, Any]], duration_ms: int | None) -> str | None:
    """Why one synced file's timing can't be right for the song, or None (pure).

    Looks at sung line starts only (see ``_is_sung_text``) and needs no other
    file to compare with. See TIMING_PAST_END_MS, CRAMMED_* and SPREAD_* for
    the three checks. Checks that need the song's length are skipped without it.
    """
    starts: list[int] = []
    for line in lines:
        if not isinstance(line, dict):
            continue
        start = _ms(line.get("start_ms"))
        text = line.get("text")
        if start is not None and isinstance(text, str) and _is_sung_text(text):
            starts.append(start)
    if not starts:
        return None
    if duration_ms and max(starts) > duration_ms + TIMING_PAST_END_MS:
        return "a line starts after the song ends"
    starts.sort()
    bunch = largest = 1
    for a, b in zip(starts, starts[1:]):
        bunch = bunch + 1 if b - a < CRAMMED_GAP_MS else 1
        largest = max(largest, bunch)
    if largest >= max(CRAMMED_MIN_LINES, CRAMMED_FRACTION * len(starts)):
        return "lines are crammed together"
    distinct = sorted(set(starts))
    if (duration_ms and duration_ms >= SPREAD_MIN_DURATION_MS
            and len(distinct) >= SPREAD_MIN_LINES
            and distinct[-1] - distinct[0] < min(SPREAD_MIN_FRACTION * duration_ms, SPREAD_MAX_SPAN_MS)):
        return "every line is squeezed into a small part of the song"
    return None


def _matched_offsets(a: list[tuple[str, int]], b: list[tuple[str, int]]) -> list[int]:
    """Return absolute start offsets for an in-order alignment of sung lines."""
    a_text = [text for text, _ in a]
    b_text = [text for text, _ in b]
    if a_text == b_text:
        return [abs(b_start - a_start) for (_, a_start), (_, b_start) in zip(a, b)]

    # Longest common subsequence of the remaining text at each pair of indices.
    # This lets us skip added or missing lines in O(len(a) * len(b)) time.
    lengths = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(len(a) - 1, -1, -1):
        row, below = lengths[i], lengths[i + 1]
        for j in range(len(b) - 1, -1, -1):
            if a_text[i] == b_text[j]:
                row[j] = 1 + below[j + 1]
            else:
                row[j] = max(below[j], row[j + 1])

    offsets: list[int] = []
    i = j = 0
    while i < len(a) and j < len(b):
        if a_text[i] == b_text[j]:
            offsets.append(abs(b[j][1] - a[i][1]))
            i += 1
            j += 1
        elif lengths[i + 1][j] >= lengths[i][j + 1]:
            i += 1
        else:
            j += 1
    return offsets


def _sung_key(result: LyricsResult) -> tuple[tuple[str, int], ...]:
    """A synced result's sung lines as (normalized text, start): equal for
    copies of the same upload."""
    return tuple((_normalize(line["text"]), line["start_ms"]) for line in result.lines
                 if _is_sung_text(line["text"]))


def _timing_outliers(results: list[LyricsResult]) -> set[int]:
    """Return indices of candidates whose line starts disagree with two agreeing peers."""
    lines = [
        [(_normalize(line["text"]), line["start_ms"]) for line in result.lines
         if _is_sung_text(line["text"])]
        for result in results
    ]
    # LRCLIB often holds the same upload several times (single, album,
    # compilation). Identical timings are one witness, not several: they must
    # never count as two peers agreeing with each other.
    group_of: dict[tuple[tuple[str, int], ...], int] = {}
    groups = [group_of.setdefault(tuple(sung), len(group_of)) for sung in lines]
    agrees: list[set[int]] = [set() for _ in lines]
    disagrees: list[set[int]] = [set() for _ in lines]
    for i, j in combinations(range(len(lines)), 2):
        if groups[i] == groups[j]:
            continue
        offsets = _matched_offsets(lines[i], lines[j])
        if not offsets:
            continue
        covers_i = len(offsets) >= TIMING_MIN_MATCH_FRACTION * len(lines[i])
        covers_j = len(offsets) >= TIMING_MIN_MATCH_FRACTION * len(lines[j])
        offsets.sort()
        offset = offsets[math.ceil(TIMING_OFFSET_PERCENTILE * len(offsets)) - 1]
        if offset < TIMING_AGREEMENT_MS and covers_i and covers_j:
            agrees[i].add(j)
            agrees[j].add(i)
        elif offset > TIMING_OUTLIER_MS:
            if covers_i:
                disagrees[i].add(j)
            if covers_j:
                disagrees[j].add(i)
    return {
        i for i, peers in enumerate(disagrees)
        if any(groups[k] != groups[j] for j in peers for k in agrees[j] & peers)
    }


# Masked words ("f***", "s**t", "n****", "****") and bracketed bleeps.
_MASKED_WORD = re.compile(
    r"(?<!\*)\b[^\W\d_]{1,2}\*+[^\W\d_]*|\*{3,}|[\(\[]\s*(?:censored|bleep(?:ed)?|beep)\s*[\)\]]", re.IGNORECASE)
_CLEAN_MARK = re.compile(
    # "Song (Clean)", "Song [Clean Version]", "Song (Clean Album)".
    r"[\(\[](?:[^\)\]]*?)\bclean\b(?:\s+(?:version|edit|edition|album|mix|single)\b)*\s*[\)\]]"
    # "Song - Clean", "Song - Clean Version", "Song - 2011 Clean Edit": after a
    # dash only the clean edit itself counts, so an ordinary subtitle such as
    # "Song - Keep It Clean" or "Song - Clean Slate" is not an edition note.
    r"|\s[-–—]\s(?:\d{4}\s+)?clean(?:\s+(?:version|edit|edition|album|mix|single)\b)*\s*$"
    # "Clean Version" on its own, as the album "… Clean Edition" writes it.
    r"|\bclean\s+(?:version|edit|edition|album|mix|single)\b",
    re.IGNORECASE)


# A word cut to its first letter and a dash ("b-", "n—"), another way clean transcriptions mask
# words. One could be a singer breaking off, so it takes two; "I-", "a-" and "o-" never count.
_DASH_MASK = re.compile(r"(?<![\w'*\-‐‑–—―])([^\W\d_])[\-‐‑–—―]+(?=\s|[,.!?;:)\]\"'’”]|$)(?=\W*(\w?))",
                        re.MULTILINE)
_DASH_MASK_MIN = 2


def is_censored_text(text: str) -> bool:
    """True when lyrics text has masked words, as clean-edit transcriptions do."""
    text = text or ""
    if _MASKED_WORD.search(text):
        return True
    # A stutter ("w- w- what", "d- don't") runs into a word that starts with the same letter.
    dashed = [m.group(1) for m in _DASH_MASK.finditer(text)
              if m.group(1).lower() not in "iao" and m.group(2).lower() != m.group(1).lower()]
    return len(dashed) >= _DASH_MASK_MIN


def _result_text(result: LyricsResult) -> str:
    if result.status == STATUS_PLAIN:
        return result.plain or ""
    return "\n".join(str(line.get("text") or "") for line in result.lines)


def _clean_edition(title: str, album: str) -> bool:
    """The metadata marks the clean edit of a song, in its title or its album."""
    return bool(_CLEAN_MARK.search(title or "") or _CLEAN_MARK.search(album or ""))


def wants_clean(wanted: TrackQuery) -> bool:
    """The playing track is marked as the clean edit (title or album).

    Only a real edition note counts: a song called "Clean" or an album called
    "Clean" plays the ordinary file.
    """
    return _clean_edition(wanted.title, wanted.album)


_EXPLICIT_MARK = re.compile(
    r"[(\[]explicit(?: (?:version|edit|edition|album|mix))?[)\]]|"
    r"\s[-–—]\s+explicit(?: version)?$", re.IGNORECASE)


def _marked_explicit(query: TrackQuery) -> bool:
    return bool(_EXPLICIT_MARK.search(query.title) or _EXPLICIT_MARK.search(query.album))


# A clean release can use substitutions instead of bleeps, and a partly
# masked file can still be explicit. Only use strong evidence to rule out a
# file, and only when the player actually asks for the clean edition.
_EXPLICIT_WORD = re.compile(
    r"\b(?:(?:mother)?fuck(?:s|ed|er|ers|in|ing)?|(?:bull)?shit|bitch(?:es)?|nigg(?:a|er)s?)\b",
    re.IGNORECASE)


def _explicit_lines(lines: Iterable[dict[str, Any]]) -> bool:
    for line in lines:
        if not isinstance(line, dict):
            continue
        bg = line.get("bg")
        if (_EXPLICIT_WORD.search(str(line.get("text") or ""))
                or isinstance(bg, dict) and _EXPLICIT_WORD.search(str(bg.get("text") or ""))):
            return True
    return False


def _fits_edition(result: LyricsResult, want_clean: bool) -> bool:
    if want_clean:
        return not (_explicit_lines(result.lines) or _EXPLICIT_WORD.search(result.plain or ""))
    return not is_censored_text(_result_text(result))


def _edition_conflict(result: LyricsResult, query: TrackQuery) -> bool:
    """For an unmarked release a masked file is still a last resort."""
    clean = wants_clean(query)
    return (clean or _marked_explicit(query)) and not _fits_edition(result, clean)


def _chain_rank(result: LyricsResult | None, want_clean: bool) -> tuple[int, bool]:
    """Rank across providers: sync quality first, then (at equal quality) text that
    fits the playing edition, so an explicit track isn't shown bleeped lyrics when
    another source has the real words."""
    if result is None:
        return (0, False)
    return (result_rank(result), _fits_edition(result, want_clean))


_UPGRADE_TAG = re.compile(
    r"\s*[(\[](?:feat(?:uring)?\.? [^)\]]+|ft\.? [^)\]]+|clean|explicit|"
    r"(?:\d{4} )?remaster(?:ed)?(?: \d{4})?)[)\]]", re.IGNORECASE)


def _upgrade_key(title: str) -> str:
    """A narrower equivalence than clean_title when we already have lyrics.
    A radio edit, named mix or live take must keep its identifying words."""
    return _key_text(_fold(_UPGRADE_TAG.sub("", title)))


def _same_recording_for_upgrade(query: TrackQuery, candidate: TrackQuery) -> bool:
    return bool(query.artist and query.duration_ms
                and _upgrade_key(query.title) == _upgrade_key(candidate.title)
                and _key_text(_fold(query.artist)) == _key_text(_fold(candidate.artist)))


def _pick_best(records: Iterable[Any], wanted: TrackQuery) -> tuple[LyricsResult | None, int]:
    """Best record as ``(result, kind)`` among those scoring >= MATCH_THRESHOLD.

    Only LRCLIB candidates come through here, so the strict title rule applies
    without a duration (``score_candidate(..., strict_title=True)``). Among
    files that fit the edition, prefer better timing, then evidence of a
    requested explicit cut, match score and original order. Skip clear timing
    or completeness outliers (much later first line, much earlier last line or
    much larger gap than the other same-duration matching synced candidates)
    when another synced candidate remains.
    """
    candidates: list[tuple[int, float, int, dict[str, Any], LyricsResult]] = []
    for i, rec in enumerate(_dedupe_records(records)):
        if not isinstance(rec, dict):
            continue
        if not _optimistic_kind(rec):
            continue
        score = score_candidate(wanted, _record_candidate(rec), strict_title=True)
        if score < MATCH_THRESHOLD:
            continue
        result, kind = _record_to_result(rec, wanted.duration_ms, wants_clean(wanted))
        if result is None:
            continue
        result.score = score
        candidates.append((kind, score, i, rec, result))

    if not candidates:
        return None, 0

    # Clean and explicit edits get their own lyrics files. Prefer the files
    # that fit the playing edition; if none does, keep what exists.
    censored = [is_censored_text(_result_text(c[4])) for c in candidates]
    want_clean = wants_clean(wanted)
    fitting = [c for c, cen in zip(candidates, censored) if cen == want_clean]
    if fitting and len(fitting) < len(candidates):
        candidates = fitting

    # The same substituted text can be filed under both album labels.
    # Prefer positive evidence of the requested cut at equal timing quality.
    explicit = not want_clean and _marked_explicit(wanted)

    def preference(candidate):
        kind, score, order, record, result = candidate
        uncut = (explicit and _explicit_lines(result.lines)
                 and _same_recording_for_upgrade(wanted, _record_candidate(record)))
        return kind, uncut, score, -order

    synced = [c for c in candidates if c[4].status == STATUS_SYNCED]
    if len(synced) <= 1:
        best = max(candidates, key=preference)
        return best[4], best[0]

    # When wanted.duration_ms is unknown, only compare synced candidates if
    # every synced candidate agrees with the top-scoring candidate's duration
    # within DURATION_TOLERANCE_MS; otherwise skip it so a longer edition
    # (e.g. Extended Mix) cannot make the studio cut look short.
    if wanted.duration_ms:
        pool = synced
    else:
        top = max(synced, key=lambda c: (c[1], c[0], -c[2]))
        top_dur = _record_duration_ms(top[3])
        if top_dur is not None and all(
            (dur := _record_duration_ms(c[3])) is not None
            and abs(dur - top_dur) <= DURATION_TOLERANCE_MS
            for c in synced
        ):
            pool = synced
        else:
            pool = []

    outlier_orders: set[int] = set()
    if len(pool) >= 2:
        # Copies of the same upload (LRCLIB lists one file under many albums)
        # are one witness: otherwise many copies of a flawed file outvote a
        # single good one. Each item is compared with one copy per other upload.
        measured = [(*c, measure_completeness(c[4].lines)) for c in pool]
        uploads = [_sung_key(c[4]) for c in pool]
        witness: dict[tuple[tuple[str, int], ...], SyncCompleteness] = {}
        for key, m in zip(uploads, measured):
            witness.setdefault(key, m[5])
        for idx, item in enumerate(measured):
            comp = item[5]
            others = [w for key, w in witness.items() if key != uploads[idx]]
            if not others:
                continue
            gap_outlier = (
                comp.max_gap_ms - statistics.median(o.max_gap_ms for o in others)
            ) > GAP_OUTLIER_MS
            late_outlier = (
                comp.first_start_ms - statistics.median(o.first_start_ms for o in others)
            ) > LATE_START_OUTLIER_MS
            early_end_outlier = (
                statistics.median(o.last_start_ms for o in others) - comp.last_start_ms
            ) > EARLY_END_OUTLIER_MS
            if gap_outlier or late_outlier or early_end_outlier:
                outlier_orders.add(item[2])

    if len(pool) >= 3:
        outlier_orders.update(pool[i][2] for i in _timing_outliers([c[4] for c in pool]))

    if len(outlier_orders) < len(pool):
        candidates = [c for c in candidates if c[2] not in outlier_orders]
    best = max(candidates, key=preference)
    return best[4], best[0]


def _dedupe_records(records: Iterable[Any]) -> list[dict[str, Any]]:
    """Keep the first occurrence of identical LRCLIB records so /api/get and
    /api/search overlapping on the same entry don't skew consensus medians."""
    seen: set[tuple[Any, ...]] = set()
    out: list[dict[str, Any]] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        key = (
            rec.get("id"),
            rec.get("trackName") or rec.get("name"),
            rec.get("artistName"),
            rec.get("duration"),
            rec.get("hasWordSync"),
            rec.get("lyricsfile"),
            rec.get("syncedLyrics"),
            rec.get("plainLyrics"),
        )
        if key in seen:
            continue
        seen.add(key)
        out.append(rec)
    return out


class LrclibProvider:
    """LRCLIB (lrclib.net): /api/get, then /api/search, for the title as given
    and, if that finds nothing, with noise like "(feat. X)" removed.

    If /api/get finds the song (other than instrumental), /api/search is checked
    once for a matching record with better or more complete timing before
    settling.
    """
    name = SOURCE_LRCLIB

    def __init__(self, base_url: str = LRCLIB_URL) -> None:
        self.base_url = base_url

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        titles = [query.title]
        cleaned = clean_title(query.title)
        if cleaned != query.title:
            titles.append(cleaned)
        had_error = False
        for title in titles:
            try:
                result = await self._fetch_title(query, title, client)
            except LookupFailed as exc:
                log.warning("lyrics lookup failed: %s", exc)
                had_error = True
                continue
            if result:
                return result
        if had_error:
            raise LookupFailed("lrclib: no answer for any spelling of the title")
        return None

    async def _fetch_title(self, query: TrackQuery, title: str,
                           client: httpx.AsyncClient) -> LyricsResult | None:
        params: dict[str, Any] = {"track_name": title, "artist_name": query.artist}
        if query.album:
            params["album_name"] = query.album
        if query.duration_ms:
            params["duration"] = round(query.duration_ms / 1000)
        record = await _get_json(client, f"{self.base_url}/get", params)
        found, found_kind = _pick_best([record], query)
        if found and found.status == STATUS_INSTRUMENTAL:
            return found
        if found:
            # An answer is in hand before the optional search below. Tell the
            # chain, so a search that runs out of the lookup's time still leaves
            # this one usable (see fetch_lyrics).
            _obtained.set(replace(found, complete=found_kind == _KIND_WORD_FILE))

        searches: list[dict[str, Any]] = [{"track_name": title, "artist_name": query.artist}]
        if not found:
            searches.append({"q": f"{query.artist} {title}".strip()})
        for search_params in searches:
            try:
                hits = await _get_json(client, f"{self.base_url}/search", search_params)
            except LookupFailed:
                if not found:
                    raise
                log.warning("lyrics search failed; using /api/get's result")
                # A word-synced answer was final before the completeness check
                # existed: keep caching it. Anything else is retried later.
                found.complete = found_kind == _KIND_WORD_FILE
                return found
            pool = ([record] if found else []) + (hits if isinstance(hits, list) else [])
            # Comparing many candidates line by line can take a moment: keep it
            # off the event loop so playback updates don't stall at a song change.
            best, _ = await asyncio.to_thread(_pick_best, pool, query)
            if best:
                cleaned = clean_title(title)
                if (not best.word_synced and best.status in (STATUS_SYNCED, STATUS_PLAIN)
                        and query.duration_ms and query.artist and title != cleaned
                        and _upgrade_key(title) == _upgrade_key(cleaned)):
                    return await self._upgrade(query, cleaned, best, pool, client)
                return best
        return found

    async def _upgrade(self, query: TrackQuery, title: str, best: LyricsResult,
                       pool: list[Any], client: httpx.AsyncClient) -> LyricsResult:
        """One search without guest/edition tags. Keep the exact result unless
        the same recording has better timing, including the usual peer checks."""
        _obtained.set(replace(best, complete=False))
        try:
            hits = await _get_json(client, f"{self.base_url}/search",
                                   {"track_name": title, "artist_name": query.artist})
        except LookupFailed:
            return replace(best, complete=False)
        if not isinstance(hits, list):
            return best
        extra = [rec for rec in hits if isinstance(rec, dict)
                 and _same_recording_for_upgrade(query, _record_candidate(rec))]
        if extra:
            upgraded, _ = await asyncio.to_thread(_pick_best, pool + extra, query)
            if upgraded and _fits_edition(upgraded, wants_clean(query)):
                if result_rank(upgraded) > result_rank(best):
                    return upgraded
                if (_marked_explicit(query) and result_rank(upgraded) == result_rank(best)
                        and _explicit_lines(upgraded.lines) and not _explicit_lines(best.lines)):
                    return upgraded
        return best


SOURCES_ENV = "AFTERGLOW_LYRICS_SOURCES"
_DEFAULT_ORDER = ("amll", "lrclib")
_known: dict[str, LyricsProvider] = {}


def _known_providers() -> dict[str, LyricsProvider]:
    """The provider objects, built once (the AMLL one keeps its index in memory).
    Built on first use: lyrics_amll imports this module."""
    if not _known:
        from .lyrics_amll import AmllProvider
        from .lyrics_kpoe import KpoeProvider
        from .lyrics_netease import NeteaseProvider
        _known["amll"] = AmllProvider()
        _known["lrclib"] = LrclibProvider()
        _known[SOURCE_KPOE] = KpoeProvider()
        _known[SOURCE_NETEASE] = NeteaseProvider()
    return _known


def default_providers(sources: str | None = None, *,
                      lyrics_kpoe: bool = False,
                      lyrics_netease: bool = False) -> tuple[LyricsProvider, ...]:
    """The default chain: AMLL, then LRCLIB, preceded by NetEase and then KPoe when enabled (KPoe, NetEase, AMLL, LRCLIB).

    ``sources`` (default: the ``AFTERGLOW_LYRICS_SOURCES`` environment
    variable) is a comma list of provider names in the order to try, e.g.
    ``"lrclib"`` to turn AMLL off. Unknown names are ignored; if nothing valid
    is left the full default chain is used. The settings control KPoe and NetEase independently.
    """
    if sources is None:
        sources = os.environ.get(SOURCES_ENV, "")
    known = _known_providers()
    names: list[str] = []
    for raw in sources.split(","):
        name = raw.strip().lower()
        if not name or name in (SOURCE_KPOE, SOURCE_NETEASE):
            continue
        if name not in known:
            log.warning("%s: unknown lyrics source %r ignored", SOURCES_ENV, name)
        elif name not in names:
            names.append(name)
    order = list(names or _DEFAULT_ORDER)
    if lyrics_netease:
        order.insert(0, SOURCE_NETEASE)
    if lyrics_kpoe:
        order.insert(0, SOURCE_KPOE)
    return tuple(known[n] for n in order)


def __getattr__(name: str) -> Any:
    # DEFAULT_PROVIDERS = (AmllProvider(), LrclibProvider()), built lazily (see _known_providers).
    if name == "DEFAULT_PROVIDERS":
        known = _known_providers()
        return tuple(known[n] for n in _DEFAULT_ORDER)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


# --------------------------------------------------------------------------
# Lines at the edges that are not lyrics
# --------------------------------------------------------------------------

# Providers hand out more than lyrics as if it were sung lines: songwriter and
# production credits ("Writers：Alice Made-Up/Bob Example", "Producer: Carol",
# "作词 : Dee"), sample citations, service notices ("网易云音乐"), copyright
# lines and the "Artist - Title" line some files start with. They are dropped
# only among the first and the last CREDIT_EDGE_LINES lines of text: the middle
# of a song is never touched, and a result left without a single line of text is
# kept as it was (NetEase's "纯音乐，请欣赏" placeholder for an instrumental still
# shows something).
CREDIT_EDGE_LINES = 10

# The text before the colon of a credit line, in lower case. A plural (an added
# "s") passes too, as does a label after " " or "/" ("Composer/Arranger:").
_CREDIT_LABELS = (
    "作词", "作曲", "编曲", "制作", "制作人", "混音", "母带", "和声", "吉他", "贝斯",
    "鼓", "监制", "录音", "统筹", "出品", "演唱", "原唱", "词", "曲", "发行", "企划",
    "和音", "配唱", "弦乐", "键盘", "录音室", "混音师", "母带工程师", "出品人", "版权",
    "人声", "伴唱", "说唱", "合声", "乐器", "采样", "音效", "后期", "封面", "设计",
    "lyricist", "composer", "arranger", "producer", "writer", "songwriter",
    "written by", "lyrics by", "music by", "arranged by", "produced by",
    "mixed by", "mastered by", "recorded by", "executive producer",
    "additional production", "lyrics", "music", "vocals", "engineer",
    "mixing engineer", "mastering engineer", "recording engineer",
    "programming", "publisher", "label", "sample", "interpolates",
    "interpolation", "contains samples of", "contains elements of",
    "a&r", "vocal producer", "vocal arrangement", "background vocals",
    "backing vocals", "guitar", "bass", "drums", "keys", "keyboards", "piano",
    "strings", "synth", "saxophone", "trumpet", "horns", "mixing", "mastering",
    "recording", "studio", "assistant engineer", "artwork", "cover art",
    "mix", "mix engineer", "mix assistant", "assistant", "vocal", "vocal engineer",
    "vocal editor", "vocal editing", "additional vocals", "recording engineer",
)

# A Chinese label is often two known parts run together with no space
# ("混音助理", "混音工程师", "人声录音师"). A head of only Chinese characters, at most
# _CJK_HEAD_MAX long, counts when it starts with a known label of two or more
# characters or ends with a role word.
_CJK_HEAD_MAX = 8
_CJK_ROLE_ENDINGS = ("师", "助理", "编辑", "监制", "制作", "统筹", "设计", "总监", "编写", "录制")
_CJK_HEAD = re.compile(r"^[一-鿿]+$")

# Korean publisher credits are uppercase only: "op:" or "sp:" stays a lyric.
_CREDIT_LABELS_UPPER = ("OP", "SP")

# Service and notice lines, matched as case-insensitive substrings anywhere in
# the edge windows.
_SERVICE_MARKERS = (
    "纯音乐，请欣赏", "纯音乐,请欣赏", "此歌曲为没有填词的纯音乐", "未经许可，不得翻唱",
    "未经著作权人", "享有本翻译作品的著作权", "网易云音乐", "QQ音乐", "酷狗",
    "lyrics provided by", "lyrics powered by", "lrc by", "lrc maker",
    "歌词贡献者", "翻译贡献者",
)

# "© 2020 Loom Records", "℗ 2020 Loom Records", "(c) 2020 Loom Records", "Copyright 2020".
_COPYRIGHT_LINE = re.compile(
    r"^\s*(?:[\u00a9\u2117]\s*\S|\([cp]\)\s*\S|copyright\b)", re.IGNORECASE
)

# A sample or interpolation citation: a year in round brackets (ASCII or
# fullwidth), then a dash and the name it comes from, as in
# "Old Made-Up Song (1968) - Alice Example" or "Title（1970）—Bob Example".
_SAMPLE_CITATION = re.compile(
    r"[（(]\s*(?:19|20)\d{2}\s*[)）]\s*[-–—―－]\s*\S"
)


def _is_credit_line(text: str) -> bool:
    """True when ``text`` is a credit line, not something sung (pure).

    Needs a colon (":" or fullwidth "：") and a known label before it, singular
    or plural, optionally followed by " " or "/". A sung line such as
    "Baby: don't go" has no known label, and a line without a colon is never a
    credit.
    """
    if ":" not in text and "：" not in text:
        return False
    raw_head = re.split(r"[:：]", text, maxsplit=1)[0].strip()
    if any(raw_head.startswith(form) and (len(raw_head) == len(form) or raw_head[len(form)] in " /")
           for form in _CREDIT_LABELS_UPPER):
        return True
    if _CJK_HEAD.match(raw_head) and len(raw_head) <= _CJK_HEAD_MAX:
        if raw_head.endswith(_CJK_ROLE_ENDINGS) or any(
                raw_head.startswith(label) for label in _CREDIT_LABELS
                if len(label) >= 2 and _CJK_HEAD.match(label)):
            return True
    head = raw_head.casefold()
    return any(head.startswith(form) and (len(head) == len(form) or head[len(form)] in " /")
               for label in _CREDIT_LABELS for form in (label + "s", label))


def _is_service_line(text: str) -> bool:
    """True when ``text`` is a service notice, not lyrics (pure)."""
    folded = text.casefold()
    return any(marker.casefold() in folded for marker in _SERVICE_MARKERS)


def _is_copyright_line(text: str) -> bool:
    """True when ``text`` is a copyright line ("© 2020 Loom Records") (pure)."""
    return bool(_COPYRIGHT_LINE.match(text))


def _is_sample_citation(text: str) -> bool:
    """True when ``text`` cites a sample or interpolation: a year, a dash, a name (pure)."""
    return bool(_SAMPLE_CITATION.search(text))


def _squash_spaces(text: str) -> str:
    """``text`` in lower case without any whitespace, to compare names (pure)."""
    return "".join(text.casefold().split())


def _is_title_line(text: str, query: TrackQuery) -> bool:
    """True when ``text`` is just the song's own artist and title around a dash (pure).

    Either order, ignoring case and spacing: "Made Up Band - Paper Lanterns" and
    "paper lanterns–made up band" both pass for that query. A line with only the
    title is never one: the first sung line may well be the title.
    """
    line = _squash_spaces(text)
    artist = _squash_spaces(query.artist or "")
    title = _squash_spaces(query.title or "")
    if not line or not artist or not title:
        return False
    return any(line in (artist + dash + title, title + dash + artist)
               for dash in ("-", "–", "—"))


def _text_positions(texts: Iterable[Any]) -> list[int]:
    """The indices of ``texts`` that hold text."""
    return [idx for idx, text in enumerate(texts) if isinstance(text, str) and text.strip()]


def _is_notice_line(text: str, query: TrackQuery, first: bool) -> bool:
    """A service notice, a copyright line, or the first line's own "Artist - Title" (pure)."""
    return (_is_service_line(text) or _is_copyright_line(text)
            or (first and _is_title_line(text, query)))


def _edge_drops(texts: list[Any], query: TrackQuery) -> set[int]:
    """Indices of the non-lyric lines among the first and last CREDIT_EDGE_LINES texts (pure).

    Covered: credit lines, service notices, copyright lines and the song's own
    "Artist - Title" line as the very first text. A credit line that cites
    samples goes on without a label for as long as the following lines look
    like citations ("Title (1970) - Someone"); a citation with no credit line
    before it is left alone, as it may be sung. Section headers ("[Chorus]",
    "(Instrumental)") are never touched here.
    """
    positions = _text_positions(texts)
    first = positions[0] if positions else -1
    drop: set[int] = set()
    # Each window reaches further while the block of credits at its edge goes on,
    # so a long credit block (a dozen roles) is dropped whole.
    for order in (positions, positions[::-1]):
        after_credit = False
        all_dropped = True  # every line so far in this direction was dropped
        for count, idx in enumerate(order):
            text = texts[idx]
            credit = _is_credit_line(text)
            if count >= CREDIT_EDGE_LINES and not (all_dropped and credit):
                break
            all_dropped = all_dropped and (credit or (after_credit and _is_sample_citation(text))
                                           or _is_notice_line(text, query, idx == first))
            if credit:
                drop.add(idx)
                after_credit = True
            elif after_credit and _is_sample_citation(text):
                drop.add(idx)
            elif _is_notice_line(text, query, idx == first):
                drop.add(idx)
                after_credit = False
            else:
                after_credit = False
    return drop


def _line_texts(lines: Iterable[Any]) -> list[Any]:
    return [line.get("text") if isinstance(line, dict) else None for line in lines]


def _without_non_lyrics(result: LyricsResult | None, query: TrackQuery) -> LyricsResult | None:
    """``result`` with the non-lyric lines at both of its edges dropped (pure).

    A synced result loses them among the first and last ``CREDIT_EDGE_LINES``
    lines that have text, a plain text among the first and last
    ``CREDIT_EDGE_LINES`` non-empty lines (see ``_edge_drops`` for what counts).
    The lines that stay keep their timing, ``words`` and ``sung_end_ms``, and the
    line before a dropped one keeps its ``end_ms`` (the line is simply gone). A
    result with no line of text left is returned unchanged, so a file of credits
    only, or NetEase's "pure music" placeholder, still shows something.
    """
    if result is None:
        return None
    if result.status == STATUS_SYNCED:
        drop = _edge_drops(_line_texts(result.lines), query)
        if not drop:
            return result
        lines = [line for idx, line in enumerate(result.lines) if idx not in drop]
        if not _text_positions(_line_texts(lines)):
            return result
        return replace(result, lines=lines)
    if result.status == STATUS_PLAIN and isinstance(result.plain, str):
        raw = result.plain.split("\n")
        drop = _edge_drops(raw, query)
        if not drop:
            return result
        kept = [line for idx, line in enumerate(raw) if idx not in drop]
        if not _text_positions(kept):
            return result
        return replace(result, plain="\n".join(kept).strip())
    return result


# --------------------------------------------------------------------------
# Chain runner
# --------------------------------------------------------------------------

async def _run_chain(chain: Iterable[LyricsProvider], query: TrackQuery,
                     client: httpx.AsyncClient | None,
                     checked: set[str]) -> tuple[LyricsResult | None, bool]:
    """Ask the providers in order: ``(best result, whether any request failed or ran
    out of time)``. ``checked`` gains each provider that answered completely."""
    want_clean = wants_clean(query)
    own_client = client is None
    http = client or httpx.AsyncClient(timeout=httpx.Timeout(REQUEST_TIMEOUT_S), verify=shared_ssl_context())
    had_error = False
    result: LyricsResult | None = None
    # Each provider has its own request timeouts, which can add up to a long
    # "loading": stop asking once the whole lookup has taken CHAIN_DEADLINE_S,
    # and keep whatever was found by then.
    deadline = time.monotonic() + CHAIN_DEADLINE_S
    try:
        for provider in chain:
            name = getattr(provider, "name", "?")
            remaining = deadline - time.monotonic()
            if remaining <= CHAIN_MIN_S:
                log.warning("lyrics: %s not asked: the lookup took its %ss", name,
                            CHAIN_DEADLINE_S)
                had_error = True
                break
            found: LyricsResult | None = None
            try:
                _obtained.set(None)  # a fresh slot for this provider's answer
                async with asyncio.timeout(remaining):
                    found = await provider.fetch(query, http)
            except TimeoutError:
                # The lookup's own limit, or a provider that let its timeout out.
                # Whatever it found before the part that ran out is still an
                # answer: a /api/get hit, with the optional search unfinished.
                found = _obtained.get()
                log.warning("lyrics provider %s ran out of the lookup's time", name)
                had_error = True
                if found is None:
                    continue
            except LookupFailed as exc:
                log.warning("lyrics provider %s failed: %s", name, exc)
                had_error = True
                continue
            except Exception:  # a broken provider must not break the chain
                log.exception("lyrics provider %s crashed", name)
                had_error = True
                continue
            found = _without_non_lyrics(found, query)
            if found is None or found.complete:
                checked.add(provider.name)
            else:
                had_error = True
            if found is not None and _edition_conflict(found, query):
                continue
            if found is not None and _chain_rank(found, want_clean) > _chain_rank(result, want_clean):
                result = found
            if result is not None and result.word_synced and _fits_edition(result, want_clean):
                break  # nothing ranks higher
    finally:
        if own_client:
            try:
                await http.aclose()
            except Exception:
                pass
    return result, had_error


def word_recheck_due(found_at: float, checked_at: float, now: float) -> bool:
    """Whether line-synced lyrics are due another look for word timing."""
    interval = (WORD_RECHECK_NEW_S if now - found_at < WORD_RECHECK_NEW_FOR_S
                else WORD_RECHECK_OLD_S)
    return now - checked_at >= interval


async def recheck_word_sync(title: str, artist: str, album: str = "",
                            duration_ms: int | None = None, *,
                            cache_dir: Path | str | None = None,
                            client: httpx.AsyncClient | None = None,
                            providers: Iterable[LyricsProvider] | None = None,
                            lang: str | None = None,
                            lyrics_kpoe: bool = False,
                            lyrics_netease: bool = False,
                            now: float | None = None) -> LyricsResult | None:
    """Word-synced lyrics for a song whose cached lyrics are only line-synced, or None.

    Meant to run in the background after ``fetch_lyrics`` answered with
    line-synced lyrics. Makes no request unless the song's cache entry is
    current, line-synced and due (``word_recheck_due``). Then the chain runs
    again: a word-synced find that fits the playing edition replaces the
    cached lyrics and is returned; anything else leaves them and only records
    the check (unless a request failed, so the next play tries again).
    Never raises for network or data problems.
    """
    title = (title or "").strip()
    artist = (artist or "").strip()
    album = (album or "").strip()
    duration_ms = int(duration_ms) if duration_ms and duration_ms > 0 else None
    if not title:
        return None
    directory = Path(cache_dir) if cache_dir is not None else default_cache_dir()
    key = cache_key(title, artist, album, with_edition=True)
    now = time.time() if now is None else now
    chain = default_providers(lyrics_kpoe=lyrics_kpoe, lyrics_netease=lyrics_netease) if providers is None else tuple(providers)
    check_kpoe = lyrics_kpoe and any(provider.name == SOURCE_KPOE for provider in chain)
    check_netease = lyrics_netease and any(provider.name == SOURCE_NETEASE for provider in chain)
    cached = _cache_read(directory, key, now, duration_ms,
                         check_kpoe=check_kpoe, check_netease=check_netease)
    if (cached is None or not cached.current or cached.result.status != STATUS_SYNCED
            or cached.result.word_synced
            or not word_recheck_due(cached.found_at, cached.word_checked_at, now)):
        return None

    query = TrackQuery(title, artist, album, duration_ms, lang=lang)
    checked = set(cached.checked_sources)
    result, had_error = await _run_chain(chain, query, client, checked)
    kpoe_checked = SOURCE_KPOE in checked
    netease_checked = SOURCE_NETEASE in checked
    if (result is not None and result.status == STATUS_SYNCED and result.word_synced
            and _fits_edition(result, wants_clean(query))):
        if result.complete:
            _cache_write(directory, key, result, now, duration_ms, kpoe_checked=kpoe_checked,
                         netease_checked=netease_checked, found_at=cached.found_at)
        log.info("lyrics recheck: word timing found (%s)", result.source)
        return result
    if not had_error:
        _cache_write(directory, key, cached.result, now, cached.duration_ms or duration_ms,
                     kpoe_checked=kpoe_checked, netease_checked=netease_checked,
                     found_at=cached.found_at)
    return None


async def fetch_lyrics(title: str, artist: str, album: str = "",
                       duration_ms: int | None = None, *,
                       cache_dir: Path | str | None = None,
                       client: httpx.AsyncClient | None = None,
                       refresh: bool = False,
                       providers: Iterable[LyricsProvider] | None = None,
                       lang: str | None = None,
                       lyrics_kpoe: bool = False,
                       lyrics_netease: bool = False) -> LyricsResult:
    """Look up lyrics for a song. Never raises for network or data problems.

    ``cache_dir`` overrides the cache location (default
    ``%LOCALAPPDATA%\\Afterglow\\cache\\lyrics``). ``client`` lets callers (and
    tests) supply their own ``httpx.AsyncClient``. ``refresh`` skips reading
    the cache (the result is still saved), e.g. to retry once the player has
    corrected a placeholder duration. ``providers`` overrides the chain
    (default: ``default_providers()``, AMLL then LRCLIB, or what the
    ``AFTERGLOW_LYRICS_SOURCES`` environment variable names).

    A cache entry written by an older cache version (before word sync, or
    before the AMLL provider) is looked up again once; if that lookup fails the
    old entry is still used, but what no longer fits today's rules is neither
    shown nor saved (a synced file with nothing to draw is a miss, and a clean
    file is not promoted to the explicit edition's entry). An entry filed under
    the older key layout (before the album and the clean edit had fields of
    their own, see ``_legacy_cache_key``) is read too, and saved under the
    current key. A plain or instrumental find is looked up again after
    PLAIN_REFRESH_S, likewise. When an album is known, only entries for that
    album are used, and the clean edit of a song keeps its own entry next to the
    explicit one. The whole lookup stops asking providers after CHAIN_DEADLINE_S,
    and keeps what a provider had found before it ran out.
    """
    title = (title or "").strip()
    artist = (artist or "").strip()
    album = (album or "").strip()
    duration_ms = int(duration_ms) if duration_ms and duration_ms > 0 else None
    if not title:
        return LyricsResult(STATUS_NOT_FOUND)

    directory = Path(cache_dir) if cache_dir is not None else default_cache_dir()
    key = cache_key(title, artist, album, with_edition=True)
    now = time.time()
    chain = default_providers(lyrics_kpoe=lyrics_kpoe, lyrics_netease=lyrics_netease) if providers is None else tuple(providers)
    check_kpoe = lyrics_kpoe and any(provider.name == SOURCE_KPOE for provider in chain)
    check_netease = lyrics_netease and any(provider.name == SOURCE_NETEASE for provider in chain)
    query = TrackQuery(title, artist, album, duration_ms, lang=lang)
    want_clean = wants_clean(query)
    cached = None if refresh else _cache_read(
        directory, key, now, duration_ms, check_kpoe=check_kpoe, check_netease=check_netease)
    if cached is not None and _edition_conflict(cached.result, query):
        # A previous lookup could have saved the wrong edit. Don't keep
        # it as the offline fallback on a failed recheck.
        cached = None
    if cached is not None and cached.current:
        return cached.result
    # Nothing under this version's key: an entry from before version 15 (an album,
    # or the clean edit, as a bare field) is filed under the old layout. Use it
    # when it still passes today's rules, and file it under the current key so
    # the next lookup finds it there; offline, it is the answer.
    migrated = False
    if cached is None and not refresh:
        legacy_key = _legacy_cache_key(title, artist, album)
        if legacy_key != key:
            legacy = _cache_read(directory, legacy_key, now, duration_ms,
                                 check_kpoe=check_kpoe, check_netease=check_netease)
            # Only the old layout: an entry this version wrote belongs to the
            # song its own key names, and reading it from here would hand its
            # lyrics to another song whose old key happens to look the same.
            if (legacy is not None and legacy.version <= LEGACY_CACHE_VERSION
                    and _fits_edition(legacy.result, want_clean)):
                cached, migrated = legacy, True
    stale = cached.result if cached is not None else None

    checked = set(cached.checked_sources) if cached is not None else set()
    result, had_error = await _run_chain(chain, query, client, checked)

    kpoe_checked = SOURCE_KPOE in checked
    netease_checked = SOURCE_NETEASE in checked
    found_at = (cached.found_at if cached is not None and cached.result.status != STATUS_NOT_FOUND
                else None)
    # A recheck for a newly enabled source may offer worse timing than the old find.
    if cached is not None and cached.needs_provider_check and result_rank(stale) > result_rank(result):
        result = None
    if result:
        if result.complete:
            _cache_write(directory, key, result, now, duration_ms, kpoe_checked=kpoe_checked,
                         netease_checked=netease_checked, found_at=found_at)
        return result
    if cached is not None:
        kept = cached.result
        if cached.version < CREDITS_CACHE_VERSION:
            # Saved before credit lines were removed: remove them now, so an old
            # find kept as current does not show them for good.
            kept = _without_non_lyrics(kept, query) or kept
        # Keep the old find, as current. A migrated one is saved even when the
        # providers failed: it passed today's rules already, and under the
        # current key the next lookup (offline or not) finds it again.
        if not had_error or migrated:
            # Older entries lack a duration. Record the duration of this recheck
            # so the fallback cannot also be reused for another recording.
            retained_duration = cached.duration_ms or duration_ms
            if _fits_edition(kept, want_clean):
                # Only what still passes today's rules is promoted to this
                # version: a clean (bleeped) file must not become the explicit
                # edition's answer.
                _cache_write(directory, key, kept, now, retained_duration,
                             kpoe_checked=kpoe_checked, netease_checked=netease_checked,
                             found_at=found_at)
        return kept
    # A retry never overwrites an earlier find. Without a plausible duration
    # the miss may just be a placeholder from the player: don't remember it.
    if (not had_error and not refresh and duration_ms is not None
            and duration_ms >= MIN_CACHEABLE_DURATION_MS):
        _cache_write(directory, key, _NOT_FOUND, now, duration_ms,
                     kpoe_checked=kpoe_checked, netease_checked=netease_checked)
    return LyricsResult(STATUS_NOT_FOUND)
