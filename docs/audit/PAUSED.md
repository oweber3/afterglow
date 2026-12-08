# Audit fixes: paused 2026-12-07

The owner paused the audit fix work on the laptop to save usage. This branch,
`fix/audit-batch-1`, is everything that was finished: five batches, each
reviewed with no P1/P2 left and tested together here. Merge it into `develop`
like any other branch.

## Merged here (done)

| Branch | Rows |
|---|---|
| fix/player-keyboard | player keyboard and control bar rows |
| fix/site | website rows |
| fix/media | AG56, AG57 and the media rows |
| fix/settings | Settings Escape and window rows |
| fix/lyric-states | AG06, AG33-AG36 (every look shows a message, "…" in gaps) |

The single branches are also on GitHub (except fix/lyric-states, which is only
here).

## Started but not finished

Work on these is on the laptop only, in T3 worktrees under
`C:/Users/pecka/.t3/worktrees/afterglow/`. Fixers were stopped mid-round, so
uncommitted edits there are partial; review before reusing them.

| Branch | Last commit | State |
|---|---|---|
| fix/lyrics-matching | 6aaa783 | AG13-15, AG46, AG62, AG63. Round 5 fixed bracketed medleys. Left: `Silver - Live at Wembley / Gold` still matches `Silver` (P2, old bug); nested `(Live at X [Y])` and two place notes no longer match (P3s from round 5). |
| fix/licensing | fa7fec2 | AG21 notices. Left (P2): add StdUtils' Apache Base64 notice to THIRD-PARTY-NOTICES.txt. |
| fix/release | 3bdef32 | AG08, AG09, AG74, AG75. Round 5 was never finished or reviewed. Afterward, CLAUDE.md's release-recovery sentence must describe the draft/promote_tag flow. |
| fix/home-looks | none | AG07, AG50-AG52. Its first pass was never committed. |
| fix/windows-lifecycle | none | AG02, AG10, AG11, AG41, AG73. Its first pass was never committed. |

## Not started

- Desktop lifecycle: AG42-AG44
- Desktop accessibility and copy: AG37-AG39, AG53-AG55
- Docs: AG12, AG48, AG66, AG67, AG68, AG72
- Long lyrics: AG25-AG31 (after lyric-states)
- Look performance: AG58-AG61
- Look polish: AG80
- Shared controls: AG64, AG65
- Other: AG47
- Tests: AG76-AG79
- Packaging: AG81
- Hardening: AG82
- Settings Credits: AG70

The owner's answers to the "waiting" items are in the lead's notes: MIT license;
lyric-state messages as above; updates install on next launch; keep timing
nudges per song; leave titles out of logs; KPoe and NetEase listed on the
privacy page and kept on.

## Follow-ups (P3, not blocking)

- player-keyboard:
  - sub-second clips read "0:00 of 0:00" (controlbar.js:686)
  - corner timer can blur a button between Space down and up (viewpreload.js:183)
  - CI must install Playwright and Chromium so tests/test_controlbar_browser.mjs runs
- lyric-states:
  - Map repaints each minute while paused (map.js:262)
  - back-to-back identical lines are read out once (shared status dedupe)
  - stale `frameAt` comment (floating/model.js:14)
  - unused `.cur.coming` (floating.css:76, 163)
- media:
  - artwork late retry is used up by a timeout (engine.py:998)
  - a closed WinRT thumbnail stream skips the online fallback (engine.py:1089)
  - same-duration skip can pair the old title with the new position (windows/media.py:124)
  - an abandoned volume worker can take a live request (volume.py:128)
- settings:
  - escapePending should be a counter (settings/index.js:221)
  - a finite stall can close the window after the page recovered (index.js:533)
- site: reel briefly blank on a slow poster load with reduced motion (style.css:391)
- lyrics-matching:
  - "(Chorus girl)" hidden as a stage word (lyrics.py:1108)
  - "(Keep It Clean)" treated as the clean edition (lyrics.py:1277)
  - prune race (lyrics.py:828)
- licensing:
  - the offline manifest test checks headings, not bodies (test_notices.py:405)
  - not inventoried: NSIS zlib/libpng, RHash, BLAKE2, PyInstaller bootloader zlib
- tests:
  - test_lights_govee binds a fixed UDP port and fails if suites run at once
  - one unexplained test_lyrics cache failure
  - test_mock status timing (AG76)
