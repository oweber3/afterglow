// npm test: per-view lyric display delay against the mock feed (see README.md).
//
// Two numbers per word:
//   song  = lyric position (song position + the user's lyrics offset, 0 here)
//           at the first frame showing the word, minus the word's true start.
//           What a listener would see if the song position were exact.
//   view  = song + the client's built-in lyrics lead for that source
//           (web/shared/client.js builtInLeadMs): the view's own delay against
//           the position it is given. The pass bar applies to this one, so a
//           change of the built-in lead never makes a view "fail".
import {
  BAR, BASE, parseArgs, defaultJsonPath, saveJson, startMock, control, launch, openView, sleep,
  stats, fmt, table, ROOT,
} from "./lib/harness.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const STARVED_FPS = 30; // below this many frames per second of recording the run is not usable
const TEXT_ONLY = new Set(["kinetic", "constellation"]); // views that expose only the current word's text
const client = await import(pathToFileURL(path.join(ROOT, "web", "shared", "client.js")).href);
const leadOf = (src) => (typeof client.builtInLeadMs === "function"
  ? client.builtInLeadMs({ status: "synced", word_synced: src === "word" }) : 0);
// Groups reported per view: the source, and which words count. The pass bar
// applies to "word" (every word with a true time, as it always has); the line
// starts are reported for information (a new line's entrance animation makes
// them later than the words inside a line in most views).
const GROUPS = [
  { key: "word", label: "word-synced, every word", src: "word", keep: () => true, bar: true },
  { key: "word-first", label: "word-synced, first word of each line", src: "word", keep: (w) => w.first },
  { key: "line-first", label: "line-synced, first word of each line", src: "line", keep: (w) => w.first },
];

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
      if (!tr) { console.log(`   no track ${ti}, skipped`); continue; }
      const passes = Math.max(1, Math.ceil(opts.seconds / (tr.duration_ms / 1000)));
      const words = [];
      const frames = { n: 0, gaps: [], ms: 0 };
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
          return { ex: (S.byTrack[tid] || []).map((e) => ({ k: e.k, i: e.i, text: e.text, start: e.start, delay: e.delay, missed: e.missed, amb: e.amb, src: e.src, first: e.first })), gaps: S.gaps, frames: S.frames, errors: S.errors };
        }, tr.id);
        if (got.errors.length) console.error(`   observer errors: ${got.errors.slice(0, 3).join(" | ")}`);
        words.push(...got.ex);
        frames.n += got.frames;
        frames.ms += tr.duration_ms + 300;
        frames.gaps.push(...got.gaps);
      }
      perTrack[ti] = { words, frames, word_synced: !!tr.word_synced };
      const ok = words.filter((w) => w.delay !== null && !(TEXT_ONLY.has(view) && w.amb));
      const s = stats(ok.map((w) => w.delay));
      console.log(`   track ${ti} (${tr.word_synced ? "word" : "line"}-synced): ${words.length} words, ${ok.length} measured, ${words.filter((w) => w.missed).length} never shown, ${words.filter((w) => w.amb && TEXT_ONLY.has(view)).length} skipped as ambiguous; median ${fmt(s.median)} ms (song)`);
    }
    await ctx.close();
    results[view] = perTrack;
  }

  // ---- report ----
  const rows = [];
  const summary = {};
  for (const view of opts.views) {
    const tracks = Object.values(results[view] || {});
    const all = tracks.flatMap((t) => t.words);
    const gaps = tracks.flatMap((t) => t.frames.gaps).sort((a, b) => a - b);
    const fps = gaps.length ? 1000 / gaps[Math.floor(gaps.length / 2)] : 0;
    // Frames the page actually ran per second of recording. A window the OS
    // starves (covered, display off, busy machine) runs far fewer, and every
    // delay it reports is then meaningless.
    const recFps = tracks.reduce((a, t) => a + t.frames.n, 0) / Math.max(1, tracks.reduce((a, t) => a + t.frames.ms, 0) / 1000);
    const starved = recFps < STARVED_FPS;
    if (starved) exitCode = 2;
    summary[view] = { median_fps: fps, recording_fps: recFps, starved, frame_gap_p99_ms: gaps[Math.floor(gaps.length * 0.99)] ?? null, frame_gap_max_ms: gaps[gaps.length - 1] ?? null, groups: {} };
    for (const g of GROUPS) {
      const ws = all.filter((w) => w.src === g.src && g.keep(w));
      if (!ws.length) continue;
      const lead = leadOf(g.src);
      const usable = ws.filter((w) => w.delay !== null && !(TEXT_ONLY.has(view) && w.amb));
      const song = stats(usable.map((w) => w.delay));
      const own = stats(usable.map((w) => w.delay + lead));
      const never = ws.filter((w) => w.missed).length;
      let verdict = "NOT MEASURED";
      if (summary[view].starved) verdict = "STARVED";
      else if (!g.bar) verdict = "info";
      else if (own.n >= 10) verdict = Math.abs(own.median) <= BAR.medianAbsMs && own.p95 < BAR.p95Ms ? "PASS" : "FAIL";
      if (verdict === "FAIL") exitCode = 1;
      summary[view].groups[g.key] = { lead_ms: lead, song, view: own, never_shown: never, skipped_ambiguous: TEXT_ONLY.has(view) ? ws.filter((w) => w.amb).length : 0, verdict };
      rows.push({
        view, words: g.key, n: own.n, lead: lead, "song median": fmt(song.median), "song p95": fmt(song.p95),
        "view median": fmt(own.median), "view p95": fmt(own.p95), worst: fmt(own.worst), never, result: verdict,
      });
    }
  }
  console.log(`\nLyric display delay in ms (positive = later than the true start). "song": against the song position; "view": the view's own delay against the lyric position it is given (song + built-in lead). Bar on "view", every word of word-synced lyrics: |median| <= ${BAR.medianAbsMs}, p95 < ${BAR.p95Ms}${opts.fpsCap ? `; query "${opts.fpsCap}"` : ""}`);
  table(rows, ["view", "words", "n", "lead", "song median", "song p95", "view median", "view p95", "worst", "never", "result"]);
  console.log("\nFrame rate seen by the page (context only):");
  table(Object.entries(summary).map(([v, s]) => ({ view: v, "frames/s": fmt(s.recording_fps) + (s.starved ? " STARVED" : ""), "median fps": fmt(s.median_fps), "gap p99 ms": fmt(s.frame_gap_p99_ms), "gap max ms": fmt(s.frame_gap_max_ms) })), ["view", "frames/s", "median fps", "gap p99 ms", "gap max ms"]);
  if (Object.values(summary).some((s) => s.starved)) console.log(`\nSTARVED: a view ran fewer than ${STARVED_FPS} frames per second of recording (window covered, display asleep or machine busy). Its numbers are not usable: rerun on a quiet machine.`);
  saveJson(opts.json || defaultJsonPath("steady"), { when: new Date().toISOString(), options: opts, bar: BAR, summary, results });
} catch (e) {
  console.error(e);
  exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => {});
  mock.stop();
}
process.exit(exitCode);
