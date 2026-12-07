import { test } from "node:test";
import assert from "node:assert/strict";
import { listHeight } from "../home/renderer/customise.mjs";

test("a dropdown list drops from its box in full when it fits, else stops halfway through a row", () => {
  assert.equal(listHeight(6, 200, 640), null);                 // 6 rows from y=200: fits
  // from y=521 in a 640px window: 111px of room, so 3.5 rows (4 + 3.5 * 28)
  assert.equal(listHeight(6, 521, 640), 102);
  const h = listHeight(7, 480, 640);
  assert.ok(h <= 640 - 8 - 480, "never past the window's edge");
  assert.equal((h - 4) % 28, 14, "the last visible row is cut in half");
  assert.equal(listHeight(7, 620, 640), 46, "always at least one and a half rows");
});
