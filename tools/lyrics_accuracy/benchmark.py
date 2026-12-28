"""Run the real lyrics chain against a private HTTP snapshot. Offline by default."""
from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
import logging
import re
import tempfile
import unicodedata
from collections import Counter
from contextlib import ExitStack
from dataclasses import asdict
from pathlib import Path
from unittest.mock import patch

import httpx

from afterglow import lyrics, lyrics_amll, lyrics_kpoe, lyrics_netease
from afterglow.lyrics import TrackQuery

DATA = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache" / "afterglow-lyrics-accuracy"


def tracks(group: str) -> list[TrackQuery]:
    with (DATA / f"{group}.csv").open(encoding="utf-8", newline="") as fp:
        return [TrackQuery(r["title"], r["artist"], r["album"], int(r["duration_ms"]))
                for r in csv.DictReader(fp)]


def folded(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if c.isalnum())


def title_key(text):
    # Independent of the matcher. Keep performance, mix and part names.
    return folded(re.sub(
        r"(?i)[(\[](?:(?:feat\.?|ft\.?|featuring) [^)\]]+|clean|explicit|"
        r"(?:\d{4} )?remaster(?:ed)?(?: \d{4})?(?: version)?|single version)[)\]]"
        r"| - (?:\d{4} )?remaster(?:ed)?(?: \d{4})?$", "", text))


def assess(query, candidate, result):
    """Conservative proxy for an English vocal recording. Never emit lyric text."""
    if result.status in {"not_found", "instrumental"}:
        return "missing", result.status
    if not candidate:
        return "review", "no_metadata"
    if not candidate.duration_ms or abs(candidate.duration_ms - query.duration_ms) > 2000:
        return "wrong", "length"
    body = result.plain or "\n".join(line["text"] for line in result.lines)
    if "[Clean]" in query.title and re.search(
            r"(?i)\b(?:\w*fuck\w*|bullshit|shit|bitch(?:es)?|nigg(?:a|er)s?)\b", body):
        return "wrong", "explicit_text"
    if "[Explicit]" in query.title and re.search(r"\*{2,}|\[(?:bleep|censored)\]", body, re.I):
        return "wrong", "masked_text"
    if title_key(query.title) != title_key(candidate.title):
        return "review", "title"
    if folded(query.artist) != folded(candidate.artist):
        return "review", "artist"
    if "[Clean]" in query.title and not re.search(r"\*{2,}|[\[(]clean\b", body + candidate.title, re.I):
        return "review", "unmarked_edit"
    if len(re.findall("[A-Za-z]", body)) < 30:
        return "review", "little_english"
    return "likely", ""


class Score(float):
    """Carry the exact winning candidate through ranking, including score ties."""


def trace_scores(stack):
    original = lyrics.score_candidate

    def trace(wanted, candidate, **kwargs):
        score = Score(original(wanted, candidate, **kwargs))
        score.track = candidate
        return score

    for module in (lyrics, lyrics_amll, lyrics_kpoe, lyrics_netease):
        stack.enter_context(patch.object(module, "score_candidate", trace))


def describe(query, result):
    candidate = getattr(result.score, "track", None)
    timing = result.status
    lines = [line for line in result.lines if re.search("[A-Za-z]", line["text"])]
    words = sum(bool(line.get("words")) for line in lines)
    if timing == "synced":
        timing = "word" if result.word_synced else "line"
    decision, reason = assess(query, candidate, result)
    return dict(source=result.source or "", timing=timing, decision=decision, reason=reason,
                lines=len(lines), word_lines=words,
                first=lines[0]["start_ms"] if lines else None,
                last=lines[-1]["start_ms"] if lines else None,
                candidate=asdict(candidate) if candidate else None)


def limited(response: httpx.Response) -> bool:
    if response.status_code in {403, 429, 509} or "retry-after" in response.headers:
        return True
    if any(response.headers.get(k) == "0" for k in ("ratelimit-remaining", "x-ratelimit-remaining")):
        return True
    try:
        data = response.json()
    except ValueError:
        return b"too many requests" in response.content.lower()
    if not isinstance(data, dict):
        return False
    error = data.get("error")
    message = str(error or data.get("message") or data.get("msg") or "").casefold()
    return (str(data.get("code")) in {"403", "429", "-460", "-462"}
            or (isinstance(error, dict) and str(error.get("status")) == "429")
            or any(x in message for x in ("rate limit", "too many requests", "频繁", "限流")))


