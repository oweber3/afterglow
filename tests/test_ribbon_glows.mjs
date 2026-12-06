import { test } from "node:test";
import assert from "node:assert/strict";
import { ribbonGlowSize } from "../web/views/ribbon/glows.js";

test("Ribbon glow textures are reused across nearby radii and halve in Balanced", () => {
  assert.equal(ribbonGlowSize(47, 1), 96);
  assert.equal(ribbonGlowSize(48, 1), 96);
  assert.equal(ribbonGlowSize(49, 1), 112);
  assert.equal(ribbonGlowSize(49, 0.5), 56);
  assert.equal(ribbonGlowSize(0.1, 0.5), 8);
  assert.equal(ribbonGlowSize(1024, 1), 512);
});
