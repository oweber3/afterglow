import { test } from "node:test";
import assert from "node:assert/strict";
import { starGlowSize } from "../web/views/constellation/glows.js";

test("star glow size buckets keep nearby radii in one sprite and halve its resolution in Balanced", () => {
  assert.equal(starGlowSize(30, 2, 1), 128);
  assert.equal(starGlowSize(31, 2, 1), 128);
  assert.equal(starGlowSize(33, 2, 1), 160);
  assert.equal(starGlowSize(31, 2, 0.5), 64);
  assert.equal(starGlowSize(1, 1, 0.5), 16);
  assert.equal(starGlowSize(9999, 2, 1), 1024);
});
