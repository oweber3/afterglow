import assert from "node:assert/strict";
import test from "node:test";

import { projectWord, wheelMetrics, wordAngle, wordPose, wordWindow } from "../web/views/lens/geometry.js";
import { highlightColor, wordStyle } from "../web/views/lens/typography.js";

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);

test("the center word is flat, full size, and fully visible", () => {
  assert.deepEqual(projectWord(0), { scale: 1, opacity: 1 });
});

test("the upcoming word stays larger than the outgoing word", () => {
  const next = projectWord(1);
  const previous = projectWord(-1);

  assert.ok(next.scale >= 0.50 && next.scale < 0.65);
  assert.ok(next.scale > previous.scale);
  assert.ok(next.opacity > previous.opacity);
});

test("off-center words shrink uniformly and fade to the hidden edge", () => {
  const nearCenter = projectWord(0.3);
  const nearEdge = projectWord(1.2);
  assert.ok(nearCenter.scale > nearEdge.scale && nearEdge.scale > 0);
  assert.ok(nearCenter.opacity > nearEdge.opacity && nearEdge.opacity > 0);
  assert.equal(projectWord(1.5).opacity, 0);
  assert.equal(projectWord(-1.5).opacity, 0);
  assert.equal(projectWord(2).opacity, 0);
});

test("a line starts alone and its upcoming word is revealed within the same line", () => {
  assert.deepEqual(wordWindow(0, 0, 8), [0, 0]);
  assert.deepEqual(wordWindow(0, 0, 8, true), [0, 1]);
  assert.deepEqual(wordWindow(1, 1, 8), [0, 2]);
  assert.deepEqual(wordWindow(7, 7, 8), [6, 7]);
  assert.deepEqual(wordWindow(0, 0, 1), [0, 0]);
});

test("words enter and leave the three-word window at the hidden edge", () => {
  assert.deepEqual(wordWindow(3.49, 4, 8), [2, 4]);
  assert.deepEqual(wordWindow(3.5, 4, 8), [3, 5]);
  near(wordAngle(0), 0);
  assert.ok(projectWord(1).opacity > 0);
});

test("type size varies through the line and stays stable on repeat", () => {
  assert.deepEqual(wordStyle("out", 2, 0), wordStyle("out", 2, 0));
  const styles = Array.from({ length: 8 }, (_, index) => wordStyle("out", 2, index));
  assert.ok(new Set(styles.map(({ size }) => size)).size > 1);
});

test("a held word stays centered until the short roll into the next timestamp", () => {
  const words = [{ start_ms: 1000 }, { start_ms: 1900 }, { start_ms: 2400 }];
  assert.deepEqual(wordPose(words, 0, 1100), { center: 0, preview: 0 });
  assert.deepEqual(wordPose(words, 0, 1650), { center: 0, preview: 1 });

  near(wordPose(words, 0, 1810).center, 0.5);
  assert.deepEqual(wordPose(words, 1, 1900), { center: 1, preview: 1 });
  assert.deepEqual(wordPose(words, 1, 2210), { center: 1, preview: 1 });
  assert.equal(wordPose(words, 2, 2600).center, 2);
});

test("fast words shorten the roll and an isolated word has no preview", () => {
  const words = [{ start_ms: 1000 }, { start_ms: 1120 }];
  assert.equal(wordPose(words, 0, 1075).center, 0);
  assert.ok(wordPose(words, 0, 1095).center > 0);
  near(wordPose(words, 0, 1120).center, 1);
  assert.deepEqual(wordPose([{ start_ms: 1000 }], 0, 1200), { center: 0, preview: 0 });
});

test("the incoming and outgoing faces turn together at constant angular spacing", () => {
  const first = 5;
  const second = first + 1;
  const midpoint = first + 0.5;
  const outgoing = wordAngle(first) - wordAngle(midpoint);
  const incoming = wordAngle(second) - wordAngle(midpoint);
  near(outgoing, Math.PI / 8);
  near(incoming, -Math.PI / 8);
  near(wordAngle(second) - wordAngle(first), incoming - outgoing);
  near(wordAngle(second) - wordAngle(second), 0);
});

test("the wheel fits both screen shapes and makes room for larger text", () => {
  const landscape = wheelMetrics(2560, 1440, 1);
  const portrait = wheelMetrics(1080, 1920, 1);
  const large = wheelMetrics(2560, 1440, 1.5);
  assert.ok(landscape.radius > portrait.radius && large.radius > landscape.radius);
  assert.ok(large.heightLimit <= 1440 * 0.33);
  assert.ok(large.radius > large.heightLimit && portrait.radius > portrait.heightLimit);
  assert.equal(portrait.perspective, 1512);
});

test("the highlight prefers a theme color readable with black text", () => {
  assert.equal(highlightColor("#ff9f1c", ["#ffe0a3"]), "#ff9f1c");
  assert.equal(highlightColor("#0b1020", ["#001123", "#d9b8ff"]), "#d9b8ff");
  assert.equal(highlightColor("#0b1020", []), "color-mix(in srgb, #0b1020 50%, white)");
  assert.equal(highlightColor(), "#fff");
});
