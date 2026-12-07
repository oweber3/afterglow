# Mac: Safari against Chrome, standstill run (unfinished)

A separate run from the Chromium numbers in [../results.md](../results.md). It was made by Mistral Vibe on the owner's M2 Air, on AC power, one view at a time, full screen (Safari full screen, Chrome `--kiosk`), at `?quality=full`, 20 s settle, then 30 s of whole-GPU sampling (`ioreg` Device Utilization %) and two `top` CPU samples (15 and 40 rows).

- `results.tsv`: the 10 rows that finished (header added; columns are as the script wrote them at the time).
- `ag_run.sh`, `ag_check.py`: the harness and the screenshot check, as left in /tmp. The script is newer than the data: it writes 9 columns (adds the screenshot verdict and the frontmost app), the rows here have 7 of those.
- Screenshots are not committed: they are 1-11 MB each and the album ones show real album art.

## Not trustworthy yet

- Only 10 of the planned 20 runs exist: cascade run 2, glass and kinetic were never measured.
- `album chrome 2` and `cascade chrome 1` have **0.0** browser CPU: no Chrome process was matched in that sample, so those CPU figures are unusable (their GPU figures look normal).
- WindowServer sat at 35-47 % on most rows, so the machine was busy.
- Vibe's last message said an earlier pass "measured the wrong window on several runs"; the screenshots all pass `ag_check.py`, but `album safari 2` looks noticeably different from the others.
- No summary was written.
