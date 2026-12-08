# Audit fixes: paused 2026-12-08

The owner paused the audit work on the laptop again to save cost. Batch 1
(player-keyboard, site, media, settings, lyric-states) is already in `develop`.

Process used: DeepSeek fixers, one Codex GPT-6.1 Terra (high) review per round,
accept when no P1/P2 remain, lead re-runs all three suites before pushing.

## Batch 2: `fix/audit-batch-2`

`fix/audit-batch-2` merges credits (which carries home-looks and licensing), lyrics-matching,
shared-controls and tests onto `develop` at b50bcae. Merge it into `develop` like any other branch.

`develop` had a new first-run setup (the setup-room-look and keep-home-open work), and it
conflicted with home-looks' setup edits. The lead kept develop's setup, meaning the look step,
the screens lead text and the step CSS. Home-looks' disabled arrow styling, `lookFor` and the
`previewNote` "starting" overlay were kept. Re-check AG50, which covers short setup windows
and tip cards, against the new setup.

fix/docs is NOT in batch 2. It waits for fix/windows-lifecycle.

## Ready to merge (reviewed, no P1/P2, suites passed; on GitHub)

| Branch | Head | Rows | Merge notes |
|---|---|---|---|
| fix/lyrics-matching | ec9d627 | AG13-15, AG46, AG62, AG63 | |
| fix/licensing | 0cfe3e4 | AG21 notices | |
| fix/home-looks | 9f73f99 | AG07, AG50-52 | base 983b2e0; touches electron/main.js |
| fix/credits | 3dc3eb4 | AG70 | contains home-looks + licensing + develop; merge after them (or instead of them) |
| fix/shared-controls | 7336174 | AG64, AG65 | AG47 was reverted out of it on purpose |
| fix/tests | 4c05770 | AG76, AG78, AG79 | pytest ~80 s now |
| fix/docs | d393391 | AG12, AG48, AG66-68, AG72 | merge AFTER fix/windows-lifecycle: it documents next-launch updates and uninstall removing a pending update |

## Not finished (pushed as-is, NOT merge-ready)

Uncommitted edits from the stopped fixers stay only in the laptop's T3 worktrees.

| Branch | Head | Left to do (last Terra review) |
|---|---|---|
| fix/windows-lifecycle | d063366 | AG02/10/11/41/73 + uninstall cleanup. Round 3 needed: (1) keep the failed-attempt record until a launch confirms the new version (marker deleted at spawn today, updates.js ~917); (2) Windows Restart now: check the installer exists before shutdown, listen for electron-updater `error`, watchdog if the app does not quit (~925); (3) hash and spawn a private mkdtemp copy of the installer (~863-910); (4) Mac must also install on next launch, not in beforeQuit (~593), and drop the Mac-only "installs when Afterglow quits" text in settings.mjs. |
| fix/release | 4defeaa | AG08/09/74/75. Round 7 needed: attach-intel manifest swap must keep the old latest-mac.json on GitHub (rename to .previous, rename .incoming in, verify, then delete), re-read after uncertain API results, start-of-run repair from .previous/.incoming; same temp-name approach for the Intel zip; docs must not over-claim. Do one real dry run of the asset rename on GitHub. |
| fix/long-lyrics-a | 492a983 | AG25-28. Round 3 needed: Map/Bubbles windows pick rows from the last started word, so words sharing one timestamp skip rows (use time-based line progress); a long backing vocal can push Bubbles' main sung row out of view; round the clipped bubble's top edge. |
| fix/long-lyrics-b | 706a305 | AG29-31. Round 3 needed: the same shared-timestamp row/page skipping in Constellation (constellation.js ~401, fade measured from page change), Notifications windowRows (plan.js ~383, incl. split long words) and Liquid scrollAt partial groups (stanza.js ~376); Ribbon should cap the lift only when a row above exists. Ideally one time-based progress helper shared with long-lyrics-a. |
| fix/packaging-hardening | d602584 | AG81, AG82. Round 2 needed: CSP is skipped for `/Views/...` on Windows (case-insensitive paths, server.py ~65): decide by the resolved file, test mixed case and encoded paths; optional IPv6 ws source. |
| fix/desktop-a11y | (none) | AG37-39, AG53-55, based on fix/credits. First pass was stopped; edits only in the laptop worktree. |
| fix/corner-cursor | (none) | Owner bug: over the corner capsule (looks grid + gear) in every look the cursor flickers between pointer and arrow. Suspects: idle-cursor class (web/shared/cursor.js), a drag region, hover changing the hit area. First pass was stopped. |

## Not started

- AG47: lines with equal start times shown together in every look (Kinetic shows both at once, Floating model.js:36, Neon neon.js:389, Ribbon ribbon.js:604, Constellation constellation.js:529, Bubbles active bubble bubbles.js:334). After both long-lyrics branches.
- Look performance AG58-61 and look polish AG80 (after the long-lyrics branches).
- AG77 visual baselines and a CI job (also install Playwright + Chromium so the browser tests run in CI).

## Follow-ups (P3, not blocking)

- player-keyboard: sub-second clips read "0:00 of 0:00" (controlbar.js:686); corner timer can blur a button between Space down/up (viewpreload.js:183).
- lyric-states: Map repaints each minute while paused (map.js:262); back-to-back identical lines read out once; stale frameAt comment (floating/model.js:14); unused `.cur.coming` (floating.css).
- media: artwork late retry used up by a timeout (engine.py:998); closed WinRT thumbnail stream skips online fallback (engine.py:1089); same-duration skip pairs old title with new position (windows/media.py:124); abandoned volume worker can take a live request (volume.py:128).
- settings: escapePending should be a counter (settings/index.js:221); a finite stall can close the window after recovery (index.js:533).
- site: reel briefly blank on slow poster load with reduced motion (style.css:391).
- lyrics-matching: "(Chorus girl)" hidden as a stage word; "(Keep It Clean)" as clean edition; prune race (lyrics.py:828); `Silver - Live at Wembley/London` rejected without duration (lyrics.py:411).
- licensing: offline manifest test; NSIS zlib/libpng, RHash, BLAKE2, PyInstaller bootloader zlib not inventoried.
- credits: notices-open error names the install folder, real path is resources/ (settings.mjs:1468); copyright duplicated in settings HTML and LICENSE.
- home-looks: none left after credits.
- docs: older British spellings at README.md:533/543 and electron/README.md:78/82; lyrics_font row could mention the floating window.
- tests: lyrics_extra has no UI control (add or retire); mock/Hub WebSocket close handshake while streaming; test_drift.py ~10 s; main.js Escape/recovery wiring untested.
- packaging-hardening requests: README Security/HTTP/Test page notes; electron/package.json extraResources copies two build icons (~465 KB).
- release: PR comment coverage; updater-files.mjs --mac-intel CLI now unused.
- Release highlights: add a packaging/highlights.json entry before the next release.
