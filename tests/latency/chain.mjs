// npm run chain: how long the whole chain (mock control -> backend message -> view) takes
// to show the right word after a seek, a pause and resume, and a track change.
import {
  BASE, parseArgs, defaultJsonPath, saveJson, startMock, control, lyricsOf, launch, openView, sleep,
  stats, fmt, table,
} from "./lib/harness.mjs";

const TARGET_MS = 250;
const opts = parseArgs(process.argv.slice(2));
const N = opts.repeats;
const SEP = "\u0001";

// ---- targets from the mock's own lyrics (made-up) ----
function wordsOf(lyr) {
  const out = [];
  (lyr.lines || []).forEach((line, k) => {
    if (!Array.isArray(line.words) || !line.words.length) return;
    const texts = line.words.map((w) => w.text.trim());
    line.words.forEach((w, i) => out.push({
      k, i, text: texts[i], line: texts.join(SEP), start: w.start_ms,
      dur: (line.words[i + 1] ? line.words[i + 1].start_ms : (line.sung_end_ms ?? line.end_ms)) - w.start_ms,
    }));
  });
  return out;
}
// unique text over the whole track, not the first word of its line, long enough to catch
function candidates(words, minDur) {
  const count = new Map();
  for (const w of words) count.set(w.text.toLowerCase(), (count.get(w.text.toLowerCase()) || 0) + 1);
  const c = words.filter((w) => w.i >= 1 && w.dur >= minDur && count.get(w.text.toLowerCase()) === 1);
  // spread over the track: N evenly spaced words (so consecutive targets are in different lines)
  const picked = [];
  for (let j = 0; j < N; j++) picked.push(c[Math.floor(((j + 0.5) * c.length) / N)]);
  return picked.filter(Boolean);
}

const mock = await startMock();
let browser;
let exitCode = 0;
try {
  const state = await (await fetch(`${BASE}/mock/state`)).json();
  const synced = state.tracks.filter((t) => t.word_synced).map((t) => t.index);
  if (synced.length < 2) throw new Error("need two word-synced mock tracks");
  const [TA, TB] = synced; // 1 and 2
  const lyr = { [TA]: await lyricsOf(TA), [TB]: await lyricsOf(TB) };
  const W = { [TA]: wordsOf(lyr[TA]), [TB]: wordsOf(lyr[TB]) };
  const seekTargets = candidates(W[TA], 600);
  const resumeTargets = candidates(W[TA], 300).reverse();
  if (seekTargets.length < N || resumeTargets.length < N) throw new Error("not enough unique words to pick targets");
  const first = (t) => W[t][0];

  browser = await launch();
  const results = {};

  async function trial(page, targets, run, idealOffsetMs, timeoutMs) {
    await page.evaluate((t) => window.__lat.arm(t), targets.map((t) => ({ text: t.text, line: t.line, i: t.i })));
    await sleep(150);
    const pre = await page.evaluate(() => window.__lat.armed.hit);
    if (pre !== null) return { invalid: true };
    const t0 = Date.now();
    await run();
    const ideal = t0 + idealOffsetMs;
    try {
      await page.waitForFunction(() => window.__lat.armed.hit != null, null, { timeout: Math.max(500, ideal - Date.now()) + timeoutMs, polling: 10 });
    } catch { return { missed: true }; }
    const hit = await page.evaluate(() => window.__lat.armed.hit);
    return { ms: hit - ideal };
  }

  for (const view of opts.views) {
    const { page, ctx } = await openView(browser, view, opts.fpsCap);
    console.log(`\n== ${view}`);
    const R = { seek: [], resume: [], track: [] };
    const miss = { seek: 0, resume: 0, track: 0 };
    const keep = (kind, r) => {
      if (r.invalid) { console.log(`   ${kind}: invalid trial (target already shown before the action), skipped`); return; }
      if (r.missed) { miss[kind]++; console.log(`   ${kind}: word not shown within the timeout`); return; }
      R[kind].push(r.ms);
    };

    // (a) seek into the middle of a word-synced line while playing
    await control({ track: TA, position_ms: 1000, playing: true, lyrics_status: "auto" });
    await sleep(2000);
    for (const t of seekTargets) {
      const P = Math.round(t.start + 0.25 * t.dur);
      keep("seek", await trial(page, [t], () => control({ position_ms: P }), 0, 3000));
      await sleep(1200);
    }
    // (b) pause, wait, resume: the word 450 ms ahead of the paused position must appear on time
    for (const t of resumeTargets) {
      await control({ position_ms: t.start - 450, playing: false });
      await sleep(1500);
      keep("resume", await trial(page, [t], () => control({ playing: true }), 450, 3000));
      await sleep(600);
    }
    // (c) track change: first word of the other track, due at its start time after the change
    for (let j = 0; j < N; j++) {
      const from = j % 2 ? TB : TA, to = j % 2 ? TA : TB;
      await control({ track: from, position_ms: 0, playing: false });
      await sleep(1500);
      const t = first(to);
      keep("track", await trial(page, [t], () => control({ track: to, playing: true }), t.start, 3000));
      await sleep(300);
    }
    await control({ playing: false });
    await ctx.close();
    results[view] = { seek: R.seek, resume: R.resume, track: R.track, missed: miss };
    for (const k of ["seek", "resume", "track"]) console.log(`   ${k}: ${R[k].map(fmt).join(", ") || "-"}${miss[k] ? `  (+${miss[k]} not shown)` : ""}`);
  }

  // ---- report ----
  const rows = [];
  const summary = {};
  for (const view of opts.views) {
    const r = results[view];
    const row = { view };
    summary[view] = {};
    let bad = false;
    for (const k of ["seek", "resume", "track"]) {
      const s = stats(r[k]);
      const fail = r.missed[k] > 0 || !(s.n > 0) || s.median >= TARGET_MS;
      if (fail) bad = true;
      summary[view][k] = { ...s, not_shown: r.missed[k] };
      row[`${k} median`] = fmt(s.median);
      row[`${k} worst`] = r.missed[k] ? `${fmt(s.worst)} (+${r.missed[k]} lost)` : fmt(s.worst);
    }
    row.result = bad ? "FAIL" : "PASS";
    if (bad) exitCode = 1;
    rows.push(row);
  }
  console.log(`\nChain latency in ms (lower is better; target: median < ${TARGET_MS}); ${N} trials each`);
  console.log("seek: from just before the control request to the view showing the word at the new position");
  console.log("resume: relative to the moment the word is due after resuming (450 ms after the request)");
  console.log("track: relative to the moment the new track's first word is due (its start time after the request)");
  table(rows, ["view", "seek median", "seek worst", "resume median", "resume worst", "track median", "track worst", "result"]);
  saveJson(opts.json || defaultJsonPath("chain"), { when: new Date().toISOString(), options: opts, target_ms: TARGET_MS, summary, results });
} catch (e) {
  console.error(e);
  exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => {});
  mock.stop();
}
process.exit(exitCode);
