import { test } from "node:test";
import assert from "node:assert/strict";
import * as shared from "../web/shared/pan.js";
import * as expand from "../web/views/album/expand.js";
import * as motionart from "../web/views/album/motionart.js";
import {
  coverRect, cropPosition, dragPan, canPan, easePan, NO_PAN_SELECTOR, PAN_CLICK_PX, PAN_RESET_MS,
} from "../web/shared/pan.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("the Album view uses the shared pan helpers (one copy)", () => {
  for (const name of ["dragPan", "canPan", "easePan", "normPan", "albumKey", "readPans", "rememberPan", "PAN_CLICK_PX", "PAN_RESET_MS", "PAN_MAX_ALBUMS"]) {
    assert.equal(expand[name], shared[name], name);
  }
  assert.equal(motionart.cropPosition, shared.cropPosition);
  assert.equal(PAN_CLICK_PX, 5);
  assert.equal(PAN_RESET_MS, 260);
});

test("coverRect: covers the screen, positioned by the crop, never a gap", () => {
  for (const [W, H] of [[2560, 1440], [1080, 1920], [1000, 1000]]) {
    for (const aspect of [1, 16 / 9, 0.75]) {
      for (const pos of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 0.4 }, { x: 2, y: -1 }]) {
        const r = coverRect(aspect, W, H, pos);
        assert.ok(r.w >= W - 1e-6 && r.h >= H - 1e-6);
        near(r.w / r.h, aspect);
        assert.ok(r.x <= 1e-9 && r.x + r.w >= W - 1e-6, "no gap left or right");
        assert.ok(r.y <= 1e-9 && r.y + r.h >= H - 1e-6, "no gap top or bottom");
      }
    }
  }
  // a square cover on a landscape screen: full width, crop on y only
  const r = coverRect(1, 2560, 1440, { x: 0.5, y: 0 });
  assert.deepEqual([r.w, r.h, r.x + 0, r.y + 0], [2560, 2560, 0, 0]);
  assert.equal(coverRect(1, 2560, 1440, { x: 0.5, y: 1 }).y, 1440 - 2560);
  assert.deepEqual(coverRect(1, 2560, 1440), coverRect(1, 2560, 1440, cropPosition(2560, 1440)));
  assert.deepEqual(coverRect(NaN, 100, 50), coverRect(1, 100, 50));
});

test("dragging the cover background: 1:1 with the pointer, stops at the edges", () => {
  const W = 2560, H = 1440, g = coverRect(1, W, H, { x: 0.5, y: 0.5 });
  assert.ok(canPan(g, W, H));
  const start = { x: 0.5, y: 0.5 };
  const p = dragPan(start, 300, 100, g, W, H);
  assert.equal(p.x, 0.5, "nothing to pan sideways on a full-width cover");
  const before = coverRect(1, W, H, start), after = coverRect(1, W, H, p);
  near(after.y - before.y, 100, 1e-6);
  assert.deepEqual(dragPan(start, 0, 99999, g, W, H), { x: 0.5, y: 0 });
  assert.deepEqual(dragPan(start, 0, -99999, g, W, H), { x: 0.5, y: 1 });
  assert.ok(!canPan(coverRect(16 / 9, 1600, 900), 1600, 900), "an exact fit does not move");
  const e = easePan({ x: 0, y: 0 }, { x: 1, y: 1 }, 0.5);
  assert.ok(e.y > 0.5 && e.y < 1);
  assert.deepEqual(easePan({ x: 0, y: 0 }, { x: 1, y: 1 }, 1), { x: 1, y: 1 });
});

test("NO_PAN_SELECTOR: controls, the control bar and the quick panel keep their own presses", () => {
  for (const s of ["button", "input", "select", "a[href]", ".ag-cb", ".ag-qp", "[data-no-pan]"]) {
    assert.ok(NO_PAN_SELECTOR.split(",").includes(s), s);
  }
});
