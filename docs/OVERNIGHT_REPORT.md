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

## Checked

- **Tests:** they pass on `develop`: Python 645, JS 565, desktop app 387.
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

Suggested for the next night: speed and power use, lyric sync accuracy, and a full bug hunt.
