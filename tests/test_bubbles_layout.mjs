import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../web/views/bubbles/motion.js";

// layouts as the view builds them: key -> {y, op, rank, kind}; newest first, y up = negative
const H = 100, GAP = 10;
function layout(keys) {
  const m = new Map();
  keys.forEach((k, rank) => m.set(k, { y: -rank * (H + GAP), op: 1 - rank * 0.2, rank, kind: k === "dots" ? "dots" : "line" }));
  return m;
}

test("lead is ~100 ms, shorter when lines come fast", () => {
  assert.equal(M.leadFor(Infinity), 100);
  assert.equal(M.leadFor(4000), 100);
  assert.equal(M.leadFor(200), 50);
  assert.equal(M.leadFor(0), 0);
  const st = M.stepsOf([1000, 1200, 5000]);
  assert.deepEqual(st.map((s) => s.s), [900, 1150, 4900]);
});

test("older bubbles start sliding before the new one appears", () => {
  const base = layout(["a"]);
  const step = { T: 1000, s: 900, L: layout(["b", "a"]) };
  const at950 = M.blendStack(950, base, [step]);
  assert.ok(at950.get("a").y < -5, "a is already moving up");
  assert.ok(M.enterOf(950 - 1000).op === 0, "b not shown yet");
  const settled = M.blendStack(3000, base, [step]);
  assert.ok(Math.abs(settled.get("a").y - -(H + GAP)) < 0.5);
  assert.equal(settled.get("b").enterT, 1000);
});

test("fast lines blend: no jump when the next change starts", () => {
  const base = layout(["a"]);
  const s1 = { T: 1000, s: 900, L: layout(["b", "a"]) };
  const s2 = { T: 1400, s: 1300, L: layout(["c", "b", "a"]) };
  let prev = null;
  for (let p = 900; p < 2600; p += 4) {
    const steps = p >= s2.s ? [s1, s2] : [s1];
    const y = M.blendStack(p, base, steps).get("a").y;
    if (prev !== null) assert.ok(Math.abs(y - prev) < 12, `jump at ${p}: ${prev} -> ${y}`);
    prev = y;
  }
  assert.ok(Math.abs(prev - -2 * (H + GAP)) < 1);
});

test("the oldest leaves with the stack and fades out; dots morph in place", () => {
  const base = layout(["b", "a"]);
  const st = { T: 1000, s: 900, L: layout(["c", "b"]) };
  const r = M.blendStack(2000, base, [st]).get("a");
  assert.ok(r.gone && r.exitAt === 900);
  assert.ok(r.y < -(H + GAP) * 1.9, "kept moving up");
  assert.ok(M.exitOf(0).op === 1 && M.exitOf(M.EXIT_MS).op === 0);
  for (let e = 0; e < M.EXIT_MS; e += 10) assert.ok(M.exitOf(e + 10).op <= M.exitOf(e).op);

  const b2 = layout(["dots", "a"]);
  const s2 = { T: 1000, s: 900, L: layout(["l1", "a"]) };
  const t = M.blendStack(1100, b2, [s2]);
  assert.equal(t.get("dots").morph, "l1");
  assert.equal(t.get("dots").exitAt, 1000);
  assert.ok(t.get("dots").y === 0, "dots stay in place");
  assert.equal(t.get("l1").morph, "dots");
});

test("entrance rises from below and grows; reduced motion only fades", () => {
  const e0 = M.enterOf(0);
  assert.ok(e0.rise > 0.45 && e0.sc < 0.35);
  const end = M.enterOf(1500);
  assert.ok(Math.abs(end.rise) < 0.01 && Math.abs(end.sc - 1) < 0.01 && end.op === 1);
  let peak = 0;
  for (let e = 0; e < 800; e += 5) peak = Math.max(peak, M.enterOf(e).sc);
  assert.ok(peak > 1.02 && peak < 1.15, `springy but not huge: ${peak}`);
  const r = M.enterOf(60, true);
  assert.equal(r.sc, 1); assert.equal(r.rise, 0);
});

test("word arrives raised and small, dips below the baseline, settles", () => {
  const a = M.wordArrive(1);
  assert.ok(a.y < -0.3 && a.sc < 0.65 && a.blur > 0);
  let dip = 0;
  for (let e = 0; e < 800; e += 5) dip = Math.max(dip, M.wordArrive(e).y);
  assert.ok(dip > 0.03, "drops past the baseline");
  const z = M.wordArrive(2000);
  assert.ok(Math.abs(z.y) < 0.005 && Math.abs(z.sc - 1) < 0.01);
});

// words: [text, start, end]
const W = (...ws) => ws.map(([text, start_ms, end_ms]) => ({ text, start_ms, end_ms }));
const hits = (ev) => ev.map((e) => e.i);

