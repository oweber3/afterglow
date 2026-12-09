# Audit fix handoff (2026-12-07)

The lead session on the owner's laptop picks up from here. The list to fix is in [2026-12-07-ranked.md](2026-12-07-ranked.md): 82 issues (AG01-AG82), checked by Codex Sol against commit `ecc2eec`. Each row gives a priority, a branch group and a size. Its "FALSE or overstated" section lists claims that were dropped; don't fix those.

## Already done
- US English spelling across the app and the website (merged to develop: 43ca672, ecc2eec).
- Verified by the lead: AG01 (clock.py, `max()` of an empty list after `forget_player`; reproduced) and AG07 (`HOME_LOOKS` in electron/home/renderer/model.mjs has 13 entries and no notifications).

## How to run it
- Read CLAUDE.md first. Every rule there applies.
- Fix one branch group at a time on `fix/<group>` (for example `fix/media`, `fix/player-keyboard`), each cut from `origin/develop`. Highs first: AG01-AG07, then mediums, then lows.
- Groups that share files run one after another, never at the same time. See "Branches that share files" in the ranked list. Groups with no shared files can run in parallel.
- No fixer or reviewer agents any more (owner, 2026-12-09): a session fixes a group itself, and starts helper agents only if the owner asks or approves, on a model the owner picks. The earlier fixer runs used DeepSeek V4.1 Flash with Codex Sol reviews; that is history.
- Each fix includes a test that fails before the fix and passes after it. The lead re-runs all three suites before merging:
  - `.venv\Scripts\python -m pytest`
  - `node --test "tests/*.mjs"`
  - `npm test` in electron/
- Commit subjects follow Conventional Commits and are written for users (`fix: ...`).
- This machine is not the lead PC, so it pushes only its own `fix/*` branches, never `develop` or `main`. The PC lead reviews and merges them.
- Don't start the real backend on port 8765. Stop test servers by port. Use headless browsers only.

## Scope rules from the owner
- English only. Drop any RTL, CJK, translation or romanization findings. Remove the README's promise of translation/romanization as part of the docs fixes.
- UI words: say "look" (not "view"), "screen" (not "monitor"), show "Lyrics timing" in seconds, and keep "Favorites".
- No paid services, including code signing.

## Waiting on the owner (skip these items until answered)
1. License (MIT or all rights reserved) and where credits appear: AG21, AG70.
2. Shared behavior for no lyrics, loading and gaps across all looks, plus Notifications in reduced motion: AG06, AG33-AG36. Lead proposal: a short message like Constellation's, dots in gaps like Aura/Glass, and plain lyrics shown as text.
3. When updates install (lead recommends on next launch, not on quit), and whether uninstall removes a pending installer: AG02, AG72, AG73.
4. Tinted or white Settings switches, plus site dark mode and width: AG66, AG69, AG71.
5. Timing nudges per song or per album: AG47, AG67. Song details in logs: AG48.
6. Privacy page: list KPoe/NetEase (lead default) or turn them off by default: AG12.

## Mac-only checks (owner, on the Mac)
- Open at login state on macOS 13+.
- Two screens without serial numbers keep their looks after reconnecting.
- Deny and then allow Music Automation and System Audio Recording, and check that lyrics recover.
