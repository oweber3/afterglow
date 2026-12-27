"""NetEase Cloud Music provider for word-level (yrc) and line-level (lrc) lyrics."""
from __future__ import annotations

import asyncio
import re
from typing import Any

import httpx

from .lyrics import (
    MATCH_THRESHOLD,
    SOURCE_NETEASE,
    STATUS_SYNCED,
    LookupFailed,
    LyricsResult,
    TrackQuery,
    _CLEAN_MARK,
    _edge_drops,
    _explicit_lines,
    _ms,
    _same_title,
    _squash,
    assemble_word_lines,
    parse_lrc,
    result_rank,
    score_candidate,
    timing_problem,
    wants_clean,
)

# No song to compare with while parsing: the "Artist - Title" check waits for fetch_lyrics.
_NO_QUERY = TrackQuery("", "")

# cloudsearch/pc: the older /api/search/get often answers repeated requests with unrelated songs.
SEARCH_URL = "https://music.163.com/api/cloudsearch/pc"
LYRIC_URL = "https://music.163.com/api/song/lyric"
REFERER = "https://music.163.com"
TIMEOUT_S = 4.0
MAX_CANDIDATES = 3

_YRC_LINE = re.compile(r"^\[(\d+),(\d+)\](.*)$")
_YRC_WORD = re.compile(r"\((\d+),(\d+),\d+\)")
_REJECT_MARKERS = ("karaoke", "originally performed by", "in the style of", "instrumental")