test("emphasis: the last word always rings, mid-line words mostly do not", () => {
  const wt = W(["back", 0, 300], ["on", 300, 600], ["my", 600, 900], ["grind", 900, 1800]);
  assert.deepEqual(hits(M.emphasisEvents(wt, true)), [3]);
  assert.deepEqual(hits(M.emphasisEvents(W(["solo", 0, 900]), true)), [0]);
  assert.deepEqual(M.emphasisEvents([], true), []);
});

test("emphasis: a real pause or a held word after it rings (real timing)", () => {
  const pause = W(["wait", 0, 300], ["for", 700, 950], ["it", 950, 1200], ["now", 1200, 1500], ["go", 1500, 2400]);
  assert.deepEqual(hits(M.emphasisEvents(pause, true)), [0, 4], "350 ms pause after 'wait'");
  const held = W(["so", 0, 250], ["looong", 250, 1150], ["and", 1150, 1400], ["then", 1400, 1650], ["the", 1650, 1900], ["end", 1900, 2600]);
  assert.deepEqual(hits(M.emphasisEvents(held, true)), [1, 5], "held 900 ms vs median 250");
  const comma = W(["well,", 0, 300], ["okay", 300, 600], ["then", 600, 900], ["fine", 900, 1500]);
  assert.deepEqual(hits(M.emphasisEvents(comma, true)), [3], "real timing ignores punctuation");
});

test("emphasis: estimated timing uses only the last word and punctuation", () => {
  const wt = W(["well,", 0, 400], ["here", 400, 800], ["we", 800, 1100], ["go", 1100, 1400], ["again!", 1400, 1800],
    ["and", 1800, 2200], ["on", 2200, 2600], ["and", 2600, 3000], ["on", 3000, 3400]);
  assert.deepEqual(hits(M.emphasisEvents(wt, false)), [0, 4, 8]);
  // the same times read as real timing: no pauses, nothing held -> last word only
  assert.deepEqual(hits(M.emphasisEvents(wt, true)), [8]);
});

test("emphasis: at most one ring per 600 ms, the later word wins; two-word ending is one stronger ring", () => {
  const wt = W(["a,", 0, 200], ["b,", 200, 400], ["c,", 400, 600], ["d", 600, 800], ["e", 800, 1000], ["f,", 1000, 1200], ["g", 1200, 1500]);
  const ev = M.emphasisEvents(wt, false);
  for (let k = 1; k < ev.length; k++) assert.ok(wt[ev[k].i].start_ms - wt[ev[k - 1].i].start_ms >= M.RING_GAP_MS);
  assert.equal(ev[ev.length - 1].i, 6, "line end kept");
  const prime = W(["that's", 0, 800], ["prime", 800, 1000], ["time", 1300, 2000]);
  const pe = M.emphasisEvents(prime, true);   // 'prime' has a 300 ms pause but lands 500 ms before 'time'
  assert.deepEqual(hits(pe), [2]);
  assert.ok(pe[0].s > 1, "the final ring is a bit stronger");
});

test("emphasis: audio only boosts, never triggers", () => {
  const wt = W(["back", 0, 300], ["on", 300, 600], ["my", 600, 900], ["grind", 900, 1800]);
  assert.deepEqual(hits(M.emphasisEvents(wt, true, () => true)), [3]);
  const ev = M.emphasisEvents(wt, true, (t) => Math.abs(t - 950) <= 120);
  assert.ok(ev[0].boosted && ev[0].s > 1);
  assert.ok(!M.emphasisEvents(wt, true)[0].boosted);
});

test("rings: one ring per event, a softer one behind on boosted hits", () => {
  const wt = W(["a", 0, 400], ["b", 400, 800], ["c", 800, 1500]);
  const plain = [{ i: 2, s: 1, boosted: false }];
  assert.equal(M.ringsAt(500, wt, plain).length, 0, "mid-line word: no ring");
  assert.equal(M.ringsAt(900, wt, plain).length, 1);
  assert.equal(M.ringsAt(800 + M.RING_MS + 1, wt, plain).length, 0);
  const boosted = [{ i: 2, s: 1.25, boosted: true }];
  const r = M.ringsAt(800 + M.ECHO_MS + 40, wt, boosted);
  assert.equal(r.length, 2);
  assert.ok(r[1].s < r[0].s);
  const a = M.ringLook(50, 1), b = M.ringLook(300, 1);
  assert.ok(b.d > a.d && b.op < a.op, "expands while fading");
  assert.ok(M.ringLook(M.RING_MS, 1).op === 0);
  const full = M.ringLook(M.RING_MS - 1, 1).d;
  assert.ok(full > 1.0 && full < 1.7, `travels about 1 to 1.6 vmin: ${full}`);
});

