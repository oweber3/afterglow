"""Windows-only experiment. Never change master volume, mute, or device routing."""

import ctypes as ct
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
import subprocess
import sys
import time

import numpy as np

from .models import CACHE

# Below the quantization step of a 24-bit DAC, still representable as float32.
TRIM = ct.c_float(1e-9).value
PEAK_LIMIT = .5
PLAYERS = ("Apple Music", "Spotify")


def checked(result):
    if result < 0:
        raise RuntimeError(f"WASAPI failed (0x{result & 0xffffffff:08x})")
    return result


@contextmanager
def audio_thread():
    """Ask MMCSS to schedule only this thread for the duration of playback."""
    avrt = ct.WinDLL("avrt")
    join = avrt.AvSetMmThreadCharacteristicsW
    join.argtypes = [ct.c_wchar_p, ct.POINTER(ct.c_ulong)]
    join.restype = ct.c_void_p
    leave = avrt.AvRevertMmThreadCharacteristics
    leave.argtypes = [ct.c_void_p]
    # A disabled scheduler returns NULL. Keep the usual dropout checks either way.
    handle = join("Audio", ct.pointer(ct.c_ulong()))
    try:
        yield
    finally:
        if handle:
            leave(handle)


class Bridge:
    def __init__(self):
        self.dll = ct.WinDLL(str(CACHE / "tap.dll"))
        self.dll.openOutput.argtypes = [ct.c_wchar_p]
        self.dll.startTap.argtypes = [ct.c_uint32]
        self.dll.stopTap.restype = self.dll.closeOutput.restype = None
        for function in (self.dll.readTap, self.dll.render):
            function.argtypes = [ct.c_void_p, ct.c_uint32]
        self.buffer = np.empty((4410, 2), "f")

    @contextmanager
    def capture(self, pid):
        checked(self.dll.startTap(pid))
        try:
            yield
        finally:
            self.dll.stopTap()

    @contextmanager
    def output(self, device):
        with audio_thread():
            checked(self.dll.openOutput(device))
            try:
                yield
            finally:
                self.dll.closeOutput()

    def read(self):
        frames = checked(self.dll.readTap(self.buffer.ctypes.data, len(self.buffer)))
        return self.buffer[:frames]

    def write(self, x):
        x = np.ascontiguousarray(x, dtype="f")
        if x.ndim != 2 or x.shape[1] != 2 or not np.isfinite(x).all():
            raise ValueError("Invalid stereo output")
        return checked(self.dll.render(x.ctypes.data, len(x)))


def matches(player, executable, app_id):
    if player == "Apple Music":
        return app_id.casefold().startswith("appleinc.applemusicwin_")
    return player == "Spotify" and executable.casefold() == "spotify.exe"


@dataclass
class Session:
    device: str
    pid: int
    control: object
    channels: object

    @property
    def identity(self):
        return [self.device, self.pid, self.control.GetSessionInstanceIdentifier()]

    @property
    def marker(self):
        # A session identifier can survive a player restart. Store no path,
        # PID, title or audio, just a one-byte flag under a hash of that key.
        key = self.device + "\0" + self.control.GetSessionIdentifier()
        return CACHE / ("vocal-" + hashlib.sha256(key.encode()).hexdigest() + ".recovery")

    def gains(self):
        return tuple(self.channels.GetChannelVolume(i) for i in range(2))

    def master(self):
        from pycaw.api.audioclient import ISimpleAudioVolume

        return self.control.QueryInterface(ISimpleAudioVolume)

    def ready(self):
        master = self.master()
        return (self.control.GetState() == 1 and not master.GetMute() and
                master.GetMasterVolume() > 0 and self.channels.GetChannelCount() == 2 and
                self.gains() == (1., 1.))

    def trim(self):
        if not self.ready():
            raise RuntimeError("Need one playing, unmuted stereo session with normal channel balance.")
        set_stereo = ct.WinDLL(str(CACHE / "tap.dll")).setStereo
        set_stereo.argtypes = [ct.c_void_p, ct.c_float]
        checked(set_stereo(self.channels, TRIM))
        self.check()

    def check(self):
        if self.gains() != (TRIM, TRIM) or self.control.GetState() != 1:
            raise RuntimeError("The player stopped or its session changed.")

    def restore(self):
        # A user or the player might have changed a channel independently.
        for _ in range(5):
            for i in range(2):
                try:
                    if self.channels.GetChannelVolume(i) == TRIM:
                        self.channels.SetChannelVolume(i, 1., None)
                except Exception:  # COMError on Windows, possibly a disconnected endpoint
                    pass  # still attempt the other channel
            try:
                if TRIM not in self.gains():
                    return
            except Exception:
                pass
            time.sleep(.05)
        raise RuntimeError("Could not verify audio recovery. Check Windows Volume Mixer.")


