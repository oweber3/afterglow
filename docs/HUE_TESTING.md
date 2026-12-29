# Testing Afterglow with a Philips Hue Bridge

Use a build that includes **Settings → Lights**, on the same home network as your Hue Bridge. Pick one or two color lights you can experiment with and note their original settings in the Hue app.

1. Open **Lights** and choose **Search for Hue Bridge**. Pair the bridge from the list, then press its round button within 30 seconds. If Search comes up empty, try the bridge's LAN address from the Hue app.
2. Use **Identify** on a room, a zone, and an individual color light. Check which lights blink. Select the targets you want to test.
3. Turn **Sync lights** on and play two songs with different album covers. Try Album, Accent and Fixed color, a few brightness levels, and Slow and Fast fades.
4. With **Dim when paused** on, pause and resume. Clear the current track if your player supports it and check that the lights hold their last color.
5. Check that switching sync off, forgetting the bridge, and quitting Afterglow each bring back the lights' original power, brightness and color. Re-enable or re-pair between checks.
6. **Follow the beat.** Play a song with a clear, steady beat and pick **Pulse**. After a few seconds the lights should flash on the beat, at the same moment as the screen's glow, not just after it. Try a slow and a fast song, and a song with a quiet intro (the lights should breathe gently with the music until the drums start). With four or more lights in a room, they take turns. Then try **Color shift**: the colors move one light along every four beats. Turn on **Reduce Motion** under General and check the lights stop moving. Note any light that lags behind the others.
7. With **Colors from: Album**, play a mostly one-color cover with a small bright detail (for example a red title on blue), and a black and white cover. The first should give mostly the main color with one light in the detail's color; the second warm or neutral white, never blue-white.
8. If convenient, unplug only the bridge's network cable during playback. Check that the app still responds, then plug it back in and check that light sync recovers.

Report the Afterglow version, OS, bridge model and firmware, which light models you tried, and what you saw at each step. For a problem, include the shortest steps that reproduce it and any error text shown in Settings. Keep your `config.json` and pairing credentials private.
