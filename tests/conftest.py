"""Shared pytest setup."""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _no_online_motion_lookups(monkeypatch):
    """Keep engine tests offline even with motion artwork on by default."""
    from afterglow.engine import Engine

    async def no_motion(self, title, artist, album, duration_ms):
        return None

    monkeypatch.setattr(Engine, "_default_motion_fetch", no_motion)


@pytest.fixture(autouse=True)
def _no_online_cover_lookups(monkeypatch):
    """An engine made without a cover_fetcher would look songs up on the
    iTunes Search API (afterglow/coverlookup.py): in tests it finds nothing,
    offline. Tests of the lookup pass their own fetcher."""
    from afterglow.engine import Engine

    async def none(self, key, title, artist, album, duration_ms):
        return None

    monkeypatch.setattr(Engine, "_default_cover_fetch", none)


@pytest.fixture(autouse=True)
def _no_online_tempo_lookups(monkeypatch):
    """The audio stream would ask Deezer for each song's tempo
    (afterglow/tempolookup.py): in tests it finds nothing, offline. Tests of
    the lookup use their own transport."""
    from afterglow.tempolookup import TempoFinder

    async def none(self, title, artist, album, duration_ms):
        return None, 60.0

    monkeypatch.setattr(TempoFinder, "_lookup", none)
