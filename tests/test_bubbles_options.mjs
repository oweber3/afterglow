import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pickOption, staleKeys, nextHeader, HEADER_VALUES, BG_VALUES } from "../web/views/bubbles/options.js";

test("URL parameter over the settings field over the default", () => {
  assert.equal(pickOption(HEADER_VALUES, null, undefined), "song");
  assert.equal(pickOption(BG_VALUES, null, undefined), "black");
  assert.equal(pickOption(HEADER_VALUES, null, "clock"), "clock");
  assert.equal(pickOption(HEADER_VALUES, "none", "clock"), "none");
  assert.equal(pickOption(BG_VALUES, null, "art"), "art");
  assert.equal(pickOption(BG_VALUES, "black", "art"), "black");
  assert.equal(pickOption(HEADER_VALUES, "bogus", "both"), "both", "invalid URL value ignored");
  assert.equal(pickOption(BG_VALUES, null, "neon"), "black", "invalid setting ignored");
});

test("old per-monitor choices are found for removal, nothing else", () => {
  assert.deepEqual(staleKeys([
    "afterglow.bubbles.header.0,0,1080x1920", "afterglow.bubbles.background.-2560,0,2560x1440",
    "afterglow.album.lyrics.0,0,2560x1440", "afterglow.bubbles.other", "unrelated",
  ]), ["afterglow.bubbles.header.0,0,1080x1920", "afterglow.bubbles.background.-2560,0,2560x1440"]);
});

test("the view has no on-screen controls", () => {
  const html = readFileSync(new URL("../web/views/bubbles/index.html", import.meta.url), "utf8");
  assert.ok(!/<button|class="ui"|class="pill"/.test(html));
});

test("a click on the header steps song, clock, both, song; none comes back as song", () => {
  assert.equal(nextHeader("song"), "clock");
  assert.equal(nextHeader("clock"), "both");
  assert.equal(nextHeader("both"), "song");
  assert.equal(nextHeader("none"), "song");
  assert.equal(nextHeader(undefined), "song");
});
