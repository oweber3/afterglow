# Testing Afterglow with a Govee light

Use a build that includes the **Govee** section in **Settings → Lights**. The computer and the Govee light must be on the same home Wi-Fi network. Before you start, note the light's colour and brightness in the Govee Home app so you can check that they come back.

1. In the **Govee Home** app, open the light, tap the settings (gear) icon and switch on **LAN Control**. If the switch is missing, unplug the light, plug it back in, wait about 30 minutes, and look again. Govee says to contact their support if it still doesn't appear.
2. In Afterglow, open **Settings → Lights** and press **Scan** under **Govee**. The light should appear within a few seconds, for example "Govee Floor Lamp" with its model (such as H6076) and address. If Windows asks whether Afterglow may use the network, allow it on **private networks**: the light's replies are blocked otherwise.
3. If nothing shows up, the page tells you to check LAN Control. Check the app setting again, check the light is on the same Wi-Fi as the computer and not on a guest network, and scan again.
4. Switch on **Follow the music** for the light, then turn on **Sync lights**. Play two songs with different album covers. The light should change to each song's main colour within a second or two. Try **Album**, **Accent** and **Fixed** colours and a few brightness levels. (Fade speed only affects Hue lights.)
5. With **Dim when paused** on, pause and resume. The light should dim, then come back.
6. Check that each of these brings back the light's original colour, brightness and on/off state: switching **Follow the music** off, switching **Sync lights** off, and quitting Afterglow. Switch them back on between checks.
7. If convenient, unplug the light during playback for a minute, then plug it back in. Afterglow should carry on without errors, show "Not answering right now" while the light is away, and pick the light up again by itself.
8. If you also have Philips Hue lights paired, check that both brands follow the music at the same time. With more than one light, each should take a different colour from the cover.
9. Under **Follow the beat**, pick **Pulse** and play a song with a steady beat. After a few seconds the light should brighten on every beat, together with the screen's glow. Then try **Color shift**: with one light, the colour changes every four beats. A light that answers late or skips beats is worth reporting, with its model number. A black and white cover should give white light, not a colour.

Report the Afterglow version, the light's model number (shown under its name, for example H6076), and what you saw at each step. For a problem, include the shortest steps that reproduce it and any message shown on the Lights page. Keep your `config.json` private.
