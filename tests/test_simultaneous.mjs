import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createClient } from "../web/shared/demo.js";
import { currentLine, wordTimings } from "../web/shared/timing.js";
import { frameAt } from "../web/views/floating/model.js";
import { localPage, origin } from "./browser/local.mjs";

const track = { id: "fixture", artist: "Artist", title: "Test", duration_ms: 30000, color: "#abcdee" };
const line = (text, start_ms, end_ms) => ({ text, start_ms, end_ms });
const message = lines => ({ v: 1, type: "lyrics", status: "synced", track_id: track.id, lines });
const sample = message([line("Copper", 500, 500), line("Willow", 500, 7000), line("Iris", 7000, 17000)]);

test("one display index per start time, original messages and unrelated lines stay intact", () => {
  const ag = createClient({ autoConnect: false });
  const raw = structuredClone(sample);
  let event;
  ag.on("lyrics", data => { event = data; });
  ag._handle({ type: "track", track });
  ag._handle(raw);
  const lines = ag.syncedLines;
  assert.deepEqual(lines.map(l => l.text), ["Copper Willow", "Iris"]);
  assert.equal(lines[0].end_ms, 7000);
  assert.equal(lines[1], raw.lines[2]);
  assert.equal(lines, ag.syncedLines);
  assert.equal(currentLine(lines, 499).index, -1);
  assert.equal(currentLine(lines, 500).index, 0);
  assert.equal(currentLine(lines, 7000).index, 1);
  assert.deepEqual(event, sample);
  assert.deepEqual(ag.lyrics, sample);
  assert.equal(frameAt(track, raw, 600).next, 1);
  const replacement = message([line("Oak", 100, 1000), line("Fern", 1000, 2000)]);
  ag._handle(replacement);
  assert.equal(ag.syncedLines, replacement.lines);
  ag._handle({ type: "track", track: { id: "other" } });
  assert.deepEqual(ag.syncedLines, []);
});

test("gaps, voices and overlapping word clocks do not hide part of a group", () => {
  const ag = createClient({ autoConnect: false });
  const bg = { ...line("Echo", 100, 800), words: [line("Echo", 100, 800)] };
  ag._handle(message([
    { ...line("A B", 100, 950), words: [line("A", 100, 400), line("B", 400, 820)], singer: 1, sung_end_ms: 820 },
    line("", 100, 100),
    { ...line("C", 100, 950), words: [line("C", 100, 900)], singer: 2, sung_end_ms: 900, bg },
    line("", 950, 950), line("", 950, 2000),
  ]));
  const [vocal, gap] = ag.syncedLines;
  assert.equal(vocal.text, "A B C");
  assert.equal(vocal.bg, bg);
  assert.equal(vocal.singer, 0);
  assert.equal(vocal.sung_end_ms, 900);
  const words = wordTimings(vocal);
  assert.deepEqual(words.map(w => w.text), ["A", "B", "C"]);
  assert.ok(words.every((w, i) => !i || w.start_ms >= words[i-1].start_ms));
  assert.deepEqual(gap, line("", 950, 2000));
});

test("compatible word clocks and both backing parts survive grouping", () => {
  const ag = createClient({ autoConnect: false });
  const a = line("North", 200, 700), b = line("South", 800, 1150);
  const bg = text => ({ ...line(text, 250, 1100), words: [line(text, 250, 1100)] });
  ag._handle(message([
    { ...line(a.text, 200, 800), words: [a], bg: bg("East") },
    { ...line(b.text, 200, 1200), words: [b], bg: bg("West") },
  ]));
  const [combined] = ag.syncedLines;
  assert.deepEqual(combined.words, [a, b]);
  assert.equal(combined.bg.text, "East West");
  assert.deepEqual(combined.bg.words.map(w => w.text), ["East", "West"]);
});

// A real client per page, with no connection to the music service.
test("every look renders both voices at the same playhead position", async t => {
  const page = await localPage(t);
  if (!page) return;
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor() { window.feed = this; }
      send() {}
      close() {}
    };
  });
  const missed = [];
  for (const look of readdirSync(new URL("../web/views/", import.meta.url))) {
    await page.goto(`${origin}/web/views/${look}/index.html?lyrics=1&motion=reduced`);
    await page.evaluate(({ track, sample }) => {
      const push = msg => feed.onmessage({ data: JSON.stringify({ v: 1, ...msg }) });
      feed.onopen();
      push({ type: "settings", reduced_motion: true });
      push({ type: "track", track });
      push(sample);
      push({ type: "playback", track_id: track.id, playing: false, position_ms: 1050,
        sampled_at_ms: Date.now(), reason: "seek", rate: 0 });
    }, { track, sample });
    // Canvas looks also publish their current line in the live region.
    const both = await page.waitForFunction(() => {
      const current = document.getElementById("current-text");
      const text = (current?.textContent || document.body.innerText).replace(/\s/g, "").toLowerCase();
      return text.includes("copper") && text.includes("willow");
    }, null, { timeout: 1000 }).catch(err => {
      if (err.name !== "TimeoutError") throw err;
      return null;
    });
    if (!both) missed.push(look);
  }
  assert.deepEqual(missed, []);
});
