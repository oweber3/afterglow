# macOS lock-screen probe

Start Afterglow's backend and play a song in Music. Use the URL for the
current lyric window, including its monitor query parameter when present.
For example, with Bubbles and the default backend port, run this from
the repository root:

```sh
probe_dir=$(mktemp -d)
xcrun swiftc -framework AppKit -framework WebKit \
  electron/mac-lockscreen/main.swift -o "$probe_dir/afterglow-lockscreen"
"$probe_dir/afterglow-lockscreen" 'http://127.0.0.1:8765/views/bubbles/'
```

Press Control–Command–Q and leave the display awake. Look for the lyric
panel in the middle of the primary display and watch for a line change.
Unlock to close the probe, or press Ctrl+C in the terminal to stop it.

The helper uses the private SkyLight Space sequence documented by
[SkyLightWindow](https://github.com/Lakr233/SkyLightWindow) (MIT).
It accepts HTTP lyric-view URLs on `127.0.0.1` with an explicit port.
