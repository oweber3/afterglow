# Lyric display delay tests

Automated check of the app's own lyric timing: how long after a word's true start time each lyric view actually shows that word. Two commands, both against the mock feed on port 8901 (started and stopped by the script, by PID).

```powershell
cd tests\latency
npm install            # once; Chromium comes from `npm run setup` if it is missing
npm test               # steady-state delay per view and per word
npm run chain          # mock control -> view: seek, pause/resume, track change
```

On a Mac:

```sh
cd tests/latency
npm ci
npx playwright install chromium
npm test
```

Both **must run headed** (they open real Chromium windows at 2560x1440) on an otherwise quiet machine: close other apps, do not touch the mouse, and do not run other Afterglow tasks at the same time. A headless browser runs `requestAnimationFrame` on a timer and says nothing about real frame timing. Every run prints the frame rate the page saw (median fps, p99 and worst frame gap) so you can tell whether the machine was quiet; a worst gap of tens of milliseconds means the numbers are polluted. `npm test` also counts the frames the page ran per second of recording: under 30 (the window was covered, the display went to sleep, or the machine was busy) marks the view `STARVED`, its numbers are unusable and the exit code is 2. Seen on this project: a starved run showed every view 200 to 600 ms late.

## Options

| Option | Meaning |
|---|---|
| `--views a,b` | only these views (kinetic, bubbles, constellation, ribbon, neon, cascade); default all six |
| `--seconds N` | minimum recording time per view and track (default 60). Mock tracks are 66 s and 70 s, so one pass of each track already covers it; longer plays the track again |
| `--tracks 0,1,2` | mock tracks to play (default all three: track 0 is line-synced, 1 and 2 are word-synced) |
| `--fps-cap Q` | appends the query `Q` (for example `fps=0`) to every view URL, for the frame-cap work |
| `--repeats N` | chain only: trials per case (default 5) |
| `--json path` | where to save the raw results (default `%TEMP%\afterglow-latency-<kind>-<time>.json`) |

Exit code: 0 all measured views pass, 1 a view failed the bar, 2 the test itself broke or a view was starved.

## What `npm test` measures

For every word of a word-synced mock track (real per-word times in the `lyrics` message, `line.words[i].start_ms`, **without** the visual lead of `web/shared/timing.js`), and for the first word of every line of the line-synced mock track (track 0; only a line's start is a true time there, the later words are the views' own estimate):

    song = song position (+ lyrics_offset_ms, 0 here) at the first frame where the view shows the word  -  its true start
    view = song + the built-in lead (LYRICS_LEAD_MS in web/shared/client.js, 80 ms, for synced lyrics)

A **positive** number means late, a **negative** number early. `song` is what a listener would see if the song position were exact: since the built-in lead, about 80 ms early on purpose (see the main README, "Lyric timing end to end"). `view` is the view's own delay against the lyric position it is given; the pass bar applies to it, so changing the built-in lead never makes a view fail. The views also start words after the first slightly ahead (40 ms for real word times), so small negative `view` values are normal.

Rows per view: `word` (every word of the word-synced tracks: the pass bar), `word-first` (the first word of each of their lines) and `line-first` (the first word of each line of the line-synced track). The last two are for information: a new line's entrance animation makes it later than the words inside a line in most views (about +45 to +75 ms, neon about +8).

Clock and position: an observer script injected before the view loads (Playwright `addInitScript`; the views are not edited) taps the page's own WebSocket, so it sees the same messages the view sees, and computes the song position the way `web/shared/client.js` does: `position_ms + (Date.now() - sampled_at_ms) * rate` while playing, plus `lyrics_offset_ms` (but not the built-in lead). It wraps `requestAnimationFrame` and, right after the view's own frame callback has run, reads what the view has put on screen. So the unit is "the frame in which the view updated its output"; the extra time until the monitor shows that frame (one refresh, a few ms at 240 Hz) is not included. The client's position guard (which only matters after the position moves backward) is not replicated.

"Shown" per view (a word counts when it is the current word or lit, **and** clearly visible, meaning its effective opacity is at least 0.5, the product of the opacities of the element and all its parents):

| View | Signal read |
|---|---|
| kinetic | a row in `#words` with inline opacity >= 0.5 and scale >= 0.45 (the current word is slot 0, scale 0.6 to 1; earlier words sit at <= 0.29). Matched on the word text only |
| constellation | canvas: `CanvasRenderingContext2D.fillText` is hooked; the current word is the label drawn in bold (weight 700) at `globalAlpha` >= 0.5 (earlier words are weight 500). Matched on the word text only |
| ribbon | `.word` in a `.line` whose first letter has class `c` (being sung) or `d` (sung) and the line's effective opacity (line x `#root`) >= 0.5 |
| neon | `.w` in a `.sign` whose `.lit` stack has effective opacity >= 0.5 |
| cascade | `.tok` in a `.line` with effective opacity >= 0.5 |
| bubbles | `span.w` in a `.bubble` with effective opacity >= 0.5 (unsung words sit at 0.24) |

For views that expose the line and the word's position (ribbon, neon, cascade, bubbles) a word is matched by line, index and text. Kinetic and constellation only show the current word's text, so a word whose text also occurs within 1.5 s elsewhere in the track is skipped (counted as ambiguous, not as a miss). A word is matched in the window from 300 ms before to 2500 ms after its start; a word never seen in that window is counted under `never`.

Pass bar (never loosened): |median| <= 50 ms and 95th percentile < 120 ms of `view`, over all measured words of the word-synced tracks. Columns: `words` (the row), `n` measured, `lead` (the built-in lead added), `song median` / `song p95`, `view median` / `view p95` (nearest rank), `worst` (`view`), `never`.

Because the fade-in of a word counts (a word is "clearly visible" at opacity 0.5), a view whose entrance animation takes 80 ms to reach half opacity shows that in its median. That is intended: it is the delay a person sees.

## What `npm run chain` measures

The full chain: HTTP `POST /mock/control` -> the mock changes state and sends `playback` / `track` / `lyrics` -> the view's WebSocket -> the view's next frame. The clock starts just before the HTTP request (Node's `Date.now()`, the same clock as the page's). 5 trials each (default), median and worst reported, target: median under 250 ms.

- **seek**: while playing, jump to 25% into a word in the middle of a line (words with unique text, picked spread over the track so each seek lands in a different line); time until the view shows that word.
- **resume**: pause 450 ms before a word, wait 1.5 s, resume. Reported relative to the moment the word is due (450 ms after the request), so it includes the view's own lead and entrance, as in the steady test.
- **track**: switch from one word-synced track at 0 to the other; reported relative to the moment the new track's first word is due (its start time after the request). It waits for the first lyric word (8 to 10 s), so each trial is slow.

A trial where the target word was already visible before the action is dropped as invalid; a word not shown within 3 s after it was due is counted as lost and fails the view.

## What this does not measure

This measures the app's own display delay against the lyric file's timestamps. It does **not** say whether those timestamps match the singing: a lyric file can be a few hundred milliseconds off the recording, and nothing here listens to audio. That needs audio alignment, a separate later project. It also does not include the music app's own reporting latency (how stale the position the backend reads is); the mock reports exact positions. How the lyric sources compare with each other is measured by `tools.lyric_source_offsets` (main README, "Lyric timing end to end").
