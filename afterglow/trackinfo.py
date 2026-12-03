"""Pure helpers for cleaning up track metadata."""

from __future__ import annotations

import hashlib
import re

# Apple Music for Windows sometimes reports "Artist — Album" in the artist field
# and leaves the album field empty. Only split on long dashes surrounded by
# spaces so names like "Jay-Z" or "Twenty One Pilots - Live" style hyphens are
# left alone.
_ARTIST_ALBUM_SEP = re.compile(r"\s+[—–]\s+")


def split_artist_album(artist: str, album: str) -> tuple[str, str]:
    artist = (artist or "").strip()
    album = (album or "").strip()
    if album:
        return artist, album
    parts = _ARTIST_ALBUM_SEP.split(artist, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return parts[0].strip(), parts[1].strip()
    return artist, album


def track_id(title: str, artist: str, album: str) -> str:
    """Stable id from title + artist + album.

    Duration is deliberately excluded: Apple Music can report a placeholder
    duration and correct it later, which must not look like a new track.
    """
    key = "\x1f".join(s.strip().casefold() for s in (title, artist, album))
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
