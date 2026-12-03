import { test } from "node:test";
import assert from "node:assert/strict";
import { expandLook, stepSpring, SWAP, BG_END, CLOSE_DAMPING, OPEN_DAMPING, CLOSE_AIM } from "../web/views/album/expand.js";
import { coverGeometry } from "../web/views/album/motionart.js";

const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);

// screen rect of the still layer for a look: it is laid out at its Fill size,
// centred, then translated and scaled
function artRect(look, still, W, H) {
  const w = still.w * look.art.s, h = still.h * look.art.s;
  const cx = W / 2 + look.art.x, cy = H / 2 + look.art.y;
  return { left: cx - w / 2, top: cy - h / 2, w, h };
}

const SIZES = [[2560, 1440], [1080, 1920]];
function setup(W, H, aspectVid = 0.75) {
  const cover = { x: W * 0.3, y: H * 0.42, w: Math.min(W, H) * 0.44 };
  return { W, H, cover, still: coverGeometry(1, W, H), vid: coverGeometry(aspectVid, W, H), radius: 0.03 * Math.min(W, H) };
}

test("p = 0: the moving cover sits exactly on the collapsed cover, corners and dimming included", () => {
  for (const [W, H] of SIZES) for (const m of [0, 1]) for (const dim of [1, 0.55]) {
    const o = setup(W, H);
    const l = expandLook({ ...o, p: 0, m, dim });
    const r = artRect(l, o.still, W, H);
    near(r.left, o.cover.x - o.cover.w / 2, 1e-6, "left");
    near(r.top, o.cover.y - o.cover.w / 2, 1e-6, "top");
    near(r.w, o.cover.w, 1e-6, "w");
    near(r.h, o.cover.w, 1e-6, "h");
    near(l.art.r * l.art.s, o.radius, 1e-6, "radius on screen");
    near(l.art.op, dim);
    assert.equal(l.bg, 0); assert.equal(l.info, 0); assert.equal(l.chrome, 0); assert.equal(l.video, 0);
    assert.equal(l.shadowSlot, 1); assert.equal(l.shadowBig, 0);
    assert.equal(l.controlsInside, false);
    assert.equal(l.hideSlot, true);
  }
});

test("p = 1: exactly the Fit and Fill places", () => {
  for (const [W, H] of SIZES) {
    const o = setup(W, H);
    const fit = artRect(expandLook({ ...o, p: 1, m: 0 }), o.still, W, H);
    const side = Math.min(W, H);
    near(fit.w, side, 1e-6); near(fit.h, side, 1e-6);
    near(fit.left, (W - side) / 2, 1e-6); near(fit.top, (H - side) / 2, 1e-6);
    const l = expandLook({ ...o, p: 1, m: 1 });
    const fill = artRect(l, o.still, W, H);
    near(fill.w, Math.max(W, H), 1e-6); near(fill.h, Math.max(W, H), 1e-6);
    near(l.art.x, o.still.offX, 1e-9); near(l.art.y, o.still.offY, 1e-9);
    assert.ok(fill.left <= 1e-6 && fill.top <= 1e-6 && fill.left + fill.w >= W - 1e-6 && fill.top + fill.h >= H - 1e-6, "covers the window");
    assert.equal(l.art.r, 0);
    for (const k of ["bg", "info", "chrome", "video", "shadowBig"]) assert.equal(l[k], 1, k);
    assert.equal(l.shadowSlot, 0);
    assert.equal(l.art.op, 1);
    assert.equal(l.controlsInside, true);
    // the video at its own Fit / Fill place
    const vEnd = o.vid.fitScale + (1 - o.vid.fitScale) * 1;
    near(l.vid.s, vEnd, 1e-12); near(l.vid.x, o.vid.offX, 1e-9); near(l.vid.y, o.vid.offY, 1e-9);
    const lf = expandLook({ ...o, p: 1, m: 0 });
    near(lf.vid.s, o.vid.fitScale, 1e-12); near(lf.vid.x, 0, 1e-9); near(lf.vid.y, 0, 1e-9);
  }
});