def sessions(player=None, pid=None, *, recovery=False):
    import psutil
    from comtypes import CLSCTX_ALL
    from pycaw.api.audioclient import IChannelAudioVolume
    from pycaw.api.audiopolicy import IAudioSessionControl2, IAudioSessionManager2
    from pycaw.utils import AudioUtilities
    from afterglow.platform.windows.volume import _app_id

    devices = AudioUtilities.GetDeviceEnumerator().EnumAudioEndpoints(0, 1)
    for i in range(devices.GetCount()):
        device = devices.Item(i)
        manager = device.Activate(IAudioSessionManager2._iid_, CLSCTX_ALL, None)
        items = manager.QueryInterface(IAudioSessionManager2).GetSessionEnumerator()
        for j in range(items.GetCount()):
            control = items.GetSession(j).QueryInterface(IAudioSessionControl2)
            owner = control.GetProcessId()
            if not owner or owner == os.getpid() or control.GetState() == 2:
                continue
            if not recovery and control.GetState() != 1:
                continue
            if pid is not None:
                if owner != pid:
                    continue
            elif not recovery:
                try:
                    if not matches(player, psutil.Process(owner).name(), _app_id(owner)):
                        continue
                except psutil.Error:
                    continue
            yield Session(device.GetId(), owner, control, control.QueryInterface(IChannelAudioVolume))


def target(player):
    recover()
    found = list(sessions(player))
    if len(found) != 1 or not found[0].ready():
        raise RuntimeError(f"Play {player} through one unmuted stereo output and try again.")
    return found[0]


@contextmanager
def marker_lock(path):
    import msvcrt

    # The OS releases the lock if the guard dies, including on hard kill.
    with path.open("a+b", buffering=0) as file:
        file.seek(0)
        msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        if path.stat().st_size == 0:
            file.write(b"1")
            os.fsync(file.fileno())
        yield


def recover():
    pending = set(CACHE.glob("vocal-*.recovery"))
    if not pending:
        return 0
    count = 0
    for session in sessions(recovery=True):
        path = session.marker
        if path not in pending or session.channels.GetChannelCount() != 2:
            continue
        try:
            with marker_lock(path):
                if TRIM in session.gains():
                    session.restore()
                    count += 1
            path.unlink(missing_ok=True)
        except PermissionError:
            continue  # another running demo holds the marker
    return count


def packet(raw):
    """Reject a volume transition or a second untrimmed stream BEFORE scaling."""
    peak = np.max(np.abs(raw))
    if not np.isfinite(peak) or peak > TRIM:
        raise RuntimeError("Unexpected input level. Stopped for safety.")
    return raw / TRIM


def guard():
    """Separate console-free process. Hold an independent interface before arming."""
    import msvcrt

    identity = json.loads(sys.stdin.buffer.readline())
    session = next(s for s in sessions(pid=identity[1]) if s.identity == identity)
    path = session.marker
    with marker_lock(path):
        if not session.ready():
            raise RuntimeError("Session changed during setup")
        supervise(session, msvcrt.get_osfhandle(sys.stdin.fileno()))
    path.unlink(missing_ok=True)


def supervise(session, pipe):
    handle = ct.c_void_p(pipe)
    available = ct.c_ulong()
    peek = ct.WinDLL("kernel32").PeekNamedPipe
    try:
        # Only the guard can initiate attenuation. A suspended client cannot
        # accidentally re-apply it after our timeout or exit.
        session.trim()
        print(os.getpid(), flush=True)
        deadline = time.monotonic() + 1.5
        while time.monotonic() < deadline:
            if not peek(handle, None, 0, None, ct.byref(available), None):
                break  # worker died, pipe closed
            if available.value:
                os.read(sys.stdin.fileno(), available.value)
                deadline = time.monotonic() + 1.5
            time.sleep(.02)
    finally:
        session.restore()


@contextmanager
def protected(session):
    # Do not trim until another process has the exact session open. Each side
    # can restore independently, including after a hard kill of the other.
    child = subprocess.Popen([sys.executable, "-m", "tools.vocals.windows"],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             creationflags=subprocess.CREATE_NO_WINDOW, bufsize=0)
    armed = False
    try:
        child.stdin.write((json.dumps(session.identity) + "\n").encode())
        ack = child.stdout.readline()
        if not ack:
            raise RuntimeError("Could not arm sound recovery.")
        armed = True
        session.check()
        yield child, int(ack)
    finally:
        try:
            if armed or child.poll() is not None:
                session.restore()
        finally:
            child.stdin.close()
            child.stdout.close()
            result = child.wait(timeout=3)
            if result or TRIM in session.gains():
                session.restore()


if __name__ == "__main__":
    sys.coinit_flags = 0
    if "--restore" in sys.argv:
        print(f"Restored {recover()} matching session(s).")
    else:
        guard()
