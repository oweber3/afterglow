import assert from "node:assert/strict";
import { test } from "node:test";
import { resampleSpectrum } from "../web/views/eclipse/cover.js";

// The `audio` message's `spectrum` has 24 bands, bass first; the cover's meter
// has 18 bars. The gaps are wide where the bands are (and the bars, above).
const flat = (v) => new Array(24).fill(v);
const one = (index, value = 1) => flat(0).map((_, i) => (i === index ? value : 0));

test("24 bands become the meter's 18 bars, every one 0..1", () => {
  const bars = resampleSpectrum(flat(.5));
  assert.equal(bars.length, 18);
  assert.ok(bars.every((v) => v >= 0 && v <= 1));
  assert.deepEqual(resampleSpectrum(flat(.5)), bars, "same input, same output");
  assert.equal(resampleSpectrum(flat(.5), 7).length, 7);
  assert.equal(resampleSpectrum(flat(.5), 24).length, 24);
});

test("bass ends up on the left and treble on the right", () => {
  const low = resampleSpectrum(one(0));
  const high = resampleSpectrum(one(23));
  assert.equal(low.indexOf(Math.max(...low)), 0);
  assert.equal(high.indexOf(Math.max(...high)), 17);
  assert.ok(Math.max(...high.slice(0, 12)) === 0, "a treble band lifts nothing on the left");
  assert.ok(Math.max(...low.slice(12)) === 0, "and a bass band lifts nothing on the right");
  // A single band lights the bars around it, fading away on both sides.
  assert.ok(low[0] > low[1] && low[1] === 0);
  assert.ok(high[17] > high[16] && high[16] === 0);
});

test("a rising spectrum gives rising bars, with no drops in between", () => {
  const bars = resampleSpectrum(flat(0).map((_, i) => i / 23));
  for (let i = 1; i < bars.length; i++) assert.ok(bars[i] > bars[i - 1], `bar ${i} <= bar ${i - 1}`);
  assert.ok(bars[0] > 0 && bars[0] < .1);
  assert.ok(bars[17] > .9 && bars[17] <= 1);
});

test("bars between bands read both of them", () => {
  // A one-step jump: the bars in between are a real interpolation, not a copy.
  assert.deepEqual(resampleSpectrum([0, 1], 4), [0, .25, .75, 1]);
  assert.deepEqual(resampleSpectrum([0, 1], 1), [.5]);
  assert.deepEqual(resampleSpectrum([1, 0], 2), [1, 0]);
  assert.deepEqual(resampleSpectrum([0, 0, 1, 1], 3).map((v) => +v.toFixed(2)), [0, .5, 1]);
});

test("values outside 0..1 are clamped, not trusted", () => {
  assert.deepEqual(resampleSpectrum([-2, 3], 2), [0, 1]);
  assert.deepEqual(resampleSpectrum(flat(2), 3), [1, 1, 1]);
  assert.deepEqual(resampleSpectrum(flat(-1), 3), [0, 0, 0]);
});

test("no usable spectrum means null, so the meter keeps its old bars", () => {
  for (const value of [null, undefined, "", 0, {}, [1], [], [0, NaN], [0, 1, Infinity], [0, "1"]]) {
    assert.equal(resampleSpectrum(value), null, JSON.stringify(value));
  }
  assert.equal(resampleSpectrum([0, 1], 0), null);
  assert.equal(resampleSpectrum([0, 1], -3), null);
  assert.equal(resampleSpectrum([0, 1], 2.5), null);
});
