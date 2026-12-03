"""How far apart the two lyric sources put the same lines: LRCLIB line timing
(community LRC files) against AMLL TTML DB syllable timing, on songs both have.

    .venv\\Scripts\\python -m tools.lyric_source_offsets --songs 150

Songs are a fixed random sample of the public AMLL TTML DB index (not your
listening history). For each one it fetches the TTML file and searches
LRCLIB, keeps the LRCLIB record that best agrees with the TTML (the same
recording), matches lines by their text, and takes the median of
"LRCLIB line start - AMLL first word start" over the matched lines. A positive
number means LRCLIB shows the line later than AMLL.

Prints numbers only. Nothing is written to disk and no lyric text is printed,
so the output is safe to paste into a report. Needs the network; about one
second per song.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import re
import statistics
import sys
import unicodedata
from typing import Any

import httpx

from afterglow.lyrics import LRCLIB_URL, USER_AGENT, parse_lrc, parse_lyricsfile
from afterglow.lyrics_amll import INDEX_URL, TTML_URL, parse_index, parse_ttml, default_amll_cache_dir

MIN_MATCHED_LINES = 8      # fewer matched lines: not compared
SAME_RECORDING_MAD_MS = 250  # a record whose lines scatter more than this is a different edit
MAX_SONG_OFFSET_MS = 3000  # beyond this the two files time different recordings (an intro cut)


def norm(text: str) -> str:
    """Lower case, letters and digits only, for matching a line across files."""
    text = unicodedata.normalize("NFKC", text).lower()
    return re.sub(r"[^\w]+", "", text, flags=re.UNICODE)


def latin(s: str) -> bool:
    letters = [c for c in s if c.isalpha()]
    return bool(letters) and sum(c.isascii() for c in letters) / len(letters) > 0.8


def line_starts(lines: list[dict[str, Any]]) -> list[tuple[str, int]]:
    """(normalized text, start of singing) per sung line: the first word's start
    when the line has word timing, else the line's start."""
    out = []
    for line in lines or []:
        key = norm(line.get("text") or "")
        if len(key) < 6:
            continue
        words = line.get("words")
        out.append((key, words[0]["start_ms"] if words else line["start_ms"]))
    return out


def diffs(ref: list[tuple[str, int]], other: list[tuple[str, int]]) -> list[int]:
    """other - ref for lines whose text occurs exactly once in each file."""
    def unique(rows: list[tuple[str, int]]) -> dict[str, int]:
        seen: dict[str, int | None] = {}
        for k, t in rows:
            seen[k] = None if k in seen else t
        return {k: t for k, t in seen.items() if t is not None}
    a, b = unique(ref), unique(other)
    return [b[k] - a[k] for k in a if k in b]


def mad(xs: list[int]) -> float:
    m = statistics.median(xs)
    return statistics.median(abs(x - m) for x in xs)


async def load_index(client: httpx.AsyncClient) -> list:
    path = default_amll_cache_dir() / "raw-lyrics-index.jsonl"
    if path.exists():
        return parse_index(path.read_bytes())
    resp = await client.get(INDEX_URL, timeout=30)
    resp.raise_for_status()
    return parse_index(resp.content)


async def compare(entry, client: httpx.AsyncClient) -> list[dict[str, Any]]:
    resp = await client.get(TTML_URL.format(file=entry.file), timeout=15)
    if resp.status_code != 200:
        return []
    amll = parse_ttml(resp.content)
    if not amll or not any("words" in line for line in amll):
        return []
    ref = line_starts(amll)
    resp = await client.get(f"{LRCLIB_URL}/search", timeout=15, headers={"User-Agent": USER_AGENT},
                            params={"track_name": entry.titles[0], "artist_name": entry.artists[0]})
    if resp.status_code != 200:
        return []
    best: dict[str, dict[str, Any]] = {}  # per kind: the record agreeing best with the TTML
    for rec in resp.json() or []:
        for kind, lines in (("line", parse_lrc(rec.get("syncedLyrics") or "")),
                            ("word", parse_lyricsfile(rec.get("lyricsfile")) if rec.get("lyricsfile") else None)):
            if not lines:
                continue
            d = diffs(ref, line_starts(lines))
            if len(d) < MIN_MATCHED_LINES:
                continue
            spread, med = mad(d), statistics.median(d)
            if spread > SAME_RECORDING_MAD_MS or abs(med) > MAX_SONG_OFFSET_MS:
                continue
            if kind not in best or spread < best[kind]["mad"]:
                best[kind] = {"kind": kind, "median": med, "mad": spread, "n": len(d), "diffs": d}
    return list(best.values())


def pct(xs: list[float], p: float) -> float:
    s = sorted(xs)
    return s[min(len(s) - 1, max(0, round(p / 100 * (len(s) - 1))))]


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--songs", type=int, default=150, help="AMLL songs to try (default 150)")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--all-scripts", action="store_true",
                    help="also try songs whose title/artist are not mostly Latin letters")
    ap.add_argument("--json", action="store_true", help="print the per-song numbers as JSON")
    args = ap.parse_args()

    async with httpx.AsyncClient(follow_redirects=True) as client:
        entries = await load_index(client)
        pool = [e for e in entries if args.all_scripts or latin(e.titles[0] + e.artists[0])]
        random.Random(args.seed).shuffle(pool)
        rows: list[dict[str, Any]] = []
        tried = 0
        for entry in pool[: args.songs]:
            tried += 1
            try:
                got = await compare(entry, client)
            except (httpx.HTTPError, ValueError) as exc:
                print(f"  skip ({type(exc).__name__})", file=sys.stderr)
                continue
            for r in got:
                rows.append(r)
                print(f"  song {tried:3d}  {r['kind']:4s}  median {r['median']:+7.0f} ms"
                      f"  spread {r['mad']:5.0f}  lines {r['n']}", file=sys.stderr)

    if args.json:
        print(json.dumps([{k: v for k, v in r.items() if k != "diffs"} for r in rows], indent=1))
    print(f"\nSongs tried {tried}, compared {len(rows)} (LRCLIB minus AMLL, ms; + = LRCLIB later)")
    for kind in ("line", "word"):
        meds = [r["median"] for r in rows if r["kind"] == kind]
        if not meds:
            continue
        every = [d for r in rows if r["kind"] == kind for d in r["diffs"]]
        print(f"  LRCLIB {kind}-timed: {len(meds)} songs, {len(every)} lines")
        print(f"    per-song median: median {statistics.median(meds):+.0f}, "
              f"p25 {pct(meds, 25):+.0f}, p75 {pct(meds, 75):+.0f}, "
              f"p10 {pct(meds, 10):+.0f}, p90 {pct(meds, 90):+.0f}")
        print(f"    every line:      median {statistics.median(every):+.0f}, "
              f"p25 {pct(every, 25):+.0f}, p75 {pct(every, 75):+.0f}")
        print(f"    songs off by more than 150 ms: {sum(abs(m) > 150 for m in meds)}; "
              f"later {sum(m > 150 for m in meds)}, earlier {sum(m < -150 for m in meds)}")


if __name__ == "__main__":
    asyncio.run(main())
