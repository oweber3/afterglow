# Brief: Afterglow Home window redesign (mock-up only)

## What Afterglow is
A desktop app (Windows + Mac, Electron) that shows the lyrics of the song playing in Apple Music, word by word in time with the singing, full screen on any of your monitors (or in a small floating window). There are 12 "looks" (visual styles for the lyrics): Album, Aura, Bubbles, Cascade, Constellation, Floating, Glass, Kinetic, Lens, Liquid, Neon, Ribbon. Each monitor can show a different look, or be Off. You can peek at web/views/<name>/ to get a feel for a look, but you do NOT need to reproduce them exactly: a convincing, characterful CSS/JS imitation is enough.

The brand mark is the "Eclipse": a dark disc with a thin corona of light around it, amber (#ffb23a) to pink (#ff6281) to violet (#9b57ff). See web/shared/logo/mark.svg and logo.svg.

## The problem
The current Home window (electron/home/renderer/index.html + home.css + look.css) looks generic and AI-made: an off-brand "liquid glass" style, translucent rounded cards with hairline borders everywhere, gradient washes, a huge "Nothing is playing" box as the hero, an all-caps "SCREENS" label, a spaced-out all-caps title, dead grey "Off" tiles, a footer tip. It is bland and has no point of view. The owner wants it to look as professional and confident as a top-tier paid Mac app.

A competitor the owner admires (do NOT copy its look, learn from its discipline): its window is a single calm dark canvas with one soft background gradient that takes its colour from the current style. Each screen has ONE idea: a large serif headline, one or two plain sentences, one white pill primary button and a quiet secondary. A big live preview of the actual lyrics animation does the selling. Home is a full-window live preview of the chosen style with its name, a one-line description, Select, a favourite star, and prev/next arrows; settings live in a small floating bar. Lots of empty space, very few elements, one radius, one button style.

## Information architecture (agreed with the owner)
1. The hero is the LOOK: a big live preview of the selected look, animating made-up sample lyrics (or the current song). Its name, a one-line description, and a way to flip through looks.
2. ONE primary action: "Show lyrics" (starts full screen on the chosen monitors). "Floating lyrics" is a quiet secondary.
3. Now playing is a small strip, not the hero: tiny cover, song title, artist, play/pause/next, thin progress. When nothing plays it is a single quiet line like "Play a song in Apple Music."
4. Screens: a compact control, e.g. "Show on: 1 2 3" toggles; each monitor can have its own look. With one monitor this control disappears. Show the 3-monitor case and let a toggle in the mock-up switch to 1 monitor.
5. All looks are browsable in a gallery (below the hero, or one click away), with favourites.
6. Settings and help: small, quiet icon buttons.
7. No "Press Esc" footer tip. No all-caps labels. Title bar: Windows uses a 40 px overlay title bar with native min/max/close at the top right (leave that area clear); a small app name/mark at top left is fine but optional.

Include a toggle in the corner of the mock-up page (outside the window frame) to switch between states: "Playing" / "Nothing playing", and "3 monitors" / "1 monitor".

## Hard rules
- Read and follow C:/Users/pecka/OneDrive/Documents/GitHub/afterglow-lead/.claude/skills/frontend-design/SKILL.md before designing. Do its two-pass process: write the plan (palette as 4-6 hex values, type roles, ASCII wireframe, principles), critique it against the generic defaults it lists, revise, then build. Put the final plan at the top of your file as an HTML comment.
- BANNED (this is exactly what the owner calls "AI looking"): backdrop-filter glass cards, translucent white-fill cards with hairline borders as the default container, rainbow/purple gradient washes as decoration, all-caps eyebrow labels, letter-spaced caps titles, "01/02/03" numbering, middle-dot meta strings, arrows appended to button text, every element in its own rounded card, the same shadow under everything, hover-lift on every card, scattered fade-in animations, emoji.
- Spend boldness in ONE place (the look preview). Everything else quiet and disciplined. Remove one accessory before finishing.
- Fonts: only these, because the app cannot load web fonts. Bundled files (link them with relative paths from docs/mockups/): ../../electron/settings/renderer/fonts/inter-latin-wght-normal.woff2 (Inter, variable), newsreader-latin-wght-normal.woff2 (Newsreader serif, variable), nunito-latin-wght-normal.woff2, roboto-condensed-latin-wght-normal.woff2, heros-latin-bold.woff2. Or system fonts: "Segoe UI Variable", -apple-system. No Google Fonts or any network request.
- Lyrics and song names must be ORIGINAL and made up (never real song lyrics, artists or album art). Draw any cover art with CSS gradients/shapes.
- Window size: 780 x 640 px (also make sure it holds up resized to ~1100 x 760). Render the window as a frame centred on a neutral page.
- One self-contained HTML file (inline CSS + JS, only the font files above as external assets). Respect prefers-reduced-motion. Visible keyboard focus.
- Copy: plain, short, sentence case, from the user's point of view. Afterglow, not "the app".
- Only create your ONE file named in your task. Do not edit anything else, do not commit, do not touch git.

## Done means
Your file opens in a browser and works: states toggle, looks can be flipped through, the preview animates. In your final message: the file path, your final design plan (5-8 lines), and what you deliberately left out.