class Snapshot(httpx.AsyncBaseTransport):
    """All providers, mirrors and the background index share this gate."""

    def __init__(self, root: Path, transport: httpx.AsyncBaseTransport | None = None):
        self.root = root
        self.http = transport
        self.lock = asyncio.Lock()
        self.stop = root / "STOP"
        self.missing = 0
        self.requests = 0
        self.events = []

    async def handle_async_request(self, request):
        async with self.lock:
            url = str(request.url)
            path = self.root / (hashlib.sha256(url.encode()).hexdigest() + ".json")
            if not path.exists():
                if not self.http or self.stop.exists():
                    self.missing += 1
                    raise httpx.ConnectError("outside snapshot", request=request)
                await asyncio.sleep(0.75)
                self.requests += 1
                try:
                    response = await self.http.handle_async_request(request)
                    try:
                        await response.aread()
                        if limited(response):
                            self.stop.write_text(f"{request.url.host} HTTP {response.status_code}")
                            raise httpx.ConnectError("service limit", request=request)
                        entry = dict(url=url, status=response.status_code, body=response.text,
                                     location=response.headers.get("location"))
                    finally:
                        await response.aclose()
                except httpx.HTTPError as exc:
                    entry = dict(url=url, status=0, error=type(exc).__name__)
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
                tmp.replace(path)
            entry = json.loads(path.read_text(encoding="utf-8"))
            self.events.append((request.url.host, entry["status"]))
            if not entry["status"]:
                raise httpx.ConnectError(entry["error"], request=request)
            headers = {"location": entry["location"]} if entry["location"] else {}
            return httpx.Response(entry["status"], text=entry["body"], headers=headers)

    async def close(self):
        # AMLL's short-lived index client also calls aclose() on this transport.
        if self.http:
            await self.http.aclose()


async def run(groups, online, label):
    if CACHE.resolve().is_relative_to(DATA.parents[1]):
        raise SystemExit("Cache must be outside the repository")
    CACHE.mkdir(parents=True, exist_ok=True)
    tape = Snapshot(CACHE, httpx.AsyncHTTPTransport() if online else None)
    try:
        with tempfile.TemporaryDirectory(dir=CACHE) as scratch, ExitStack() as stack:
            trace_scores(stack)
            # Don't charge deliberate pauses to the providers' wall-clock budgets.
            if online:
                for module, key in ((lyrics, "CHAIN_DEADLINE_S"), (lyrics_kpoe, "TIMEOUT_S"),
                                    (lyrics_netease, "TIMEOUT_S"), (lyrics_amll, "LOOKUP_BUDGET_S")):
                    stack.enter_context(patch.object(module, key, 120 if module is lyrics else 30))
            amll = lyrics_amll.AmllProvider(cache_dir=scratch, transport=tape, backoff_s=0)
            if not await amll.warm():
                raise SystemExit("AMLL index unavailable")
            providers = [amll if p.name == "amll" else p for p in
                         lyrics.default_providers("", lyrics_kpoe=True, lyrics_netease=True)]
            async with httpx.AsyncClient(transport=tape, timeout=8) as client:
                for group in groups:
                    rows = []
                    for index, query in enumerate(tracks(group), 1):
                        tape.events = []
                        result = await lyrics.fetch_lyrics(
                            query.title, query.artist, query.album, query.duration_ms,
                            cache_dir=scratch, refresh=True, client=client, providers=providers,
                            lyrics_kpoe=True, lyrics_netease=True)
                        if online and tape.stop.exists():
                            raise SystemExit("Stopped: " + tape.stop.read_text())
                        if tape.missing:
                            raise SystemExit(f"Outside snapshot at {group} {index}")
                        rows.append(dict(index=index, **describe(query, result), requests=tape.events))
                        if online and index % 10 == 0:
                            print(group, index, flush=True)
                    out = CACHE / f"{label}-{group}.jsonl"
                    out.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
                    print(group, Counter((r["decision"], r["timing"]) for r in rows), out)
        print(f"{tape.requests} new, {tape.missing} outside snapshot")
    finally:
        await tape.close()


def compare(groups):
    """Create a side-by-side CSV with no text fields from the HTTP responses."""
    fields = ("source", "timing", "decision", "reason", "word_lines", "lines")
    output = CACHE / "results.csv"
    with output.open("w", encoding="utf-8", newline="") as fp:
        writer = csv.writer(fp, lineterminator="\n")
        writer.writerow(["group", "index"] + [f"{label}_{key}" for label in ("before", "after")
                                             for key in fields])
        for group in groups:
            pair = []
            for label in ("before", "after"):
                path = CACHE / f"{label}-{group}.jsonl"
                rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
                if [row["index"] for row in rows] != list(range(1, len(tracks(group)) + 1)):
                    raise SystemExit(f"Incomplete {path}")
                print(group, label, Counter((r["decision"], r["timing"]) for r in rows))
                pair.append(rows)
            for old, new in zip(*pair):
                writer.writerow([group, old["index"]] + [r[k] for r in (old, new) for k in fields])
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="+", choices=["tune", "holdout"])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--online", action="store_true", help="fetch and cache missing requests only")
    mode.add_argument("--compare", action="store_true", help="combine completed before/after runs")
    parser.add_argument("--label", choices=["before", "after", "run"], default="run")
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    if args.compare:
        compare(args.groups)
    else:
        asyncio.run(run(args.groups, args.online, args.label))
