# Eclipse look: the contract between its two tasks

Eclipse is a look made for several screens at once (mock-up: docs/mockups/desk-suite.html; open it in a browser and try every setup). Each screen showing Eclipse gets a **role**:

- `lyrics`: album-coloured space with the eclipse, the current line big in the lower third and the next line under it.
- `space`: the same space with no text.
- `cover`: the cover, title, artist, progress and a level meter, over a darkened version of the space.

The space is one scene in desktop coordinates, so with **flow** on the eclipse can sit across the frame between two screens. With flow off each screen is complete on its own.

Two tasks build it in parallel: **eclipse-wiring** (main process, registration, settings) and **eclipse-view** (web/views/eclipse/). This file is the only thing they share. Neither changes it; ask the lead.

## View name and option

- View name `eclipse`, label `Eclipse`, folder web/views/eclipse/. One-line description for Home/Settings: "Album-coloured space with an eclipse that can cross between your screens."
- One look option, `eclipse_flow`, kind `choice`, values `auto` / `on` / `off`, default `auto`, label "Flow across screens", help "Let the eclipse cross between screens that sit side by side". The view reads it through the shared option store like other views read theirs; when it is missing the view uses `auto`.

## What each Eclipse window is told: the `suite` URL parameter

The main process opens Eclipse windows at the usual address plus `&suite=<encodeURIComponent(JSON)>`:

```json
{
  "v": 1,
  "me": "<monitorId of this window>",
  "screens": [
    { "id": "<monitorId>", "role": "lyrics", "x": 0, "y": 0, "w": 2560, "h": 1440, "tv": false },
    { "id": "<monitorId>", "role": "cover",  "x": 2560, "y": -240, "w": 1080, "h": 1920, "tv": false }
  ]
}
```

- `screens` lists every screen currently showing Eclipse (this one included), with its Electron `display.bounds` in desktop DIP coordinates (x, y may be negative) and its role.
- `tv`: true when the screen looks like a TV (see Roles).
- The URL changes, and so the window reloads, only when this set of screens, their bounds or roles change.
- No `suite` parameter, or one that fails to parse or has `v` other than 1: the view behaves as a single screen with role `lyrics` (this is what a browser or the mock gets).

## Roles (computed in the main process, pure function, tested)

Among the screens showing Eclipse:
1. One screen: `lyrics`.
2. The `lyrics` screen: the primary display if it shows Eclipse and is landscape; otherwise the largest landscape screen (by area); if all are portrait, the largest.
3. The `cover` screen (only when there are 2+ screens): the first portrait screen that is not the lyrics screen; if none, the remaining screen with the smallest area (ties: leftmost).
4. Every other screen: `space`.

`tv` is true when the monitor's name matches `/\b(tv|television)\b|bravia|vizio|hisense|tcl|oled\d/i`, or its physical size is known and its diagonal is 40 inches or more.

## Flow and where the eclipse goes (computed in the view, pure function, tested)

`flow = option === 'on' || (option === 'auto' && no screen has tv && every screen touches another along a shared edge)`. Single screen: always off.

- Flow on: the eclipse sits at the lyrics screen's edge that touches a neighbour, at 42% of the lyrics screen's height, radius 22% of the lyrics screen's height (its glowing ring is about three times wider than the disc, so it crosses the frame). If that neighbour is a `space` screen (preferred), the centre is in the neighbour, 12% of the lyrics screen's width beyond the shared edge. If only a `cover` screen touches it, the centre stays in the lyrics screen, 16% of its width in from the shared edge, so the disc never sits behind the cover.
- Flow off: the eclipse is centred on the `space` screen if there is one (radius 22% of its height), otherwise on the lyrics screen at 50% width, 36% height, radius 16% of its height. The cover screen never has its own eclipse when flow is off.

Every window computes the same answer from the same `suite` data, which is what keeps the screens in step; timing comes from the shared song clock (livePositionMs) like every other view.
