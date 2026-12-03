"""Measure how often Afterglow's lyrics chain gives word-level timing on real
listening, overall and by genre (rap on its own line).

    .venv\\Scripts\\python -m tools.lyrics_coverage --from-cache
    .venv\\Scripts\\python -m tools.lyrics_coverage --listen 60 --from-cache
    .venv\\Scripts\\python -m tools.lyrics_coverage --tracks my_tracks.txt
    .venv\\Scripts\\python -m tools.lyrics_coverage --report-only

Track list (sources combine; duplicates are merged):
  --from-cache     every song the app has looked up so far (the lyrics cache
                   keeps only normalised "artist" and "title", no duration)
  --listen MIN     watch Windows media sessions for MIN minutes (read only:
                   nothing is ever played, paused or skipped) and record each
                   distinct track that plays for at least 20 s
  --tracks FILE    "artist - title" lines ('#' comments and blank lines ignored)
The list is saved (JSON) under %LOCALAPPDATA%\\Afterglow\\cache\\coverage, along
with each track's result, so a run can be resumed and re-reported.

Per track, each provider (AMLL, LRCLIB) is run on its own and then the full
chain, ignoring the app's lyric cache. Requests are polite: at most 2 per
second per host, User-Agent "Afterglow". The genre comes from one lookup per
track on the public iTunes Search API (no key): THAT SENDS THE TITLE AND ARTIST
TO APPLE (use --no-genre to skip it; genres then stay "Unknown"). If the track
itself is not found there, the artist's usual genre is used.

The report (stdout, and report.md next to the saved list) has counts and
percentages overall and per genre, which source supplied each track, how many
tracks each provider alone could word-sync, and the line-only and not-found
tracks. It contains track names only, never lyric text.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import re
import sys
import tempfile
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx

from afterglow.lyrics import (
    MATCH_THRESHOLD,
    STATUS_INSTRUMENTAL,
    STATUS_PLAIN,
    STATUS_SYNCED,
    USER_AGENT,
    LookupFailed,
    LyricsResult,
    LrclibProvider,
    TrackQuery,
    cache_key,
    _similarity,
    default_cache_dir,
    fetch_lyrics,
    score_candidate,
)
from afterglow.lyrics_amll import AmllProvider

log = logging.getLogger("lyrics_coverage")

ITUNES_URL = "https://itunes.apple.com/search"
MIN_PLAY_S = 20.0           # a track counts as listened to after this much playing
POLL_S = 2.0
MIN_INTERVAL_S = 0.5        # at most 2 requests per second per host
REQUEST_TIMEOUT_S = 10.0

RAP = "Rap"
UNKNOWN = "Unknown"

# Outcomes of one lookup.
WORD, LINE, PLAIN, NOT_FOUND, ERROR = "word", "line", "plain", "not_found", "error"
OUTCOME_LABELS = {WORD: "word-synced", LINE: "line-only", PLAIN: "plain / instrumental",
                  NOT_FOUND: "not found", ERROR: "lookup error"}


def default_state_dir() -> Path:
    return default_cache_dir().parent / "coverage"


# --------------------------------------------------------------------------
# Tracks
# --------------------------------------------------------------------------

@dataclass
class Track:
    artist: str
    title: str
    album: str = ""
    duration_ms: int | None = None
    sources: list[str] = field(default_factory=list)  # "cache", "listen", "file"

    @property
    def key(self) -> str:
        return cache_key(self.title, self.artist)

    @property
    def label(self) -> str:
        return f"{self.artist} - {self.title}" if self.artist else self.title

    def query(self) -> TrackQuery:
        return TrackQuery(self.title, self.artist, self.album, self.duration_ms)


def merge_tracks(existing: list[Track], new: list[Track]) -> list[Track]:
    """De-duplicated union (by normalised artist and title). The first
    spelling is kept; album, duration and sources are filled in from later ones."""
    by_key: dict[str, Track] = {}
    for track in [*existing, *new]:
        if not track.title.strip():
            continue
        have = by_key.get(track.key)
        if have is None:
            by_key[track.key] = Track(track.artist, track.title, track.album, track.duration_ms,
                                      list(track.sources))
            continue
        have.album = have.album or track.album
        have.duration_ms = have.duration_ms or track.duration_ms
        for source in track.sources:
            if source not in have.sources:
                have.sources.append(source)
    return list(by_key.values())


def tracks_from_cache(cache_dir: Path) -> list[Track]:
    """Every song in the lyrics cache. Entries hold the normalised
    "artist\\ntitle" key only."""
    tracks: list[Track] = []
    for path in sorted(cache_dir.glob("*.json")):
        try:
            key = json.loads(path.read_text(encoding="utf-8")).get("key")
        except (OSError, ValueError, AttributeError):
            continue
        if not isinstance(key, str) or "\n" not in key:
            continue
        artist, _, title = key.partition("\n")
        if title.strip():
            tracks.append(Track(artist.strip(), title.strip(), sources=["cache"]))
    return tracks


def parse_track_lines(text: str) -> list[Track]:
    """"artist - title" lines. A line without " - " is a title alone."""
    tracks: list[Track] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not re.search(r"\w", line) or line.startswith("#"):
            continue
        artist, sep, title = line.partition(" - ")
        if not sep:
            artist, title = "", line
        if title.strip():
            tracks.append(Track(artist.strip(), title.strip(), sources=["file"]))
    return tracks


class ListenTracker:
    """Records each distinct track that has played for at least MIN_PLAY_S.

    Feed it ``update(now_s, title, artist, album, duration_ms, playing)`` on
    every poll (``title`` None when nothing is playing). Only time spent playing
    counts, and a track must reach the threshold on its own: skipping through
    songs records nothing.
    """

    def __init__(self, min_play_s: float = MIN_PLAY_S) -> None:
        self.min_play_s = min_play_s
        self.tracks: list[Track] = []
        self._current: str | None = None
        self._last_t: float | None = None
        self._played = 0.0
        self._done = False

    def update(self, now_s: float, title: str | None, artist: str, album: str,
               duration_ms: int | None, playing: bool) -> Track | None:
        key = cache_key(title, artist) if title else None
        if key != self._current:
            self._current, self._played, self._done = key, 0.0, False
            self._last_t = now_s
        elif self._last_t is not None and playing and not self._done:
            self._played += min(now_s - self._last_t, POLL_S * 3)  # a stalled poll adds little
        self._last_t = now_s
        if key is None or self._done or self._played < self.min_play_s:
            return None
        self._done = True
        track = Track(artist, title or "", album, duration_ms, ["listen"])
        self.tracks = merge_tracks(self.tracks, [track])
        return track


async def listen(minutes: float, on_track: Callable[[Track, list[Track]], None]) -> list[Track]:
    """Watch the Windows media session (read only) for ``minutes``. ``on_track``
    gets each newly recorded track and the list so far."""
    from afterglow.smtc import MediaReader          # Windows only
    from afterglow.trackinfo import split_artist_album

    reader = MediaReader()
    await reader.start()
    tracker = ListenTracker()
    end = time.monotonic() + minutes * 60
    try:
        while time.monotonic() < end:
            snap = await reader.read()
            if snap is None:
                found = tracker.update(time.monotonic(), None, "", "", None, False)
            else:
                artist, album = split_artist_album(snap.artist, snap.album)
                found = tracker.update(time.monotonic(), snap.title, artist, album,
                                       snap.duration_ms, snap.playing)
            if found:
                on_track(found, tracker.tracks)
            await asyncio.sleep(POLL_S)
    except (KeyboardInterrupt, asyncio.CancelledError):
        print("\nlistening stopped early", file=sys.stderr)
    return tracker.tracks


# --------------------------------------------------------------------------
# Polite HTTP
# --------------------------------------------------------------------------

class ThrottledTransport(httpx.AsyncBaseTransport):
    """Wraps a transport so that no host gets requests closer together than
    ``min_interval`` seconds. ``aclose`` does nothing (clients sharing this
    transport close it when they finish): call ``close`` at the very end."""

    def __init__(self, inner: httpx.AsyncBaseTransport | None = None,
                 min_interval: float = MIN_INTERVAL_S, *,
                 clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep) -> None:
        self._inner = inner or httpx.AsyncHTTPTransport()
        self._min_interval = min_interval
        self._clock, self._sleep = clock, sleep
        self._next_slot: dict[str, float] = {}
        self.requests = 0

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        now = self._clock()
        slot = max(now, self._next_slot.get(host, 0.0))  # reserved without awaiting: no races
        self._next_slot[host] = slot + self._min_interval
        if slot > now:
            await self._sleep(slot - now)
        self.requests += 1
        return await self._inner.handle_async_request(request)

    async def aclose(self) -> None:
        pass

    async def close(self) -> None:
        await self._inner.aclose()


# --------------------------------------------------------------------------
# Genre (iTunes Search API)
# --------------------------------------------------------------------------

def genre_group(name: str | None) -> str:
    """iTunes' primaryGenreName as a report genre: any hip-hop / rap genre is
    "Rap"; nothing known is "Unknown"."""
    if not name or not name.strip():
        return UNKNOWN
    words = re.findall(r"[a-z0-9]+", name.lower())
    if "rap" in words or ("hip" in words and "hop" in words) or "hiphop" in words:
        return RAP
    return name.strip()


def pick_genre(results: Any, track: Track) -> str | None:
    """primaryGenreName of the iTunes result matching the track best (title
    and artist; the duration is ignored, only the genre is wanted). When the
    track itself is not among the results, the most common genre of that
    artist's other results. None when nothing fits."""
    if not isinstance(results, list):
        return None
    wanted = TrackQuery(track.title, track.artist, track.album, None)
    best: tuple[float, str] | None = None
    artist_genres: list[str] = []
    for item in results:
        if not isinstance(item, dict) or not isinstance(item.get("primaryGenreName"), str):
            continue
        cand = TrackQuery(str(item.get("trackName") or ""), str(item.get("artistName") or ""),
                          str(item.get("collectionName") or ""), None)
        score = score_candidate(wanted, cand)
        if score >= MATCH_THRESHOLD and (best is None or score > best[0]):
            best = (score, item["primaryGenreName"])
        if track.artist and _similarity(track.artist, cand.artist) >= 0.85:
            artist_genres.append(item["primaryGenreName"])
    if best:
        return best[1]
    if artist_genres:
        return max(sorted(set(artist_genres)), key=artist_genres.count)
    return None


