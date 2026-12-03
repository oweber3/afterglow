import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseArt, coverGeometry, cropPosition, normMode, DEFAULT_MODE, pickMotion } from "../web/views/album/motionart.js";

const SQ = "/motion/a-square.mp4", TALL = "/motion/a-tall.mp4", WIDE = "/motion/a-wide.mp4";
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("landscape 2560x1440: square over tall, crop biased upward", () => {
  const c = chooseArt({ square: SQ, tall: TALL }, 2560, 1440);
  assert.equal(c.url, SQ);
  assert.equal(c.variant, "square");
  assert.deepEqual(c.position, { x: 0.5, y: 0.4 });
  near(c.crop.x, 0);
  near(c.crop.y, 1 - 1440 / 2560);  // 43.75 % of the height cut off
  const g = coverGeometry(1, 2560, 1440);
  assert.equal(g.w, 2560); assert.equal(g.h, 2560);
  near(g.fitScale, 1440 / 2560);
  near(g.offY, 0.1 * (2560 - 1440));  // shifted down: 40 % of the crop above, 60 % below
  near(g.offX, 0);
});

test("portrait 1080x1920: tall when there is one", () => {
  const c = chooseArt({ square: SQ, tall: TALL }, 1080, 1920);
  assert.equal(c.url, TALL);
  assert.equal(c.variant, "tall");
  assert.deepEqual(c.position, { x: 0.5, y: 0.5 });
  near(c.crop.x, 1 - 1080 / 1440);  // 25 % of the width
  near(c.crop.y, 0);
  const g = coverGeometry(3 / 4, 1080, 1920);
  near(g.w, 1440); near(g.h, 1920);
  near(g.w * g.fitScale, 1080); near(g.h * g.fitScale, 1440);  // Fit: as before, 1080x1440
  near(g.offX, 0); near(g.offY, 0);
});

test("portrait without tall: square", () => {
  const c = chooseArt({ square: SQ, tall: null }, 1080, 1920);
  assert.equal(c.url, SQ);
  near(c.crop.x, 1 - 1080 / 1920);  // 43.75 % of the width
});

test("landscape with only tall still uses it", () => {
  const c = chooseArt({ tall: TALL }, 2560, 1440);
  assert.equal(c.url, TALL);
  near(c.crop.y, 1 - 1440 / (2560 / 0.75));
});

test("wide (optional) wins on landscape, not on portrait", () => {
  const m = { square: SQ, tall: TALL, wide: WIDE };
  const l = chooseArt(m, 2560, 1440);
  assert.equal(l.url, WIDE);
  near(l.crop.x, 0); near(l.crop.y, 0);
  assert.equal(chooseArt(m, 1080, 1920).url, TALL);
  assert.equal(chooseArt({ square: SQ, wide: WIDE }, 1080, 1920).url, SQ);
});

test("stills only: the still cover, square", () => {
  for (const m of [undefined, null, {}, { square: null, tall: null }, "x", { square: "http://evil/x.mp4" }, { tall: "/motion/../x.mp4" }]) {
    const c = chooseArt(m, 2560, 1440);
    assert.equal(c.url, null);
    assert.equal(c.variant, "still");
    assert.equal(c.aspect, 1);
    near(c.crop.y, 0.4375);
  }
  near(chooseArt(null, 1080, 1920).crop.x, 0.4375);
});

test("Fit of the still cover is unchanged: min(W, H) square, centred", () => {
  for (const [W, H] of [[2560, 1440], [1080, 1920], [1000, 1000]]) {
    const g = coverGeometry(1, W, H);
    near(g.w * g.fitScale, Math.min(W, H));
    near(g.h * g.fitScale, Math.min(W, H));
  }
});

test("crop position", () => {
  assert.deepEqual(cropPosition(2560, 1440), { x: 0.5, y: 0.4 });
  assert.deepEqual(cropPosition(1080, 1920), { x: 0.5, y: 0.5 });
});

test("mode: a monitor with no saved choice is Fit; only 'fill' opts in", () => {
  assert.equal(DEFAULT_MODE, "fit");
  for (const v of [null, undefined, "", "fit", "FILL", "cover", "1"]) assert.equal(normMode(v), "fit");
  assert.equal(normMode("fill"), "fill");
});

test("pickMotion keeps its old shape", () => {
  assert.deepEqual(pickMotion({ square: SQ, tall: TALL }, 1080, 1920), { url: TALL, variant: "tall" });
  assert.deepEqual(pickMotion({ square: SQ, tall: TALL }, 2560, 1440), { url: SQ, variant: "square" });
  assert.equal(pickMotion(null, 100, 100), null);
});
