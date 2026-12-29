# Brief: duet singers and background vocals

Goal: like Apple Music, show who sings each line and show backing vocals separately. The lyrics files Afterglow already downloads (AMLL TTML) often carry this; today `afterglow/lyrics_amll.py` throws it away.

Owner's scope: "it doesn't need to be perfect". Duets are mainly for the **Bubbles** view, which is a chat, so the other singer's lines go on the other side. Many songs have no second singer, or only a few lines from one; that must look normal.

Branch: `feat/duet-bg-vocals` from the lead's develop. Edit only `afterglow/lyrics_amll.py`, `afterglow/lyrics.py`, `afterglow/protocol.py`, `mock/feed.py` (one made-up duet song), `web/views/bubbles/`, `web/shared/` (only if a shared lyrics helper must learn the new fields), README.md (message format), and tests. Anything else goes under "Requested changes".

## Data (message format v1: additive only)
- **Singer.** TTML lines carry `ttm:agent="v1"` / `"v2"` / `"v1000"` (group), declared in `<head><metadata><ttm:agent type="person|group|other" xml:id="v1"/>`. Each `lyrics` line gets an optional `singer` field:
  - `1`: the first agent heard, or the only one;
  - `2`: a second person;
  - `0`: a group, everyone, or a third and later agent.
  - Leave `singer` out when the file has fewer than 2 distinct singer agents, so songs with no duet are unchanged.
  - The top-level `duet` field (bool) is true when at least 2 lines have singer 2.
- **Background vocals.** Spans with `ttm:role="x-bg"` (word-timed inside) become an optional `bg` object on their line: `{ "text": "...", "start_ms": n, "end_ms": n, "words": [{ "text", "start_ms", "end_ms" }] }`. They must NOT be in the main `text`, the main words, word-timing interpolation, line-gap/instrumental logic or censorship detection (`is_censored_text`). Strip the parentheses from bg text if the source wraps it in "( )".
- Translation and romanisation spans are handled by the translation work already on develop; leave them alone and keep it working.
- Bump `CACHE_VERSION` in lyrics.py if the cached format changes.
- Sources without TTML (plain LRC and others) produce neither field.

## Bubbles view
- **Duet.** When `duet` is true, singer 2's lines appear as bubbles on the opposite side (the "sent" side, with its own colour derived from the album palette's second colour). Singer 0 (group) lines are centred or on the main side with a subtle "everyone" style; pick what looks best. Without `duet`, nothing changes.
- **Background vocals.** Show them as a small, softer bubble or tail under or beside the main bubble, appearing at `bg.start_ms` with their own word highlighting, smaller text and lower opacity. They must never push the main line around abruptly.
- Respect reduced motion and the existing Bubbles options. Match Bubbles' existing look.

## Checks
- **Tests:** TTML fixtures with ORIGINAL made-up lyrics only, never real songs. Cover a 2-person duet, a group line, three agents, no agents, a few singer-2 lines, bg spans with and without parentheses, and bg inside a duet line. The main text and timing must be unchanged, censorship must ignore bg, and the message shapes must be correct. The mock gets one made-up duet song with bg vocals.
- **Suites:** all must pass:
  - `.venv\Scripts\python -m pytest`
  - `node --test "tests/*.mjs"` (with the quotes)
  - `npm test` in electron/
- **Visual check:** headless Chromium/Playwright screenshots of Bubbles with the duet song (mid-duet, with a bg vocal showing) against `mock/feed.py` on a port ≥ 8900. Never launch Electron or any visible window. Save them outside the repo and give the paths.
- **Commits:** Conventional Commits. For example `feat: lyrics know who sings each line and which words are backing vocals` and `feat: Bubbles shows duets as a two-sided chat, with backing vocals in small bubbles`. Never push. Never use port 8765.