test("delivered: emphasis rises while sung and settles back to rest", () => {
  assert.equal(M.emphasisOf(0, 100, 1000), 0);
  assert.ok(M.emphasisOf(800, 100, 1000) === 1);
  assert.ok(M.emphasisOf(1100, 100, 1000) < 1);
  assert.ok(Math.abs(M.emphasisOf(4000, 100, 1000)) < 0.01);
});

// AG25: a lyric line too long for the thread (a whole phrase on one line) is still there to read:
// the newest bubble shrinks to fit, and it is the older bubbles that leave first.
test("threadLayout: the newest bubble is on screen however tall its line", () => {
  const keys = ["l3", "l2", "l1"], room = 400, gap = 10;
  const normal = M.threadLayout(keys, [100, 100, 100], room, gap);
  assert.deepEqual(normal.map((r) => [r.key, r.rank]), [["l3", 0], ["l2", 1], ["l1", 2]]);
  normal.forEach((r, rank) => assert.ok(Math.abs(r.y + rank * (100 + gap)) < 1e-9, "stacked outward, newest at the anchor"));
  assert.ok(normal.every((r) => r.fit === 1), "lines that fit are drawn at their own size");

  const tall = M.threadLayout(keys, [900, 100, 100], room, gap);
  assert.deepEqual(tall.map((r) => r.key), ["l3"], "the older bubbles go first, never the current line");
  assert.ok(Math.abs(tall[0].y) < 1e-9, "the newest bubble sits at the anchor");
  assert.ok(Math.abs(tall[0].fit - room / 900) < 1e-9, "shrunk to exactly the thread's height");
  assert.ok(tall[0].fit * 900 <= room + 1e-9, "and so drawn inside it");
});

test("threadLayout: a line far too long keeps a readable size and takes the thread", () => {
  const [only, ...rest] = M.threadLayout(["l1", "l0"], [9000, 100], 400, 10);
  assert.equal(rest.length, 0);
  assert.equal(only.key, "l1");
  assert.equal(only.fit, M.MIN_FIT, "never shrunk past MIN_FIT: the thread's own bounds have the rest");
});

// AG25: a line about five times the thread still shows the row being sung. The thread has the room
// under its top fade for the bubble, so the bubble shows a window of its content, slid with the word
// being sung instead of losing its opening rows to the mask.
const ROW_H = 50;
function longLine() {
  const bh = 40 * ROW_H + 20;                       // 40 rows of 50 px, with padding
  const rows = Array.from({ length: 40 }, (_, i) => 10 + i * ROW_H);
  return { bh, h: bh, rows };
}

test("bubbleWindow: a line about 5x the thread shows the row being sung", () => {
  const room = 400, gap = 10;
  const line = longLine();
  assert.ok(line.h > room * 4.9 && line.h < room * 5.2, `about five threads tall: ${line.h / room}`);
  const [only] = M.threadLayout(["l1"], [line.h], room, gap);
  assert.equal(only.fit, M.MIN_FIT, "shrunk as far as it is allowed to");
  const { clip, scroll } = M.bubbleWindow({ ...line, sung: 0, room, fit: only.fit });
  assert.ok(clip > 0, "the bubble has more content than the thread");
  assert.ok((line.bh - clip) * only.fit <= room + 1e-6, "what is left of it fits the thread");
  for (const sung of [0, 1, 7, 20, 39]) {
    const win = M.bubbleWindow({ ...line, sung, room, fit: only.fit });
    const top = line.rows[sung] + win.scroll;       // where that word's row is drawn
    assert.ok(top >= win.clip - 1e-9, `row ${sung} starts inside the window (${top} >= ${win.clip})`);
    assert.ok(top + ROW_H <= line.bh + 1e-9, `row ${sung} ends inside the bubble (${top + ROW_H})`);
  }
  const start = M.bubbleWindow({ ...line, sung: 0, room, fit: only.fit });
  const end = M.bubbleWindow({ ...line, sung: 39, room, fit: only.fit });
  assert.ok(start.scroll > end.scroll, "the content slides up as the line is sung");
  assert.equal(end.scroll, 0, "the last rows need no sliding: they are the window's own");
});

test("bubbleWindow: a bubble that fits is left alone, card and stamp counted", () => {
  const room = 400;
  assert.deepEqual(M.bubbleWindow({ h: 200, bh: 200, rows: [10, 60], sung: 1, room, fit: 1 }), { clip: 0, scroll: 0 });
  // a place card over the bubble leaves less of the thread for the bubble itself
  const line = longLine();
  const bare = M.bubbleWindow({ ...line, sung: 20, room, fit: M.MIN_FIT });
  const withCard = M.bubbleWindow({ h: line.h + 300, bh: line.bh, rows: line.rows, sung: 20, room, fit: M.MIN_FIT });
  assert.ok(withCard.clip > bare.clip, `the card takes room from the window: ${withCard.clip} > ${bare.clip}`);
  // a window with no room left at all falls back to the thread's own fade, never to a hidden line
  assert.deepEqual(M.bubbleWindow({ h: line.h + 100000, bh: line.bh, rows: line.rows, sung: 0, room, fit: M.MIN_FIT }),
    { clip: 0, scroll: 0 });
  assert.deepEqual(M.bubbleWindow({ h: 100, bh: 100, rows: [0], sung: 0, room: 0, fit: 1 }), { clip: 0, scroll: 0 });
});