async def lookup_genre(track: Track, client: httpx.AsyncClient) -> str:
    """Report genre of a track. Raises LookupFailed if iTunes could not be asked."""
    params = {"term": f"{track.artist} {track.title}".strip(), "media": "music",
              "entity": "song", "limit": "10"}
    try:
        resp = await client.get(ITUNES_URL, params=params, headers={"User-Agent": USER_AGENT})
        if resp.status_code != 200:
            raise LookupFailed(f"iTunes HTTP {resp.status_code}")
        results = resp.json().get("results")
    except httpx.HTTPError as exc:
        raise LookupFailed(f"iTunes: {exc!r}") from exc
    except (ValueError, AttributeError) as exc:
        raise LookupFailed("iTunes: bad JSON") from exc
    return genre_group(pick_genre(results, track))


# --------------------------------------------------------------------------
# Measuring
# --------------------------------------------------------------------------

def outcome_of(result: LyricsResult | None, failed: bool = False) -> str:
    if failed:
        return ERROR
    if result is None or result.status not in (STATUS_SYNCED, STATUS_PLAIN, STATUS_INSTRUMENTAL):
        return NOT_FOUND
    if result.status == STATUS_SYNCED:
        return WORD if result.word_synced else LINE
    return PLAIN


@dataclass
class Measurement:
    """What the chain did for one track. ``providers``: name -> outcome of that
    provider alone; ``chain_*``: the full chain. No lyric text."""
    key: str
    artist: str
    title: str
    genre: str
    providers: dict[str, str]
    chain_outcome: str
    chain_source: str | None = None
    chain_score: float = 0.0
    had_error: bool = False
    has_duration: bool = False


