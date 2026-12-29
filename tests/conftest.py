"""Shared pytest setup."""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _no_online_artwork_lookups(monkeypatch):
    """Keep engine tests offline even with motion artwork on by default.
    Tests that exercise artwork supply their own fetchers or HTTP clients."""
    from afterglow.engine import Engine

    async def no_cover(self, key, title, artist, album, duration_ms):
        return None

    async def no_motion(self, title, artist, album, duration_ms):
        return None

    monkeypatch.setattr(Engine, "_default_cover_fetch", no_cover)
    monkeypatch.setattr(Engine, "_default_motion_fetch", no_motion)
