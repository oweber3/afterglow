// npm test: per-view lyric display delay against the mock feed (see README.md).
import {
  BAR, BASE, parseArgs, defaultJsonPath, saveJson, startMock, control, launch, openView, sleep,
  stats, fmt, table,
} from "./lib/harness.mjs";

const TEXT_ONLY = new Set(["kinetic", "constellation"]); // views that expose only the current word's text

const opts = parseArgs(process.argv.slice(2));
const mock = await startMock();
let browser;
let exitCode = 0;
try {
  const state = await (await fetch(`${BASE}/mock/state`)).json();
  browser = await launch();
  const results = {};
  for (const view of opts.views) {
    const { page, ctx } = await openView(browser, view, opts.fpsCap);
    const size = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    console.log(`\n== ${view}: viewport ${size[0]}x${size[1]} @${size[2]}x`);
    const perTrack = {};
    for (const ti of opts.tracks) {
      const tr = state.tracks[ti];
      if (!tr || !tr.word_synced) { console.log(`   track ${ti} is not word-synced, skipped`); continue; }
      const passes = Math.max(1, Math.ceil(opts.seconds / (tr.duration_ms / 1000)));
      const words = [];
      const frames = { n: 0, gaps: [] };
      for (let pass = 0; pass < passes; pass++) {
        await control({ track: ti, position_ms: 0, playing: false, lyrics_status: "loading" });
        await control({ lyrics_status: "auto" });
        await page.waitForFunction((id) => window.__lat.expectedTrack === id && window.__lat.expected.length > 0, tr.id, { timeout: 15000, polling: 50 });
        await sleep(1500); // let the view build its first frame at rest
        await page.evaluate(() => window.__lat.start());
        await control({ playing: true });
        await sleep(tr.duration_ms + 300);
        const got = await page.evaluate((tid) => {
          const S = window.__lat;
          S.stop();
          return { ex: (S.byTrack[tid] || []).map((e) => ({ k: e.k, i: e.i, text: e.text, start: e.start, delay: e.delay, missed: e.missed, amb: e.amb })), gaps: S.gaps, frames: S.frames, errors: S.errors };
        }, tr.id);
        if (got.errors.length) console.error(`   observer errors: ${got.errors.slice(0, 3).join(" | ")}`);
        words.push(...got.ex);
        frames.n += got.frames;
        frames.gaps.push(...got.gaps);
      }
      perTrack[ti] = { words, frames };
      const ok = words.filter((w) => w.delay !== null && !(TEXT_ONLY.has(view) && w.amb));
      const s = stats(ok.map((w) => w.delay));
      console.log(`   track ${ti}: ${words.length} words, ${ok.length} measured, ${words.filter((w) => w.missed).length} never shown, ${words.filter((w) => w.amb && TEXT_ONLY.has(view)).length} skipped as ambiguous; median ${fmt(s.median)} ms`);
    }
    await ctx.close();
    results[view] = perTrack;
  }

  // ---- report ----
  const rows = [];
  const summary = {};
  for (const view of opts.views) {
    const tracks = results[view] || {};
    const all = [];
    let total = 0, missed = 0, amb = 0, gaps = [], frames = 0;
    for (const [ti, t] of Object.entries(tracks)) {
      total += t.words.length;
      missed += t.words.filter((w) => w.missed).length;
      if (TEXT_ONLY.has(view)) amb += t.words.filter((w) => w.amb).length;
      for (const w of t.words) if (w.delay !== null && !(TEXT_ONLY.has(view) && w.amb)) all.push(w.delay);
      gaps.push(...t.frames.gaps);
      frames += t.frames.n;
      const ts = stats(t.words.filter((w) => w.delay !== null && !(TEXT_ONLY.has(view) && w.amb)).map((w) => w.delay));
      rows.push({ view: `${view} t${ti}`, words: ts.n, mean: fmt(ts.mean), median: fmt(ts.median), p95: fmt(ts.p95), worst: fmt(ts.worst), early: ts.early ?? "-", never: t.words.filter((w) => w.missed).length, result: "" });
    }
    const s = stats(all);
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const fps = sortedGaps.length ? 1000 / sortedGaps[Math.floor(sortedGaps.length / 2)] : 0;
    let verdict = "NOT MEASURED";
    if (s.n >= 10) verdict = Math.abs(s.median) <= BAR.medianAbsMs && s.p95 < BAR.p95Ms ? "PASS" : "FAIL";
    if (verdict === "FAIL") exitCode = 1;
    rows.push({ view: `${view} ALL`, words: s.n, mean: fmt(s.mean), median: fmt(s.median), p95: fmt(s.p95), worst: fmt(s.worst), early: s.early ?? "-", never: missed, result: verdict });
    summary[view] = { ...s, verdict, total, never_shown: missed, skipped_ambiguous: amb, median_fps: fps, frame_gap_p99_ms: sortedGaps[Math.floor(sortedGaps.length * 0.99)] ?? null, frame_gap_max_ms: sortedGaps[sortedGaps.length - 1] ?? null };
  }
  console.log(`\nLyric display delay in ms (positive = later than the word's true start; bar: |median| <= ${BAR.medianAbsMs}, p95 < ${BAR.p95Ms})${opts.fpsCap ? `, query "${opts.fpsCap}"` : ""}`);
  table(rows, ["view", "words", "mean", "median", "p95", "worst", "early", "never", "result"]);
  console.log("\nFrame rate seen by the page (context only):");
  table(Object.entries(summary).map(([v, s]) => ({ view: v, "median fps": fmt(s.median_fps), "gap p99 ms": fmt(s.frame_gap_p99_ms), "gap max ms": fmt(s.frame_gap_max_ms), skipped_ambiguous: s.skipped_ambiguous })), ["view", "median fps", "gap p99 ms", "gap max ms", "skipped_ambiguous"]);
  saveJson(opts.json || defaultJsonPath("steady"), { when: new Date().toISOString(), options: opts, bar: BAR, summary, results });
} catch (e) {
  console.error(e);
  exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => {});
  mock.stop();
}
process.exit(exitCode);