class _Replay:
    """A provider that repeats an outcome recorded earlier, so the real chain
    code can run over it without asking the network twice."""

    def __init__(self, name: str, outcome: LyricsResult | None | Exception) -> None:
        self.name, self._outcome = name, outcome

    async def fetch(self, query: TrackQuery, client: httpx.AsyncClient) -> LyricsResult | None:
        if isinstance(self._outcome, Exception):
            raise self._outcome
        return self._outcome


async def measure_track(track: Track, providers: list[Any], client: httpx.AsyncClient,
                        genre: str) -> Measurement:
    """Run each provider alone, then the full chain (``fetch_lyrics`` with no
    cache) over those same answers."""
    query = track.query()
    alone: dict[str, str] = {}
    replays: list[_Replay] = []
    for provider in providers:
        try:
            found: LyricsResult | None | Exception = await provider.fetch(query, client)
            alone[provider.name] = outcome_of(found)
        except LookupFailed as exc:
            found = exc
            alone[provider.name] = ERROR
        except Exception as exc:  # a broken provider counts as an error, as in the chain
            log.warning("provider %s crashed on %s: %r", provider.name, track.label, exc)
            found = LookupFailed(repr(exc))
            alone[provider.name] = ERROR
        replays.append(_Replay(provider.name, found))
    with tempfile.TemporaryDirectory() as scratch:  # the app's own lyric cache is never read or written
        chain = await fetch_lyrics(track.title, track.artist, track.album, track.duration_ms,
                                   cache_dir=scratch, client=client, refresh=True, providers=replays)
    return Measurement(
        key=track.key, artist=track.artist, title=track.title, genre=genre, providers=alone,
        chain_outcome=outcome_of(chain), chain_source=chain.source if chain.status != "not_found" else None,
        chain_score=round(chain.score, 3), had_error=ERROR in alone.values(),
        has_duration=bool(track.duration_ms))


