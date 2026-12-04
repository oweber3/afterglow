"""The installed app's backend log file (afterglow/__main__.py add_log_file)."""

from __future__ import annotations

import logging

from afterglow import __main__ as M


def test_the_log_file_is_created_and_rotated(tmp_path, monkeypatch):
    monkeypatch.setattr(M, "LOG_FILE_MAX_BYTES", 2000)
    path = tmp_path / "Logs" / "Afterglow Dev" / "backend.log"  # the folder is made too
    handler = M.add_log_file(str(path))
    assert handler is not None
    log = logging.getLogger("afterglow.test_logfile")
    log.setLevel(logging.INFO)
    try:
        log.info("album art: no artwork from the player for Paper Lanterns")
        handler.flush()
        assert "no artwork from the player" in path.read_text(encoding="utf-8")
        for i in range(200):
            log.info("line %d of made-up filler text to fill the file", i)
    finally:
        logging.getLogger().removeHandler(handler)
        handler.close()
    names = sorted(p.name for p in path.parent.iterdir())
    assert names == ["backend.log", "backend.log.1", "backend.log.2"]  # capped: two old files kept
    assert all(p.stat().st_size <= 2200 for p in path.parent.iterdir())


def test_no_path_no_file_and_a_bad_path_is_skipped(tmp_path):
    assert M.add_log_file(None) is None and M.add_log_file("") is None
    blocker = tmp_path / "file"
    blocker.write_text("x")
    assert M.add_log_file(str(blocker / "backend.log")) is None  # a file where the folder should be
