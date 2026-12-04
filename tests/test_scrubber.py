"""Apple Music's seek path on Windows (afterglow/platform/windows/scrubber.py),
against a fake automation layer. Never touches the real Apple Music."""

from __future__ import annotations

import asyncio
import sys
import threading
import time

import pytest

if sys.platform != "win32":
    pytest.skip("the Windows UI Automation seek helper", allow_module_level=True)

from afterglow.platform.windows.scrubber import AppleMusicSeeker  # noqa: E402


class FakeSlider:
    def __init__(self, maximum=215.0, read_only=False):
        self.max = maximum
        self.ro = read_only
        self.values = []
        self.stale = False
        self.released = False
        self.threads = set()

    def _touch(self):
        self.threads.add(threading.current_thread().name)
        if self.stale:
            raise OSError("UIA_E_ELEMENTNOTAVAILABLE")

    def value(self):
        self._touch()
        return self.values[-1] if self.values else 0.0

    def maximum(self):
        self._touch()
        return self.max

    def read_only(self):
        self._touch()
        return self.ro

    def set_value(self, seconds):
        self._touch()
        self.values.append(seconds)

    def release(self):
        self.released = True


class FakeAutomation:
    """Hands out `sliders` in turn (None = Apple Music not found); `delay`
    makes each lookup slow, like a real UI Automation tree walk."""

    def __init__(self, *sliders, delay=0.0, fail=False):
        self.sliders = list(sliders)
        self.finds = 0
        self.delay = delay
        self.fail = fail

    def find_slider(self):
        self.finds += 1
        time.sleep(self.delay)
        if self.fail:
            raise OSError("COM failure")
        return self.sliders.pop(0) if self.sliders else None


def seeker_for(automation, **kw):
    return AppleMusicSeeker(automation=lambda: automation, **kw)


def wait_until(check, timeout=2.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.005)
    return False


def test_available_never_blocks_and_learns_in_the_background():
    auto = FakeAutomation(FakeSlider(), delay=0.3)
    s = seeker_for(auto)
    t0 = time.perf_counter()
    assert s.available() is False  # nothing known yet; the lookup runs on the worker
    assert time.perf_counter() - t0 < 0.1
    assert wait_until(lambda: s.available())
    assert auto.finds == 1
    s.close()


def test_available_rechecks_only_after_a_while():
    now = [100.0]
    auto = FakeAutomation(FakeSlider())
    s = seeker_for(auto, clock=lambda: now[0])
    s.available()
    assert wait_until(lambda: s.available())
    for _ in range(5):
        s.available()
    time.sleep(0.05)
    assert auto.finds == 1  # the found slider is kept and reused
    s.close()


def test_slider_missing_or_read_only_or_failing_means_unavailable():
    for auto in (FakeAutomation(None), FakeAutomation(FakeSlider(read_only=True)), FakeAutomation(fail=True)):
        s = seeker_for(auto)
        s.available()
        assert wait_until(lambda: auto.finds >= 1)
        time.sleep(0.02)
        assert s.available() is False
        assert asyncio.run(s.seek(5_000)) is False
        s.close()


def test_seek_sets_whole_seconds_clamped_to_the_slider_on_the_worker_thread():
    slider = FakeSlider(maximum=200.0)
    s = seeker_for(FakeAutomation(slider))

    async def go():
        assert await s.seek(61_234) is True
        assert await s.seek(61_600) is True
        assert await s.seek(999_000) is True
        assert await s.seek(-500) is True

    asyncio.run(go())
    assert slider.values == [61.0, 62.0, 200.0, 0.0]  # half up: 61.6 s -> 62
    assert slider.threads and all(n.startswith("afterglow-uia") for n in slider.threads)
    assert s.available() is True
    s.close()


def test_a_stale_slider_is_found_again():
    old, new = FakeSlider(), FakeSlider()
    auto = FakeAutomation(old, new)
    s = seeker_for(auto)
    assert asyncio.run(s.seek(10_000)) is True
    old.stale = True  # Apple Music restarted or rebuilt its window
    assert asyncio.run(s.seek(20_000)) is True
    assert old.values == [10.0] and new.values == [20.0]
    assert old.released is True
    s.close()


