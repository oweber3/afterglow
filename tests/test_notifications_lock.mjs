// The Notifications look's lock-screen header (web/views/notifications/lockscreen.js): the clock's
// words, the card's times and where the feed's band goes under the header.
import test from "node:test";
import assert from "node:assert/strict";
import {
  bandPlacement, feedUnit, HEADER, lockDate, lockTime, playTimes,
} from "../web/views/notifications/lockscreen.js";
import { SIZING } from "../web/views/notifications/feed.js";
import { METRICS } from "../web/views/notifications/plan.js";

test("the clock: hour and minute without AM/PM, and the long date", () => {
  const d = new Date(2026, 11, 9, 16, 5);
  assert.equal(lockTime(d, "en-US"), "4:05");
  assert.equal(lockTime(d, "en-GB"), "16:05");
  assert.equal(lockDate(d, "en-US"), "Wednesday, December 9");
});

test("the card's times: elapsed, minus the remaining, and the share played", () => {
  assert.deepEqual(playTimes(13_400, 45_000), { elapsed: "0:13", remaining: "−0:31", progress: 13_400 / 45_000 });
  assert.deepEqual(playTimes(-5, 45_000).elapsed, "0:00");
  assert.equal(playTimes(99_000, 45_000).progress, 1, "never past the end");
  assert.deepEqual(playTimes(5_000, null), { elapsed: "0:05", remaining: "--:--", progress: 0 });
});

test("the band stays put while the header fits above it, and moves under it when it does not", () => {
  const h = 1000;
  assert.deepEqual(bandPlacement(200, h, 10), { top: HEADER.feedTop * h, height: HEADER.feedHeight * h });
  const low = bandPlacement(420, h, 20);
  assert.equal(low.top, 440);
  assert.ok(low.top + low.height <= h * (1 - HEADER.feedFloor) + 1e-9, "keeps room at the bottom");
  assert.ok(low.height > 0);
});

test("feedUnit is the feed's own unit, so the card is a notification wide", () => {
  const band = 560, width = 1600, scale = 1.08;
  const byHeight = (band * SIZING.bandShare * scale) / SIZING.referenceLine * SIZING.boost;
  assert.equal(feedUnit(band, width, scale), Math.min(byHeight, (width * SIZING.widthShare) / METRICS.columnWidth));
  assert.ok(feedUnit(band, 300, scale) < feedUnit(band, width, scale), "a narrow screen limits it by width");
});

test("Top of screen: nothing, the clock or the song; anything else is nothing", async () => {
  const { topChoice } = await import("../web/views/notifications/lockscreen.js");
  assert.equal(topChoice(undefined), "none");
  assert.equal(topChoice({ notifications_top: "clock" }), "clock");
  assert.equal(topChoice({ notifications_top: "song" }), "song");
  assert.equal(topChoice({ notifications_top: "both" }), "none");
});