# --------------------------------------------------------------------------
# Tally and report
# --------------------------------------------------------------------------

def genre_order(genres: set[str], counts: dict[str, int]) -> list[str]:
    """Rap first, then by number of tracks (most first), Unknown last."""
    rest = sorted((g for g in genres if g not in (RAP, UNKNOWN)), key=lambda g: (-counts[g], g.lower()))
    return ([RAP] if RAP in genres else []) + rest + ([UNKNOWN] if UNKNOWN in genres else [])


def pct(n: int, total: int) -> str:
    return f"{n} ({100 * n / total:.0f}%)" if total else "0"


def _table(header: list[str], rows: list[list[str]]) -> list[str]:
    out = ["| " + " | ".join(header) + " |", "|" + "|".join(["---"] + ["---:"] * (len(header) - 1)) + "|"]
    out += ["| " + " | ".join(r) + " |" for r in rows]
    return out


def tally_by_genre(ms: list[Measurement]) -> tuple[list[str], dict[str, list[Measurement]]]:
    groups: dict[str, list[Measurement]] = {}
    for m in ms:
        groups.setdefault(m.genre or UNKNOWN, []).append(m)
    order = genre_order(set(groups), {g: len(v) for g, v in groups.items()})
    return order, groups


def build_report(tracks: list[Track], ms: list[Measurement], *, generated: datetime | None = None,
                 provider_names: list[str] | None = None, skipped: int = 0) -> str:
    """The markdown report. Track names only: no lyric text exists in the data."""
    generated = generated or datetime.now()
    names = provider_names or sorted({n for m in ms for n in m.providers})
    total = len(ms)
    origin = {s: sum(1 for t in tracks if s in t.sources) for s in ("cache", "listen", "file")}
    order, groups = tally_by_genre(ms)
    out = ["# Afterglow lyrics coverage", "",
           f"Generated {generated:%Y-%m-%d %H:%M}. {total} tracks measured"
           + (f" ({skipped} more in the list not measured yet)" if skipped else "")
           + f" (from the lyrics cache: {origin['cache']}, heard playing: {origin['listen']}, "
             f"from a file: {origin['file']}; a track can be in more than one).",
           f"Durations known for {sum(1 for m in ms if m.has_duration)} of {total}; the others "
           "are matched on title and artist alone.", ""]
    if not total:
        return "\n".join(out + ["No tracks measured."]) + "\n"

    cols = [OUTCOME_LABELS[o] for o in (WORD, LINE, PLAIN, NOT_FOUND)]

    def outcome_row(label: str, group: list[Measurement]) -> list[str]:
        n = len(group)
        return [label, str(n)] + [pct(sum(1 for m in group if m.chain_outcome == o), n)
                                  for o in (WORD, LINE, PLAIN, NOT_FOUND)]

    out += ["## Full chain, by genre", ""]
    out += _table(["genre", "tracks"] + cols,
                  [outcome_row("All tracks", ms)] + [outcome_row(g, groups[g]) for g in order])
    errored = sum(1 for m in ms if m.chain_outcome == NOT_FOUND and m.had_error)
    if errored:
        out += ["", f"{errored} of the not-found tracks had a provider fail to answer (network or server "
                    "trouble): they may be found on a re-run (`--remeasure`)."]

    sources = sorted({m.chain_source for m in ms if m.chain_source})
    out += ["", "## Which source supplied each track (full chain)", ""]
    out += _table(["genre", "tracks"] + sources + ["nothing found"],
                  [[label, str(len(g))] + [pct(sum(1 for m in g if m.chain_source == s), len(g)) for s in sources]
                   + [pct(sum(1 for m in g if not m.chain_source), len(g))]
                   for label, g in [("All tracks", ms)] + [(x, groups[x]) for x in order]])

    out += ["", "## Each provider on its own", ""]
    for name in names:
        out += [f"### {name}", ""]

        def alone_row(label: str, group: list[Measurement], name: str = name) -> list[str]:
            n = len(group)
            return [label, str(n)] + [pct(sum(1 for m in group if m.providers.get(name) == o), n)
                                      for o in (WORD, LINE, PLAIN, NOT_FOUND, ERROR)]
        out += _table(["genre", "tracks"] + [OUTCOME_LABELS[o] for o in (WORD, LINE, PLAIN, NOT_FOUND, ERROR)],
                      [alone_row("All tracks", ms)] + [alone_row(g, groups[g]) for g in order])
        out.append("")

    def listing(title: str, outcome: str) -> list[str]:
        picked = sorted((m for m in ms if m.chain_outcome == outcome), key=lambda m: (m.genre != RAP, m.genre, m.artist, m.title))
        lines = [f"## {title} ({len(picked)})", ""]
        lines += [f"- {m.artist + ' - ' if m.artist else ''}{m.title} [{m.genre}]" for m in picked] or ["(none)"]
        return lines + [""]

    out += listing("Line-only tracks (full chain)", LINE)
    out += listing("Plain-text or instrumental tracks (full chain)", PLAIN)
    out += listing("Not found tracks (full chain)", NOT_FOUND)
    return "\n".join(out).rstrip() + "\n"


