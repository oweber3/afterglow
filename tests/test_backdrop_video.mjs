// Live album art in the view backgrounds: which video (if any) a backdrop plays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { motionSource, backdropVideo, sceneKey, VIDEO_MODES, VIDEO_MIN_FPS } from "../web/shared/backdrop.js";

const SQ = "/motion/a-square.mp4", TALL = "/motion/a-tall.mp4";
const MOTION = { square: SQ, tall: TALL };
const base = { mode: "cover", track: { id: "t", motion: MOTION }, settings: {}, width: 2560, height: 1440, reduced: false, still: false };

test("motionSource: tall on a portrait screen when there is one, else square; only plain /motion/ paths", () => {
  assert.equal(motionSource(MOTION, 1080, 1920), TALL);
  assert.equal(motionSource(MOTION, 2560, 1440), SQ);
  assert.equal(motionSource(MOTION, 1000, 1000), SQ);
  assert.equal(motionSource({ square: SQ, tall: null }, 1080, 1920), SQ);
  assert.equal(motionSource({ square: null, tall: TALL }, 2560, 1440), TALL);
  for (const m of [undefined, null, {}, "x", { square: "http://evil/x.mp4" }, { tall: "/motion/../x.mp4" }, { square: "/art/x.mp4" }]) {
    assert.equal(motionSource(m, 1080, 1920), null, JSON.stringify(m));
  }
});

test("backdropVideo: the video plays in the sharp-cover background only; blurred, colour and black keep their stills", () => {
  assert.deepEqual(VIDEO_MODES, ["cover"]);
  assert.equal(backdropVideo(base), SQ);
  assert.equal(backdropVideo({ ...base, width: 1080, height: 1920 }), TALL);
  for (const mode of ["art", "color", "black", "nope"]) assert.equal(backdropVideo({ ...base, mode }), null, mode);
});

test("backdropVideo: both switches, reduced motion, ?still=1, the frame cap and failures all fall back to the still", () => {
  assert.equal(backdropVideo({ ...base, settings: { motion_artwork: true, motion_backgrounds: true } }), SQ);
  assert.equal(backdropVideo({ ...base, settings: { motion_artwork: false } }), null);
  assert.equal(backdropVideo({ ...base, settings: { motion_backgrounds: false } }), null);
  assert.equal(backdropVideo({ ...base, settings: { motion_artwork: true, motion_backgrounds: false } }), null);
  assert.equal(backdropVideo({ ...base, reduced: true }), null);
  assert.equal(backdropVideo({ ...base, still: true }), null);
  assert.equal(backdropVideo({ ...base, fps: 60 }), SQ);
  assert.equal(backdropVideo({ ...base, fps: Infinity }), SQ);
  assert.equal(backdropVideo({ ...base, fps: VIDEO_MIN_FPS - 1 }), null);
  assert.equal(backdropVideo({ ...base, failed: new Set([SQ]) }), null);
  assert.equal(backdropVideo({ ...base, width: 1080, height: 1920, failed: new Set([SQ]) }), TALL);
});

test("backdropVideo: no track, no motion or a bad input is the still", () => {
  assert.equal(backdropVideo(null), null);
  assert.equal(backdropVideo({ ...base, track: null }), null);
  assert.equal(backdropVideo({ ...base, track: { id: "t" } }), null);
  assert.equal(backdropVideo({ ...base, track: { id: "t", motion: { square: null, tall: null } } }), null);
});

test("sceneKey ignores the video, so the motion arriving later does not rebuild the scene", () => {
  const t = { art_url: "/art/1.jpg", id: "1" };
  assert.equal(sceneKey("cover", t), sceneKey("cover", { ...t, motion: MOTION }));
});