test("sungIndexOf: the last word that has started", () => {
  const wt = [{ start_ms: 1000 }, { start_ms: 1400 }, { start_ms: 1800 }];
  assert.equal(M.sungIndexOf(wt, 0), 0, "before the line, its first word");
  assert.equal(M.sungIndexOf(wt, 1200), 0);
  assert.equal(M.sungIndexOf(wt, 1400), 1);
  assert.equal(M.sungIndexOf(wt, 9000), 2);
  assert.equal(M.sungIndexOf(null, 5), 0);
});

test("threadLayout: an unmeasured thread lays out nothing rather than a broken fit", () => {
  assert.deepEqual(M.threadLayout(["l1"], [100], 0, 10), []);
  assert.deepEqual(M.threadLayout(["l1"], [100], -5, 10), []);
  assert.deepEqual(M.threadLayout([], [], 400, 10), []);
});

test("blendStack: the fit travels with the bubble as the thread settles", () => {
  const base = new Map([["a", { y: 0, op: 1, rank: 0, kind: "line", fit: 0.5 }]]);
  assert.equal(M.blendStack(0, base, []).get("a").fit, 0.5);
  const step = { T: 1000, s: 900, L: new Map([
    ["b", { y: 0, op: 1, rank: 0, kind: "line", fit: 1 }],
    ["a", { y: -110, op: 0.72, rank: 1, kind: "line", fit: 1 }],
  ]) };
  const tr = M.blendStack(3000, base, [step]);
  assert.equal(tr.get("b").fit, 1);
  assert.ok(Math.abs(tr.get("a").fit - 1) < 1e-6,
    `a bubble that no longer needs shrinking is drawn at its size: ${tr.get("a").fit}`);
});

// A bubble that starts or stops needing the shrink grows into its size instead of snapping to it:
// its fit rides the same spring its place and its opacity do (slide()).
test("blendStack: the fit springs into place with the rest of the bubble", () => {
  const base = new Map([["a", { y: 0, op: 1, rank: 0, kind: "line", fit: 1 }]]);
  const step = { T: 1000, s: 900, L: new Map([
    ["b", { y: 0, op: 1, rank: 0, kind: "line", fit: 1 }],
    ["a", { y: -110, op: 0.72, rank: 1, kind: "line", fit: 0.4 }],
  ]) };
  let prev = 1;
  let moved = 0;
  for (let p = 900; p < 2600; p += 4) {
    const fit = M.blendStack(p, base, [step]).get("a").fit;
    assert.ok(Math.abs(fit - prev) < 0.1, `no snap at ${p}: ${prev} -> ${fit}`);
    moved = Math.max(moved, Math.abs(fit - prev));
    prev = fit;
  }
  assert.ok(moved > 0.005, `and it does move: ${moved}`);
  assert.ok(Math.abs(prev - 0.4) < 1e-6, `settled on the layout's own fit: ${prev}`);
});

test("a long song's beats keep counting after the accent list is full", () => {
  const log = M.accentLog(64);
  for (let i = 0; i < 64; i++) log.add(i * 500);
  const full = log.count;
  assert.equal(log.near(0), true);
  log.add(40000);
  assert.notEqual(log.count, full, "bubbles redo their rings when this changes");
  assert.equal(log.near(40120), true);
  assert.equal(log.near(40121), false);
  assert.equal(log.near(0), false, "the oldest beat is dropped");
  const before = log.count;
  log.clear();
  assert.equal(log.near(40000), false);
  assert.notEqual(log.count, before, "cleared: rings are redone too");
});

test("AG25: one timestamp can fill multiple rows", () => {
  const wt = Array.from({ length: 8 }, () => ({ start_ms: 1000, end_ms: 5000 }));
  assert.deepEqual([1000, 1500, 3000, 4999, 1000].map(t => M.sungIndexOf(wt, t)), [0, 1, 4, 7, 0]);
});

test("AG25: cap the backing bubble so the main line stays visible", () => {
  const room = 360;
  const backing = M.backingHeight(room, 4000);
  assert.ok(backing >= 48 && backing <= 120);
  const line = longLine();
  const h = line.h + backing + 10;
  const [placement] = M.threadLayout(["lead"], [h], room, 0);
  const { scroll } = M.bubbleWindow({ ...line, h, sung: 0, room, fit: placement.fit });
  assert.ok((h - line.rows[0] - scroll) * placement.fit <= room + 1);
});
