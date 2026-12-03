import { test } from "node:test";
import assert from "node:assert/strict";
import { hasLyricText } from "../web/shared/timing.js";

// --- synced lyrics with nothing to show ---------------------------------------

test("hasLyricText: only lines with non-blank text count", () => {
  assert.equal(hasLyricText(undefined), false);
  assert.equal(hasLyricText(null), false);
  assert.equal(hasLyricText([]), false);
  assert.equal(hasLyricText([{ start_ms: 0, end_ms: 900, text: "" }]), false);
  assert.equal(hasLyricText([{ start_ms: 0, text: "   " }, { start_ms: 5, text: "\t\n" }, null, {}]), false);
  assert.equal(hasLyricText([{ start_ms: 0, text: "" }, { start_ms: 4000, text: "Paper boats at noon" }]), true);
  assert.equal(hasLyricText([{ start_ms: 0, text: "灯りの下で" }]), true);
});
