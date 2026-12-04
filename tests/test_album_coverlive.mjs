import { test } from "node:test";
import assert from "node:assert/strict";
import { coverVideoUrl, createCoverLive } from "../web/views/album/coverlive.js";

const SQ = "/motion/a-square.mp4", TALL = "/motion/a-tall.mp4";
const track = { id: "t1", motion: { square: SQ, tall: TALL } };
const base = { track, settings: {}, reduced: false, still: false, width: 1600, height: 900 };

test("coverVideoUrl: the square video for the square cover; none under the switch, reduced motion, ?still=1", () => {
  assert.equal(coverVideoUrl(base), SQ);
  assert.equal(coverVideoUrl({ ...base, width: 900, height: 1600 }), SQ, "the cover is square, even on a tall window");
  assert.equal(coverVideoUrl({ ...base, settings: { motion_artwork: true } }), SQ);
  assert.equal(coverVideoUrl({ ...base, settings: { motion_artwork: false } }), null);
  // motion_backgrounds is for the backgrounds only: the cover follows motion_artwork alone
  assert.equal(coverVideoUrl({ ...base, settings: { motion_backgrounds: false } }), SQ);
  assert.equal(coverVideoUrl({ ...base, reduced: true }), null);
  assert.equal(coverVideoUrl({ ...base, still: true }), null);
  assert.equal(coverVideoUrl({ ...base, track: { id: "x" } }), null);
  assert.equal(coverVideoUrl({ ...base, track: null }), null);
  assert.equal(coverVideoUrl({ ...base, failed: new Set([SQ]) }), null);
});

// stand-ins for <video> and the host element
function fakeVideo() {
  const l = {}, cls = new Set();
  return {
    paused: true, attrs: {}, removed: false, className: "", plays: 0,
    classList: { add: (c) => cls.add(c), has: (c) => cls.has(c) },
    addEventListener(t, f) { (l[t] ||= []).push(f); },
    emit(t) { for (const f of l[t] || []) f(); },
    set src(v) { this.attrs.src = v; }, get src() { return this.attrs.src; },
    removeAttribute(k) { delete this.attrs[k]; },
    play() { this.paused = false; this.plays++; return Promise.resolve(); },
    pause() { this.paused = true; },
    load() {}, remove() { this.removed = true; },
  };
}
function rig() {
  const made = [];
  const host = { children: [], appendChild(v) { this.children.push(v); } };
  const live = createCoverLive({
    host,
    makeVideo: () => { const v = fakeVideo(); made.push(v); return v; },
    free: (v) => { v.pause(); v.removeAttribute("src"); v.removed = true; },
  });
  return { made, host, live };
}
const input = (o = {}) => ({ ...base, trackId: "t1", running: true, ...o });

test("the cover's video: not shown until it has a frame, then fades in and plays", () => {
  const { made, host, live } = rig();
  live.sync(input());
  assert.equal(made.length, 1);
  assert.equal(host.children[0], made[0]);
  assert.equal(made[0].src, SQ);
  assert.equal(made[0].className, "live");
  assert.ok(!made[0].classList.has("on"), "the still stays alone until a frame is ready");
  assert.equal(live.shown, false);
  made[0].emit("loadeddata");
  assert.ok(made[0].classList.has("on"));
  assert.equal(made[0].paused, false);
  assert.equal(live.shown, true);
});

test("the cover's video: same song and video is kept; a new song gets a new one", () => {
  const { made, live } = rig();
  live.sync(input()); made[0].emit("loadeddata");
  live.sync(input());
  assert.equal(made.length, 1);
  live.sync(input({ trackId: "t2" }));
  assert.equal(made.length, 2);
  assert.ok(made[0].removed);
});

test("the cover's video: pauses when the page is hidden, the song stops or the expanded cover is up; resumes after", () => {
  const { made, live } = rig();
  live.sync(input()); made[0].emit("loadeddata");
  assert.equal(made[0].paused, false);
  live.sync(input({ running: false }));
  assert.equal(made[0].paused, true);
  live.sync(input({ running: true }));
  assert.equal(made[0].paused, false);
  assert.equal(made.length, 1);
});

test("the cover's video: an error removes it, the still stays, and the same url is not tried again", () => {
  const { made, live } = rig();
  live.sync(input());
  made[0].emit("error");
  assert.ok(made[0].removed);
  assert.equal(live.video, null);
  assert.ok(live.failed.has(SQ));
  live.sync(input());
  assert.equal(made.length, 1, "not retried");
  // another song with another file is fine
  live.sync(input({ trackId: "t2", track: { id: "t2", motion: { square: "/motion/b-square.mp4" } } }));
  assert.equal(made.length, 2);
});

test("the cover's video: switching the setting off, reduced motion or no motion removes it", () => {
  for (const off of [{ settings: { motion_artwork: false } }, { reduced: true }, { track: { id: "t1" } }, { still: true }]) {
    const { made, live } = rig();
    live.sync(input()); made[0].emit("loadeddata");
    live.sync(input(off));
    assert.ok(made[0].removed, JSON.stringify(off));
    assert.equal(live.video, null);
    live.sync(input());
    assert.equal(made.length, 2, "coming back starts a fresh one");
  }
});

test("the cover's video: events of a dropped video are ignored (a stale one never shows)", () => {
  const { made, live } = rig();
  live.sync(input());
  live.sync(input({ settings: { motion_artwork: false } }));
  made[0].emit("loadeddata");
  assert.ok(!made[0].classList.has("on"));
  assert.equal(live.shown, false);
});