# --------------------------------------------------------------------------
# Saved state
# --------------------------------------------------------------------------

STATE_VERSION = 1


def load_state(state_dir: Path) -> tuple[list[Track], dict[str, Measurement]]:
    tracks: list[Track] = []
    results: dict[str, Measurement] = {}
    try:
        doc = json.loads((state_dir / "tracks.json").read_text(encoding="utf-8"))
        for t in doc.get("tracks", []):
            tracks.append(Track(str(t["artist"]), str(t["title"]), str(t.get("album") or ""),
                                t.get("duration_ms") if isinstance(t.get("duration_ms"), int) else None,
                                [s for s in t.get("sources", []) if isinstance(s, str)]))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        tracks = []
    try:
        doc = json.loads((state_dir / "results.json").read_text(encoding="utf-8"))
        for key, m in doc.get("results", {}).items():
            results[key] = Measurement(**m)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        results = {}
    return tracks, results


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def save_tracks(state_dir: Path, tracks: list[Track]) -> None:
    _write_json(state_dir / "tracks.json", {"v": STATE_VERSION, "tracks": [asdict(t) for t in tracks]})


def save_results(state_dir: Path, results: dict[str, Measurement]) -> None:
    _write_json(state_dir / "results.json",
                {"v": STATE_VERSION, "results": {k: asdict(m) for k, m in results.items()}})


# --------------------------------------------------------------------------
# Run
# --------------------------------------------------------------------------

