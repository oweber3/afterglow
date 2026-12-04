# Overnight report: 4 December 2026

Everything below is merged into the local `develop` branch. Nothing has been pushed or released. Your monitors stayed off all night: nothing launched the app or any full-screen window.

## What's new

1. **Explicit songs get the right lyrics (#8).** Explicit versions no longer show censored ("clean") lyrics, and clean versions still get the censored ones. Sound cues like `*sigh*` or `*oh*` are not mistaken for bleeped words.
2. **Lens redesign.** The lyrics sit on a glass card that slowly drifts and tilts in 3D (inspired by verci.xyz). Only the line being sung lights up; the lines below stay dim. Lines keep their lit colour as they roll up. The song and artist are at the top. Six options: rotation, speed, tilt, highlight colour, glass or clear card, and song card on or off.
3. **Every view got a song card and look options.** Album, Bubbles, Cascade, Constellation, Kinetic, Neon and Ribbon each got a song/artist card designed for that view, plus 9–13 look options each (colours, sizes, speeds, effects, layout). Kinetic's look is unchanged by default, as you asked before.
   - Neon (a hanging neon sign) and Ribbon show their card by default.
   - For the others, turn the card on under that view's options.
4. **New view: Aura.** Soft colours from the album art drift behind big, calm lyrics. It comes right after Lens when you cycle views, and it's also in the tray and the home window.
5. **Floating lyrics.** A small see-through window that stays on top while you work.
   - **Ctrl+Alt+L** opens it. You can also open it from the tray or the home window's button.
   - **Ctrl+Alt+T** turns click-through on or off. Click-through lets you click the things underneath the window.
   - Its size, opacity and "open when Afterglow starts" are in its settings.
6. **Settings.** All 86 new options are in the settings window (Ctrl+Alt+S), grouped under each view, and in each view's quick panel (the gear button).
7. **Lyrics stay in time in more situations.** A new test replays 21 tricky cases (late start, scrubbing, pauses, skips, Apple Music going quiet, PC sleep, clock changes) and measures how far off the lyrics are.
   - **PC clock change:** the lyrics used to be wrong for about 23 seconds after the clock moved (for example a time sync). Now it's under 0.2 seconds.
   - **Waking from sleep:** about 23 seconds wrong before, about 1.6 seconds now.
   - **Starting Afterglow just after pressing play or seeking:** lyrics no longer run a second early for up to a minute.
   - **The same song returning after a short gap:** the lyrics carry on instead of restarting.
   - Everyday playback, including your own recorded Apple Music sessions, replays exactly as before.
8. **Bug hunt: 10 fixes.**
   - Settings previews now show the look options you pick.
   - Neon's sign no longer runs off the screen with long titles.
   - Bubbles' Wide chat fits portrait screens.
   - Ribbon's card fits after a font change.
   - Aura says when a song is instrumental or has no lyrics.
   - "At start" song cards come back when a song repeats.
   - Floating lyrics opens on the first launch after setup and remembers a last-second move.
   - Settings greys out Alignment when only Album is showing.
   - Lens wraps very long words instead of cutting them off.

   It also tried every option value in every view, and 60 song changes per view, and found no errors or memory growth.

## Checked

- **Tests:** they pass on `develop`: Python 683, JS 582, desktop app 392.
- **By eye:** I checked Lens, Aura, Neon, Constellation and Ribbon in a hidden browser against the test feed. Lens went back once for readability fixes before it was merged.
- **Review:** a different model reviewed the whole night's changes. It found one bug, short sound cues counted as bleeps, which is now fixed. Everything else checked out: packaging, the message format, floating-window safety, and that you can always get out of click-through.

## Not checked (needs you)

1. Run the app, then:
   - try the floating lyrics window (Ctrl+Alt+L, then Ctrl+Alt+T for click-through);
   - open Settings and look through the new per-view options;
   - cycle a monitor to Aura and to Lens.

   None of this could run on screen tonight.
2. Look at each view's new song card and options and tell me what you don't like.
3. When you're happy, say so and I'll push `develop`. To release, ask for a release.

## Ideas from the research (not built yet)

- **Translated or romanised lyrics under the original:** the lyrics source already provides them.
- **A live preview of every view in Settings:** no music needed.
- **A "why are there no lyrics?" helper:** checks the usual reasons in one place.

## Left for you to decide

- **Bubbles' "Lively" bounce** with the curl tail and big text can touch the screen edge for a moment. Fixing it changes how the bounce looks.
- **Lyrics in right-to-left languages** (for example Arabic or Hebrew) only get correct text direction in Lens so far.
- **Lyric views covered by another window** keep drawing in the background. This was already the case before tonight. Changing it saves power but needs testing on your monitors.
- **Sync after sleep and clock changes** can only be fully confirmed with real Apple Music. If you notice lyrics off after waking the PC, tell me.

Suggested for the next night: speed and power use (measured on screen, so it needs your monitors on), and translated lyrics.