test("continuous in p: small steps make small changes everywhere (no jump on reversal)", () => {
  for (const [W, H] of SIZES) for (const m of [0, 0.5, 1]) {
    const o = setup(W, H);
    let prev = null;
    for (let i = -100; i <= 1200; i++) {
      const p = i / 1000;  // -0.1 .. 1.2, beyond both ends as a spring can be
      const l = expandLook({ ...o, p, m, dim: 0.55 });
      const r = artRect(l, o.still, W, H);
      const cur = [r.left, r.top, r.w, l.art.r * l.art.s, l.vid.x, l.vid.y, l.vid.s * o.vid.w];
      const ops = [l.art.op, l.bg, l.info, l.chrome, l.video, l.shadowSlot, l.shadowBig];
      if (prev) {
        // 0.001 of progress moves nothing by more than ~2.6 px and no opacity by more than 0.003
        cur.forEach((v, k) => assert.ok(Math.abs(v - prev.cur[k]) < 3, `geometry ${k} jumps at p=${p}`));
        ops.forEach((v, k) => assert.ok(Math.abs(v - prev.ops[k]) <= 0.0026, `opacity ${k} jumps at p=${p}`));
      }
      prev = { cur, ops };
    }
  }
});

test("reversal from any point: the frame is the same whichever way p got there", () => {
  const o = setup(2560, 1440);
  for (let i = 0; i <= 20; i++) {
    const p = i / 20;
    const a = expandLook({ ...o, p, m: 1 }), b = expandLook({ ...o, p, m: 1 });
    assert.deepEqual(a, b);
  }
  // and the spring keeps position and velocity when the target flips mid-way
  let p = 0, v = 0;
  for (let t = 0; t < 120; t += 16) [p, v] = stepSpring(p, v, 1, 16, OPEN_DAMPING);
  const before = p;
  const [p2] = stepSpring(p, v, 0, 16, CLOSE_DAMPING);
  assert.ok(p2 > before - 0.1 && p2 < before + 0.2, "one frame after reversing, still near where it was");
  assert.ok(v > 0, "it was still moving out when reversed");
});

test("the controls move only while both places are invisible", () => {
  const o = setup(2560, 1440);
  for (const p of [SWAP - 1e-9, SWAP]) {
    const l = expandLook({ ...o, p });
    near(l.bg, 1, 1e-6, "backdrop opaque: the collapsed view is hidden");
    near(l.info, 0, 1e-6, "overlay text invisible");
  }
  assert.ok(SWAP >= BG_END);
});

test("opening overshoots a little and settles; closing lands without passing the slot", () => {
  let p = 0, v = 0, max = 0;
  for (let t = 0; t < 2000; t += 4) { [p, v] = stepSpring(p, v, 1, 4, OPEN_DAMPING); max = Math.max(max, p); }
  assert.ok(max > 1.02 && max < 1.15, `overshoot ${max}`);
  near(p, 1, 1e-3);
  // closing (as album.js runs it): aim just past the slot, stop when p reaches 0
  let t = 0, last = p, lastStep = 0, rises = 0;
  while (p > 0 && t < 2000) {
    [p, v] = stepSpring(p, v, CLOSE_AIM, 16, CLOSE_DAMPING);
    if (p > last) rises++;
    lastStep = last - p; last = p; t += 16;
  }
  assert.equal(rises, 0, "closing never moves back out");
  assert.ok(t > 250 && t < 700, `lands after ${t} ms`);
  assert.ok(lastStep < 0.006, `lands gently (last frame moved ${lastStep} of the way)`);
});

test("reduced motion: no movement, only fades", () => {
  const o = setup(1080, 1920);
  const a = expandLook({ ...o, p: 0.2, reduced: true }), b = expandLook({ ...o, p: 0.9, reduced: true });
  assert.deepEqual([a.art.x, a.art.y, a.art.s], [b.art.x, b.art.y, b.art.s]);
  near(a.art.op, 0.2); near(a.bg, 0.2); near(b.info, 0.9);
  assert.equal(a.hideSlot, false);
  assert.equal(expandLook({ ...o, p: 0, reduced: true }).art.op, 0);
});

test("without a video there is no video layer", () => {
  const o = setup(2560, 1440);
  assert.equal(expandLook({ ...o, vid: null, p: 0.5 }).vid, null);
});
