import assert from "node:assert/strict";
import { test } from "node:test";
import { fitTextSize, nextLyric, linePulse } from "../web/views/eclipse/text.js";

test("lyrics keep their preferred size or shrink to 86% of either viewport", () => {
  for (const [width, height] of [[2560, 1440], [1080, 1920]]) {
    const base = height * 0.085;
    assert.equal(fitTextSize(base, width, width * 0.8), base);
    assert.equal(fitTextSize(base, width, width * 0.86), base);
    assert.ok(Math.abs(fitTextSize(base, width, width * 1.72) - base / 2) < 0.0001);
    assert.equal(fitTextSize(base, width, 0), base);
  }
});

const lines = [
  { start_ms: 1000, end_ms: 3500, text: "Copper comets carry seeds" },
  { start_ms: 3500, end_ms: 4500, text: " " },
  { start_ms: 4500, end_ms: 6000, text: "We planted them in winter" },
];

test("the next lyric looks through instrumental gaps, before the first line and at the end", () => {
  assert.equal(nextLyric(lines, -1), lines[0].text);
  assert.equal(nextLyric(lines, 0), lines[2].text);
  assert.equal(nextLyric(lines, 1), lines[2].text);
  assert.equal(nextLyric(lines, 2), "");
});

test("a lyric pulses the corona briefly from the shared song position", () => {
  assert.equal(linePulse(lines[0], 999), 0);
  assert.equal(linePulse(lines[0], 1000), 1);
  assert.ok(linePulse(lines[0], 1250) > linePulse(lines[0], 1500));
  assert.equal(linePulse(lines[0], 1800), 0);
  assert.equal(linePulse(lines[1], 3500), 0);
  assert.equal(linePulse(null, 1000), 0);
});
