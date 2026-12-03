"""Compatibility shim: Windows monitor detection moved to afterglow/platform/windows/monitors.py.

`import afterglow.monitors` gives that module itself; `python -m afterglow.monitors`
still prints the detected monitors. New code: use afterglow.platform.
"""

import sys

from .platform.windows import monitors as _monitors

if __name__ == "__main__":
    _monitors.main()
else:
    sys.modules[__name__] = _monitors
