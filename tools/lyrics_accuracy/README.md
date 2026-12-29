# Lyrics accuracy audit

On the 100 held-out recordings, the lookup returned **96 likely matches, up from 94**. Four likely wrong editions fell to zero under the automatic checks. Two of the replacements need human review. One live performance stayed missing. The main timing gain was inside songs already labeled word-synced.

## Results on 27 December 2026

The baseline is `a6af979a` on `develop`. Both versions ran the same four providers against the same cached HTTP responses. The last column is a subset of likely matches.

| Set | Version | Likely match | Review | Likely wrong | Missing | Likely match with word timing |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Tune, 200 | Before | 176 | 14 | 8 | 2 | 166 |
| Tune, 200 | After | 181 | 15 | 0 | 4 | 169 |
| Holdout, 100 | Before | 94 | 1 | 4 | 1 | 86 |
| Holdout, 100 | After | 96 | 3 | 0 | 1 | 87 |

All 12 likely wrong results were edition conflicts. Of the eight on the tuning set, five became likely matches, one needs review and two became misses. Of the four on the holdout, two became likely matches and two need review. No previously likely match or review became a miss.

### What listeners would get

These counts include every returned file, even one the scorer flags. A word result can contain lines with no usable word timing. The last column counts songs with word data on every line containing an English letter.

| Set | Version | Word | Line | Plain | Missing | Every line word-timed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Tune | Before | 187 | 11 | 0 | 2 | 136 |
| Tune | After | 184 | 12 | 0 | 4 | 154 |
| Holdout | Before | 90 | 8 | 1 | 1 | 68 |
| Holdout | After | 89 | 9 | 1 | 1 | 77 |

| Set | Version | KPoe | NetEase | AMLL | LRCLIB | No source |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Tune | Before | 97 | 65 | 1 | 35 | 2 |
| Tune | After | 91 | 68 | 1 | 36 | 4 |
| Holdout | Before | 50 | 32 | 0 | 17 | 1 |
| Holdout | After | 47 | 34 | 0 | 18 | 1 |

[Results by recording](results.csv) use a one-based row number within [tune.csv](tune.csv) or [holdout.csv](holdout.csv), excluding the header. Each run records the selected source, timing, verdict, reason, number of lines with word data and total lines containing an ASCII letter. A blank source means no result.

## What changed

- A final syllable that rang slightly into the next line could erase all word timing on that line. The parser now trims only the last token's end, by at most 500 ms, when it fit the original line and started before the boundary. It leaves word starts alone. For example, tuning row 126 went from 3 to 98 word-timed lines out of 113. Holdout row 84 went from 56 to 81 out of 86.
- On clean editions the lookup skips files with strong evidence of unmasked explicit text, even in a partly masked file or backing vocal. It checks alternative representations and cached results. NetEase searches without the clean tag and keeps guest credits. For an explicitly labeled release, masked results can no longer win on timing alone. An unmarked recording can still use a masked file as a fallback.
- When a guest, remaster or edition tag hides better timing, LRCLIB can make one additional search without the tag. An upgrade requires matching normalized title and artist, the existing duration check and the existing checks for missing sections and drift. It recovered unmasked word timing on tuning row 139 and holdout row 86. A failed extra search preserves the original result for this play.

To isolate the overlap repair, compare only word results with the same source, candidate metadata and line count on both runs. In tune, 179 such songs went from 7,754 to 7,946 word-timed lines out of 8,024. In holdout, 86 went from 4,204 to 4,262 out of 4,294. **44 songs gained 250 word-timed lines and none of these comparable songs lost any.** Across all songs the raw word-result count fell by four. Three switched to line timing for a better edition, two conflicting edits were dropped and one line result gained word timing.

## How to read the scores

These are estimates of recording identity and edition. There is no reference transcription or audio alignment. The checks do not establish lyrical completeness, language throughout a song, or whether a highlight lands on the beat.

The audit traces the winning candidate through the real scorer, including tied scores, then assesses it independently of its numeric match score. It counts a missing or instrumental answer as missing for these vocal tracks. It flags a length conflict, a small set of strong unmasked terms on a clean track, or obvious masking on an explicitly tagged track as likely wrong. It sends title or artist differences, unconfirmed clean edits and very little English text to review. The title check folds accents, case and punctuation and ignores common catalog tags. The album is recorded for inspection. A compilation alone doesn't disqualify a recording.

### Hand check

I checked 20 tune and 10 holdout rows selected with Python `random.Random(127)`, sampling from one-based row numbers in that order. I compared the requested and returned credits, version, album, lengths, earliest and latest line starts and word coverage. For example, the two versions of Fast Car are separate in the input, and the sampled Luke Combs result matched his recording and duration. I also compared normalized text between available responses without printing it. The rejected short festival edit in tune 77 had much longer alternatives. Holdout 76 had mixed masking and explicit text before the change and line timing with consistent masking afterward.

- Tune rows 7, 8, 12, 16, 26, 52, 59, 69, 76, 77, 80, 81, 98, 105, 137, 145, 149, 160, 171 and 173.
- Holdout rows 3, 12, 14, 16, 45, 48, 49, 76, 91 and 95.

