"""LyricsPlus v2 provider for KPoe line and syllable timings."""
from __future__ import annotations

import asyncio
from typing import Any

import httpx

from .lyrics import (
    MATCH_THRESHOLD,
    SOURCE_KPOE,
    STATUS_SYNCED,
    LookupFailed,
    LyricsResult,
    TrackQuery,
    _ms,
    _same_title,
    _squash,
    _whole_words,
    assemble_word_lines,
    score_candidate,
    timing_problem,
)
from .lyrics_amll import _singer_roles, _time_ms

MIRRORS = (
    "https://lyricsplus.binimum.org",
    "https://lyricsplus.prjktla.my.id",
    "https://lyricsplus.prjktla.workers.dev",
)
TIMEOUT_S = 4.0


def _string(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _syllables(tokens: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    main = []
    backing = []
    if isinstance(tokens, list):
        for token in tokens:
            if not isinstance(token, dict) or not _string(token.get("text")):
                continue
            start, duration = _ms(token.get("time")), _ms(token.get("duration"))
            if start is None or duration is None:
                continue
            target = backing if token.get("isBackground") is True else main
            target.append({"text": token["text"], "start_ms": start, "end_ms": start + duration})
    return main, backing


def _background(tokens: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not tokens:
        return None
    texts = [token["text"] for token in tokens]
    # Like TTML x-bg, remove one pair of parentheses enclosing the backing line.
    if texts[0].lstrip().startswith("(") and texts[-1].rstrip().endswith(")"):
        texts[0] = texts[0].lstrip()[1:]
        texts[-1] = texts[-1].rstrip()[:-1]
    words = _whole_words(texts, [token["start_ms"] for token in tokens],
                         [token["end_ms"] for token in tokens])
    words = sorted((word for word in words if word["text"]), key=lambda word: word["start_ms"])
    if not words:
        return None
    return {"text": _squash(" ".join(word["text"] for word in words)), "words": words,
            "start_ms": words[0]["start_ms"], "end_ms": max(word["end_ms"] for word in words)}


def _parse(data: dict[str, Any], query: TrackQuery) -> LyricsResult | None:
    kind = data.get("type")
    entries = data.get("lyrics")
    if kind == "None":
        return None
    if not isinstance(entries, list):
        raise ValueError("unexpected LyricsPlus lyrics")
    if not entries:
        return None
    metadata = data.get("metadata")
    if not isinstance(metadata, dict):
        raise ValueError("unexpected LyricsPlus metadata")
    duration_ms = _time_ms(_string(metadata.get("totalDuration")))
    candidate = TrackQuery(_string(metadata.get("title")), _string(metadata.get("artist")),
                           _string(metadata.get("album")), duration_ms)
    if not _same_title(query.title, candidate.title):
        return None
    score = score_candidate(query, candidate)
    if score < MATCH_THRESHOLD:
        return None

    rows = []
    agents = []
    extras = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        start, duration = _ms(entry.get("time")), _ms(entry.get("duration"))
        main, backing = _syllables(entry.get("syllabus")) if kind == "Word" else ([], [])
        if main:
            text = _squash("".join(token["text"] for token in main))
            start = main[0]["start_ms"] if start is None else min(start, main[0]["start_ms"])
            end = max(token["end_ms"] for token in main)
        else:
            if start is None or backing:
                continue
            text = _squash(_string(entry.get("text")))
            end = None if duration is None else start + duration
        if not text:
            continue
        rows.append((start, text, end, main or None))
        element = entry.get("element")
        agents.append(_string(element.get("singer")) if isinstance(element, dict) else "")
        bg = _background(backing)
        extras.append({"bg": bg} if bg else {})

    groups = {"v1000"}
    agent_info = metadata.get("agents")
    if isinstance(agent_info, dict):
        groups.update(name for name, agent in agent_info.items()
                      if isinstance(agent, dict) and agent.get("type") == "group")
    roles = _singer_roles(rows, agents, groups)
    for agent, extra in zip(agents, extras):
        if agent in roles:
            extra["singer"] = roles[agent]
    duration_ms = query.duration_ms or duration_ms
    lines = assemble_word_lines(rows, duration_ms, require_words=False, extras=extras)
    if not lines or timing_problem(lines, duration_ms):
        return None
    word_synced = any("words" in line for line in lines)
    if not word_synced:
        for line in lines:
            line.pop("sung_end_ms", None)
    return LyricsResult(STATUS_SYNCED, lines, word_synced=word_synced, source=SOURCE_KPOE, score=score)


class KpoeProvider:
    name = SOURCE_KPOE

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        if not query.artist:
            return None
        params: dict[str, str | float] = {"title": query.title, "artist": query.artist}
        if query.album:
            params["album"] = query.album
        if query.duration_ms:
            params["duration"] = query.duration_ms / 1000

        error: Exception | None = None
        try:
            # All mirrors share a single budget before the chain moves on.
            async with asyncio.timeout(TIMEOUT_S):
                for mirror in MIRRORS:
                    try:
                        response = await client.get(f"{mirror}/v2/lyrics/get", params=params,
                                                    timeout=TIMEOUT_S)
                        data = response.json()
                        if (response.status_code == 404 and isinstance(data, dict)
                                and isinstance(data.get("error"), (dict, str))):
                            return None
                        response.raise_for_status()
                        if not isinstance(data, dict) or data.get("type") not in ("Word", "Line", "None"):
                            raise ValueError("unexpected LyricsPlus response")
                        return _parse(data, query)
                    except (httpx.HTTPError, ValueError, OverflowError, RecursionError) as exc:
                        error = exc
        except TimeoutError as exc:
            raise LookupFailed("KPoe mirror lookup timed out") from exc
        raise LookupFailed("KPoe mirrors returned no usable response") from error
