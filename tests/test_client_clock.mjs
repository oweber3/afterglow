// web/shared/client.js: the position is interpolated with performance.now()
// between playback messages, so a jump of the PC's clock can't move it.
// Run: node --test tests/test_client_clock.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { AfterglowClient } from "../web/shared/client.js";

function make() {
  const t = { wall: 1_000_000, mono: 50 };
  const ag = new AfterglowClient({ autoConnect: false, wallClock: () => t.wall, monoClock: () => t.mono });
  ag._handle({ v: 1, type: "track", track: { id: "a", duration_ms: 200_000 } });
  return { ag, t };
}
const play = (pos, at, extra = {}) => ({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: pos,
  sampled_at_ms: at, rate: 1, reason: "", ...extra });

test("between messages the position follows performance.now(), not Date.now()", () => {
  const { ag, t } = make();
  ag._handle(play(10_000, t.wall));
  t.mono += 500;
  t.wall += 500 + 5000; // the PC's clock jumped 5 s ahead
  assert.equal(ag.positionMs(), 10_500);
  assert.equal(ag.livePositionMs(), 10_500);
  t.mono += 500;
  t.wall -= 9000; // ...and back
  assert.equal(ag.positionMs(), 11_000);
});

test("a message on the new clock re-anchors it", () => {
  const { ag, t } = make();
  ag._handle(play(10_000, t.wall));
  t.mono += 250;
  t.wall += 250 + 5000;
  ag._handle(play(10_250, t.wall, { reason: "seek" })); // the backend's push after the jump
  t.mono += 1000;
  t.wall += 1000;
  assert.equal(ag.positionMs(), 11_250);
  assert.equal(ag.nowMs(), t.wall);
});


test("an explicit time still means the wall clock, as before", () => {
  const { ag, t } = make();
  ag._handle(play(10_000, t.wall));
  assert.equal(ag.positionMs(t.wall + 300), 10_300);
});

test("a late message (busy page) is still read on the wall clock", () => {
  for (const late of [800, 8000]) { // found by review: 8 s late once rewound the lyrics
    const { ag, t } = make();
    const sent = t.wall;
    t.wall += late;
    ag._handle(play(10_000, sent));
    assert.equal(ag.positionMs(), 10_000 + late);
  }
});