async def measure_all(tracks: list[Track], results: dict[str, Measurement], state_dir: Path, *,
                      providers: list[Any], client: httpx.AsyncClient, use_genre: bool,
                      remeasure: bool = False, say: Callable[[str], None] = print) -> None:
    """Measure every track without a saved result (all of them with
    ``remeasure``), saving after each one."""
    todo = [t for t in tracks if remeasure or t.key not in results]
    for i, track in enumerate(todo, 1):
        genre = UNKNOWN
        old = results.get(track.key)
        if use_genre:
            if old is not None and old.genre != UNKNOWN:
                genre = old.genre
            else:
                try:
                    genre = await lookup_genre(track, client)
                except LookupFailed as exc:
                    log.warning("genre lookup failed for %s: %s", track.label, exc)
        m = await measure_track(track, providers, client, genre)
        results[track.key] = m
        save_results(state_dir, results)
        say(f"[{i}/{len(todo)}] {track.label}: {OUTCOME_LABELS[m.chain_outcome]}"
            f"{' (' + m.chain_source + ')' if m.chain_source else ''} [{genre}]")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="python -m tools.lyrics_coverage", description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--from-cache", action="store_true", help="add every track in the app's lyrics cache")
    ap.add_argument("--listen", type=float, metavar="MINUTES",
                    help="watch the Windows media session for this long (read only) and add tracks heard for 20 s+")
    ap.add_argument("--tracks", type=Path, metavar="FILE", help='add "artist - title" lines from a file')
    ap.add_argument("--no-genre", action="store_true",
                    help="skip the iTunes genre lookup (which sends title and artist to Apple)")
    ap.add_argument("--remeasure", action="store_true", help="measure tracks again even if a result is saved")
    ap.add_argument("--report-only", action="store_true", help="print the report from saved results; no network")
    ap.add_argument("--state-dir", type=Path, default=None,
                    help="where the track list, results and report are kept (default: the Afterglow cache's coverage folder)")
    ap.add_argument("--lyrics-cache", type=Path, default=None, help=argparse.SUPPRESS)
    return ap


async def run(args: argparse.Namespace) -> int:
    state_dir = args.state_dir or default_state_dir()
    tracks, results = load_state(state_dir)
    added: list[Track] = []
    if args.from_cache:
        found = tracks_from_cache(args.lyrics_cache or default_cache_dir())
        print(f"{len(found)} tracks in the lyrics cache")
        added += found
    if args.tracks:
        found = parse_track_lines(args.tracks.read_text(encoding="utf-8"))
        print(f"{len(found)} tracks in {args.tracks}")
        added += found
    if args.listen:
        print(f"listening for {args.listen:g} minutes (read only); play something. Ctrl+C stops early.")

        def heard(t: Track, so_far: list[Track]) -> None:
            print(f"  heard: {t.label}")
            save_tracks(state_dir, merge_tracks(tracks, added + so_far))
        added += await listen(args.listen, heard)
    tracks = merge_tracks(tracks, added)
    if tracks:
        save_tracks(state_dir, tracks)

    if not args.report_only:
        if not tracks:
            print("no tracks: use --from-cache, --listen MINUTES or --tracks FILE", file=sys.stderr)
            return 2
        transport = ThrottledTransport()
        amll = AmllProvider(transport=transport, backoff_s=0.0)
        providers: list[Any] = [amll, LrclibProvider()]
        try:
            async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(REQUEST_TIMEOUT_S)) as client:
                if not args.remeasure and all(t.key in results for t in tracks):
                    print("all tracks already measured (use --remeasure to measure again)")
                else:
                    print("preparing the AMLL index (downloaded once, then cached)...")
                    if not await amll.warm():
                        print("warning: the AMLL index could not be downloaded; AMLL results will show as errors",
                              file=sys.stderr)
                    await measure_all(tracks, results, state_dir, providers=providers, client=client,
                                      use_genre=not args.no_genre, remeasure=args.remeasure)
        finally:
            await transport.close()

    measured = [results[t.key] for t in tracks if t.key in results]
    report = build_report(tracks, measured, provider_names=["amll", "lrclib"],
                          skipped=len(tracks) - len(measured))
    path = state_dir / "report.md"
    state_dir.mkdir(parents=True, exist_ok=True)
    path.write_text(report, encoding="utf-8")
    print()
    print(report)
    print(f"report saved to {path}")
    return 0


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
    args = build_parser().parse_args(argv)
    for stream in (sys.stdout, sys.stderr):  # song names in any script must not crash printing
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