def _string(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _field(song: dict[str, Any], *names: str) -> Any:
    """cloudsearch uses ar/al/dt/alia; the older search used artists/album/duration/alias."""
    for name in names:
        if name in song:
            return song[name]
    return None


def _is_rejected_candidate(song: dict[str, Any], wanted_title: str) -> bool:
    wanted_cf = wanted_title.casefold()
    fields: list[str] = [_string(song.get("name"))]
    album = _field(song, "al", "album")
    if isinstance(album, dict):
        fields.append(_string(album.get("name")))
    artists = _field(song, "ar", "artists")
    if isinstance(artists, list):
        fields.extend(_string(a.get("name")) for a in artists if isinstance(a, dict))
    aliases = _field(song, "alia", "alias")
    if isinstance(aliases, list):
        fields.extend(_string(a) for a in aliases)
    for field in fields:
        cf = field.casefold()
        for marker in _REJECT_MARKERS:
            if marker in cf and marker not in wanted_cf:
                return True
    return False


def _is_evenly_filled(rows: list[tuple[int, str, int | None, Any]]) -> bool:
    multi_token = [row[3] for row in rows if isinstance(row[3], list) and len(row[3]) >= 2]
    if not multi_token:
        return False
    for tokens in multi_token:
        durs = [t["end_ms"] - t["start_ms"] for t in tokens]
        if max(durs) - min(durs) > 1:
            return False
    return True


def _parse_yrc(yrc_text: str, duration_ms: int | None, score: float) -> LyricsResult | None:
    rows: list[tuple[int, str, int | None, Any]] = []
    for raw_line in yrc_text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("{"):
            continue
        match = _YRC_LINE.match(stripped)
        if not match:
            continue
        line_start = int(match.group(1))
        line_dur = int(match.group(2))
        rest = match.group(3)
        word_matches = list(_YRC_WORD.finditer(rest))
        if not word_matches:
            text = _squash(rest)
            if not text:
                continue
            end = line_start + line_dur if line_dur > 0 else None
            rows.append((line_start, text, end, None))
            continue

        tokens: list[dict[str, Any]] = []
        for idx, wm in enumerate(word_matches):
            w_start = int(wm.group(1))
            w_dur = int(wm.group(2))
            next_pos = word_matches[idx + 1].start() if idx + 1 < len(word_matches) else len(rest)
            w_text = rest[wm.end():next_pos]
            if not w_text.strip():
                if tokens:
                    tokens[-1]["text"] += w_text
                continue
            tokens.append({"text": w_text, "start_ms": w_start, "end_ms": w_start + w_dur})
        if not tokens:
            continue
        text = _squash("".join(t["text"] for t in tokens))
        if not text:
            continue
        start = min(line_start, tokens[0]["start_ms"])
        sung_end = max(line_start + line_dur, max(t["end_ms"] for t in tokens))
        rows.append((start, text, sung_end, tokens))

    # Same edge filter as every source gets later, run here too so a credit block
    # ("Samples：…" and the citation lines after it) goes before timing checks.
    drop = _edge_drops([row[1] for row in rows], _NO_QUERY)
    rows = [row for idx, row in enumerate(rows) if idx not in drop]
    evenly_filled = _is_evenly_filled(rows)
    lines = assemble_word_lines(rows, duration_ms, require_words=False)
    if not lines or timing_problem(lines, duration_ms):
        return None
    word_synced = any("words" in line for line in lines) and not evenly_filled
    if not word_synced:
        for line in lines:
            line.pop("words", None)
            line.pop("sung_end_ms", None)
    return LyricsResult(STATUS_SYNCED, lines, word_synced=word_synced, source=SOURCE_NETEASE, score=score)


def _parse_lrc(lrc_text: str, duration_ms: int | None, score: float) -> LyricsResult | None:
    lines = parse_lrc(lrc_text, duration_ms)
    drop = _edge_drops([line["text"] for line in lines], _NO_QUERY)
    lines = [line for idx, line in enumerate(lines) if idx not in drop]
    if not any(line["text"] for line in lines) or timing_problem(lines, duration_ms):
        return None
    return LyricsResult(STATUS_SYNCED, lines, word_synced=False, source=SOURCE_NETEASE, score=score)


def _candidates(data: dict[str, Any], query: TrackQuery) -> list[tuple[int, float, int | None]]:
    result = data.get("result")
    if not isinstance(result, dict):
        raise ValueError("unexpected NetEase search result")
    songs = result.get("songs")
    if songs is None and result.get("songCount") == 0:
        return []
    if not isinstance(songs, list):
        raise ValueError("unexpected NetEase search songs")

    scored: list[tuple[float, int, int | None]] = []
    for song in songs:
        if not isinstance(song, dict):
            continue
        song_id = song.get("id")
        if isinstance(song_id, bool) or not isinstance(song_id, int):
            continue
        if _is_rejected_candidate(song, query.title):
            continue
        name = _string(song.get("name"))
        if not _same_title(query.title, name):
            continue
        artists = _field(song, "ar", "artists")
        artist_str = ", ".join(
            _string(a.get("name")) for a in artists if isinstance(a, dict) and _string(a.get("name"))
        ) if isinstance(artists, list) else ""
        album = _field(song, "al", "album")
        album_name = _string(album.get("name")) if isinstance(album, dict) else ""
        cand_dur = _ms(_field(song, "dt", "duration"))
        score = score_candidate(query, TrackQuery(name, artist_str, album_name, cand_dur))
        if score >= MATCH_THRESHOLD:
            scored.append((score, song_id, cand_dur))
    scored.sort(key=lambda item: item[0], reverse=True)
    return [(song_id, score, cand_dur) for score, song_id, cand_dur in scored[:MAX_CANDIDATES]]


class NeteaseProvider:
    name = SOURCE_NETEASE

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        if not query.title or not query.artist:
            return None
        headers = {"Referer": REFERER}
        # NetEase treats "[Clean]" as a search term, often returning
        # unrelated artists and karaoke covers. Check the edit locally.
        want_clean = wants_clean(query)
        # Keep featured artists and mix names in the search.
        title = _CLEAN_MARK.sub("", query.title).strip() or query.title
        search_params = {"s": f"{title} {query.artist}".strip(), "type": 1, "limit": 10}
        best_fallback: LyricsResult | None = None
        error: Exception | None = None
        try:
            async with asyncio.timeout(TIMEOUT_S):
                search_resp = await client.get(SEARCH_URL, params=search_params, headers=headers,
                                               timeout=TIMEOUT_S)
                search_resp.raise_for_status()
                search_data = search_resp.json()
                if not isinstance(search_data, dict) or search_data.get("code") not in (None, 200):
                    raise ValueError("unexpected NetEase search response")
                candidates = _candidates(search_data, query)
                if not candidates:
                    return None

                for song_id, score, cand_dur in candidates:
                    try:
                        lyric_resp = await client.get(
                            LYRIC_URL,
                            params={"id": song_id, "lv": 1, "yv": 1, "tv": -1},
                            headers=headers,
                            timeout=TIMEOUT_S,
                        )
                        lyric_resp.raise_for_status()
                        lyric_data = lyric_resp.json()
                        if not isinstance(lyric_data, dict) or lyric_data.get("code") not in (None, 200):
                            raise ValueError("unexpected NetEase lyric response")
                    except (httpx.HTTPError, ValueError, RecursionError) as exc:
                        error = exc
                        continue

                    duration_ms = query.duration_ms or cand_dur
                    yrc = lyric_data.get("yrc")
                    yrc_text = yrc.get("lyric") if isinstance(yrc, dict) else None
                    if isinstance(yrc_text, str) and yrc_text.strip():
                        try:
                            parsed = _parse_yrc(yrc_text, duration_ms, score)
                        except ValueError as exc:
                            error = exc
                            parsed = None
                        if parsed is not None and not (want_clean and _explicit_lines(parsed.lines)):
                            if parsed.word_synced:
                                return parsed
                            if result_rank(parsed) > result_rank(best_fallback):
                                best_fallback = parsed

                    lrc = lyric_data.get("lrc")
                    lrc_text = lrc.get("lyric") if isinstance(lrc, dict) else None
                    if isinstance(lrc_text, str) and lrc_text.strip():
                        parsed_lrc = _parse_lrc(lrc_text, duration_ms, score)
                        if (parsed_lrc is not None and result_rank(parsed_lrc) > result_rank(best_fallback)
                                and not (want_clean and _explicit_lines(parsed_lrc.lines))):
                            best_fallback = parsed_lrc
        except TimeoutError as exc:
            if best_fallback is None:
                raise LookupFailed("NetEase lookup timed out") from exc
            error = exc
        except (httpx.HTTPError, ValueError, RecursionError) as exc:
            raise LookupFailed("NetEase lookup failed") from exc

        if error is not None:
            if best_fallback is None:
                raise LookupFailed("NetEase lyric downloads failed") from error
            best_fallback.complete = False
        return best_fallback
