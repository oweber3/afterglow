"""Standalone Windows and macOS slider. No Afterglow backend or player controls."""

import ctypes
from contextlib import contextmanager
from pathlib import Path
import queue
import re
import sys
import threading
import time
import tkinter as tk
from tkinter import ttk

import numpy as np

from .dsp import RATE, open_processor
from .models import ROOT

MAC = sys.platform == "darwin"
PLATFORM = "macOS" if MAC else "Windows"
PLAYERS = ("Apple Music", "Spotify")
SAMPLES = {"Glass · centered lead": "glass", "Paper · wide lead": "paper"}
METHODS = {"Adaptive stereo": "adaptive", "Center mask": "mask", "Center cancellation": "center",
           "StemgenRT · vocal specialist (optional)": "specialist"}
if MAC:
    METHODS = {"Apple voice isolation (built in)": "apple", **METHODS}


@contextmanager
def sample_output():
    if MAC:
        from .macos import output
        with output() as stream:
            yield stream.write
        return

    from pycaw.utils import AudioUtilities
    from .windows import Bridge
    bridge = Bridge()
    with bridge.output(AudioUtilities.GetSpeakers().id):
        yield bridge.write


def sample(name, method, level, running, notify):
    import soundfile as sf

    path = Path(__file__).with_name("clips") / f"{name}-before.flac"
    x, rate = sf.read(path, dtype="float32", always_2d=True)
    if rate != RATE or x.shape[1] != 2:
        raise ValueError("Expected a stereo demo at 44.1 kHz")
    with open_processor(method) as dsp, sample_output() as write:
        notify(None)
        while running():
            for i in range(0, len(x), 441):
                if not running():
                    return
                write(np.clip(dsp.process(x[i:i+441], level()), -.8, .8))


class Window:
    def __init__(self, root):
        self.root = root
        self.thread = None
        self.stop = threading.Event()
        self.events = queue.SimpleQueue()
        self.closing = False
        self.level = .25
        self.tick = time.monotonic()
        css = (ROOT / "web/shared/tokens.css").read_text(encoding="utf-8")
        colors = dict(re.findall(r"--ag-([\w-]+): (#[\da-fA-F]+);", css))
        bg, paper, muted = (colors[key] for key in ("canvas", "room-ink", "room-ash"))
        root.title("Vocal Level · Afterglow lab")
        root.configure(bg=bg, padx=26, pady=24)
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.bind("<Escape>", lambda _: self.stop.set())

        def label(text, color=paper, font="TkDefaultFont", **opts):
            widget = tk.Label(root, text=text, anchor="w", justify="left", fg=color, bg=bg,
                              font=font, **opts)
            widget.pack(fill="x")
            return widget

        def select(text, values):
            label(text, muted)
            box = ttk.Combobox(root, state="readonly", values=list(values), width=47)
            box.current(0)
            box.pack(fill="x", pady=(4, 16))
            return box

        label("Vocal Level", font="TkHeadingFont")
        label(f"Afterglow   /   {PLATFORM} experiment", muted).pack_configure(pady=(0, 22))
        self.source = select("Listen to", [*SAMPLES, *PLAYERS])
        self.method = select("Method", METHODS)
        self.readout = label("")
        self.slider = ttk.Scale(root, from_=0, to=100, command=self.change)
        self.slider.pack(fill="x", pady=(8, 4))
        self.slider.set(25)
        label("Reduce vocals                                         Original mix", muted)
        self.status = label("Choose a sample, or start your player first.", muted,
                            wraplength=330, height=3)
        self.status.pack_configure(pady=(12, 8))
        self.action = ttk.Button(root, text="Listen", command=self.toggle)
        self.action.pack(fill="x", ipady=6)
        label("Esc stops playback and restores the player.", muted).pack_configure(pady=(12, 0))
        self.poll()

    def change(self, value):
        self.level = round(float(value))/100
        self.readout.config(text=f"Vocal volume    {self.level:.0%}")

    def toggle(self):
        if self.thread:
            self.stop.set()
            return
        self.stop.clear()
        self.status.config(text="Opening audio…")
        self.action.config(text="Stop")
        self.source.config(state="disabled")
        self.method.config(state="disabled")
        self.thread = threading.Thread(target=self.listen,
                                       args=(self.source.get(), METHODS[self.method.get()]),
                                       daemon=True)
        self.thread.start()

    def listen(self, source, method):
        com = None
        try:
            if not MAC:
                import comtypes
                comtypes.CoInitializeEx(0)
                com = comtypes

            def running():
                return not self.stop.is_set() and time.monotonic()-self.tick < 1

            def notify(_):
                self.events.put(f"Listening to {source}. Move the slider to compare.")

            def level():
                return self.level

            if source in SAMPLES:
                sample(SAMPLES[source], method, level, running, notify)
            elif MAC:
                from . import macos
                self.events.put("Checking the player. Allow System Audio Recording if asked.")
                macos.run(source, method, level, running, notify)
            else:
                from .live import run
                from .windows import target
                run(target(source), method, level, running, notify)
            self.events.put("Stopped.")
        except FileNotFoundError:
            self.events.put(f"Missing audio bridge or model. See the {PLATFORM} setup instructions.")
        except Exception as exc:
            self.events.put(f"Stopped. {exc}")
        finally:
            if com:
                com.CoUninitialize()

    def poll(self):
        self.tick = time.monotonic()
        while not self.events.empty():
            self.status.config(text=self.events.get())
        if self.thread and not self.thread.is_alive():
            self.thread = None
            self.action.config(text="Listen")
            self.source.config(state="readonly")
            self.method.config(state="readonly")
        if self.closing and not self.thread:
            self.root.destroy()
        else:
            self.root.after(60, self.poll)

    def close(self):
        self.closing = True
        self.stop.set()


if __name__ == "__main__":
    if sys.platform == "win32":
        from .windows import recover
        sys.coinit_flags = 0
        ctypes.windll.user32.SetProcessDPIAware()
        recover()
    elif not MAC:
        raise SystemExit("Vocal Level needs Windows or macOS.")
    window = Window(tk.Tk())
    window.root.mainloop()