All 27 after-run “likely” rows looked plausible on that evidence. The two review rows also looked right. Tune 80 credits the remixers in the artist field and 81 moves a featured artist there. The remaining row was the miss. Even 27 out of 27 gives a lower 95% Wilson bound of only about 88% for agreement with this check. The sample is small, deliberately curated and shares evidence with the scorer. It cannot estimate how often a correctly labeled file contains the wrong words.

Only four sampled songs had a second provider's transcription in the replay. Their best text agreement ranged from 89% to 100%. Across both sets, 62 songs had a second transcription. The median best agreement was 91%, with four below 70% (tune 128 and 154, holdout 1 and 80). For holdout 80, the alternative ended about 90 seconds earlier. This check compares the winning text to each other provider's returned text after removing credits and apostrophes, case-folding and taking sequences of ASCII letters as tokens. It uses Python's `SequenceMatcher` ratio with `autojunk=False`. The providers can share upstream files, and the chain stops early on a good word result, so agreement is only supporting evidence.

I separately inspected the edition pairs. Three of ten pairs had identical normalized text before. Eight pairs returned both files after and all eight differed. Different text alone does not prove the correct edit. A broader spot check found one possible remaining explicit term on **tune 153** outside the automatic screen. Treat that result as uncertain even though it scores likely. The word list is a heuristic and overlaps with the lookup's own checks, so zero automatic flags is optimistic. Unlabeled edits, missing vocal sections and wrong files with convincing metadata can still pass.

Remaining misses are the two short DJ mixes (tune 77 and 85), two clean cuts with conflicting files (131 and 155), and the Live Aid performance (holdout 57). Holdout 50 has plain lyrics only. Holdout 75 and 80 give the guest a separate artist credit, and 78 puts artists inside the title. These remain review rows in the counts.

## Inputs and replay

The four fields come from the US Apple Music catalog. This hand-picked English-language set spans jazz standards, soul, country, folk, rock, hip-hop, R&B, electronic music and pop from the mid-20th century through the 2020s. It includes common titles, covers, live and acoustic recordings, remasters, DJ edits, remixes, features and duets. Clean catalog ratings and the explicit side of the ten pairs are represented as title suffixes because the lookup has no rating argument. This tests marked editions. A player that sends identical fields for two edits gives the matcher less information.

The lists were split before lookup. Each pair stays together. Only the 200 tuning results were used for development. I froze the matching and scoring rules before inspecting the 100 holdout results. A later test with invented tracks showed that a same-length sequel could win on one explicit word. Restricting that preference to matching titles and artists left the comparison CSV byte-for-byte identical on offline replay.

Run from the repository root with the Python development environment active. By default, replay is offline and a missing response aborts the run.

```powershell
python -m tools.lyrics_accuracy.benchmark tune holdout --label after
python -m tools.lyrics_accuracy.benchmark tune holdout --compare
```

The cache and the generated comparison live under `~/.cache/afterglow-lyrics-accuracy`. HTTP bodies there can contain lyrics. Keep the entire cache private. Only the metadata lists and the comparison CSV belong in the repository.

For a fresh measurement, use the following PowerShell commands. They load the baseline package from a local Git archive without switching branches. Use `--online` only to fill absent responses. Run one invocation at a time. For new development, finish tuning before reviewing the holdout.

```powershell
$cache = Join-Path $HOME '.cache/afterglow-lyrics-accuracy'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
git archive --format=zip --output="$cache/base.zip" a6af979a afterglow web/shared/data
Expand-Archive -LiteralPath "$cache/base.zip" -DestinationPath "$cache/base" -Force
$base = "import os,runpy,sys; sys.path.insert(0,os.path.expanduser('~/.cache/afterglow-lyrics-accuracy/base')); runpy.run_module('tools.lyrics_accuracy.benchmark',run_name='__main__')"
python -c $base tune holdout --online --label before
python -m tools.lyrics_accuracy.benchmark tune holdout --online --label after
python -c $base tune holdout --label before
python -m tools.lyrics_accuracy.benchmark tune holdout --label after
python -m tools.lyrics_accuracy.benchmark tune holdout --compare
```

The runner warms a private AMLL index, bypasses the app's result cache, and calls `fetch_lyrics` with KPoe, NetEase, AMLL and LRCLIB enabled in that order. A single transport serializes all network reads with a 750 ms pause before each uncached request. A limit response writes a persistent `STOP` file and halts collection across providers. Wall-clock budgets are extended during capture to accommodate pauses. The reported runs used normal budgets and made zero network calls. They measure selection quality under replay. Live latency can affect which files arrive before the deadline.

The initial capture took 800 HTTP requests. Filling new paths during development and final evaluation took 77 more. This includes the index, 22 HTTP 404s and four NetEase connection errors, all retained for replay. No limit was signaled. Counting logical requests in the two final replays, excluding index warmup, tune went from 540 to 571 and holdout from 261 to 287. The extra cost is concentrated on difficult edits and tagged titles. Public catalogs change, so a fresh capture can yield different numbers.