def test_apple_music_gone_makes_seek_fail_and_report_unavailable():
    slider = FakeSlider()
    s = seeker_for(FakeAutomation(slider))
    assert asyncio.run(s.seek(10_000)) is True
    slider.stale = True  # closed, and no new slider to find
    assert asyncio.run(s.seek(20_000)) is False
    assert s.available() is True  # one miss is forgiven (a track change, a rebuilt window)
    assert asyncio.run(s.seek(20_000)) is False
    assert s.available() is False  # two in a row: gone
    s.close()


def test_only_the_newest_of_queued_seeks_is_sent():
    slider = FakeSlider()
    auto = FakeAutomation(slider, delay=0.2)  # the first lookup holds the worker
    s = seeker_for(auto)

    async def go():
        return await asyncio.gather(s.seek(1_000), s.seek(2_000), s.seek(3_000))

    results = asyncio.run(go())
    assert results == [True, True, True]  # superseded ones count as handled
    assert slider.values == [3.0]
    s.close()


def test_the_event_loop_keeps_running_during_a_slow_seek():
    s = seeker_for(FakeAutomation(FakeSlider(), delay=0.3))
    ticks = []

    async def ticker():
        for _ in range(10):
            ticks.append(time.perf_counter())
            await asyncio.sleep(0.02)

    async def go():
        await asyncio.gather(s.seek(5_000), ticker())

    asyncio.run(go())
    gaps = [b - a for a, b in zip(ticks, ticks[1:])]
    assert max(gaps) < 0.15
    s.close()


def test_lookups_back_off_while_apple_music_has_no_slider():
    now = [0.0]
    auto = FakeAutomation()  # never finds one
    s = seeker_for(auto, recheck_s=5.0, clock=lambda: now[0])

    def tick(t):
        now[0] = t
        s.available()
        time.sleep(0.03)

    for t in (0, 5, 10, 15, 20, 25, 30):
        tick(t)
    # misses 1 and 2 at t=0 and 5, then every 10 s, 15 s ...: fewer than one per 5 s
    assert 3 <= auto.finds <= 4
    s.close()


def test_a_seek_that_waited_too_long_is_dropped():
    from afterglow.platform.windows import scrubber

    now = [0.0]
    slider = FakeSlider()
    s = seeker_for(FakeAutomation(slider), clock=lambda: now[0])
    gate = threading.Event()
    s._worker.submit(gate.wait)  # the worker is stuck (a hung UI Automation call)

    async def go():
        task = asyncio.ensure_future(s.seek(10_000))
        await asyncio.sleep(0.02)
        now[0] = scrubber.SEEK_STALE_S + 1  # its caller has long given up
        gate.set()
        return await task

    assert asyncio.run(go()) is False
    assert slider.values == []
    s.close()


def test_a_slider_that_refuses_twice_fails_the_seek():
    class Refusing(FakeSlider):
        def set_value(self, seconds):
            raise OSError("refused")

    s = seeker_for(FakeAutomation(Refusing(), Refusing()))
    assert asyncio.run(s.seek(5_000)) is False
    s.close()


def test_after_close_seeks_fail_and_the_slider_is_released():
    slider = FakeSlider()
    s = seeker_for(FakeAutomation(slider))
    assert asyncio.run(s.seek(5_000)) is True
    s.close()
    assert wait_until(lambda: slider.released)
    assert asyncio.run(s.seek(6_000)) is False
    assert s.available() is True  # last answer; no new lookups are started
    assert slider.values == [5.0]


def test_com_structures_have_the_windows_layout():
    import ctypes

    from afterglow.platform.windows import scrubber

    assert ctypes.sizeof(scrubber._VARIANT) == 24 and scrubber._VARIANT.value.offset == 8
    assert ctypes.sizeof(scrubber._GUID) == 16
    g = scrubber._GUID.parse("{30CBE57D-D9D0-452A-AB13-7AC5AC4825EE}")
    assert (g.Data1, g.Data2, g.Data3) == (0x30CBE57D, 0xD9D0, 0x452A)
    assert bytes(g.Data4) == bytes.fromhex("AB137AC5AC4825EE")
    # The vtable slots used (Windows SDK UIAutomationClient.h); slot 3 of an
    # element is SetFocus, which must never be one of them.
    assert (scrubber._UIA_ELEMENT_FROM_HANDLE, scrubber._UIA_CREATE_PROPERTY_CONDITION) == (6, 23)
    assert (scrubber._EL_FIND_FIRST, scrubber._EL_GET_CURRENT_PATTERN) == (5, 16)
    assert 3 not in (scrubber._EL_FIND_FIRST, scrubber._EL_GET_CURRENT_PATTERN)
