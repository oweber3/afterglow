import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dragPan, canPan, easePan, normPan, albumKey, readPans, rememberPan, expandLook, PAN_MAX_ALBUMS,
} from "../web/views/album/expand.js";
import { coverGeometry, cropPosition, ASPECT } from "../web/views/album/motionart.js";

const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const SIZES = [[2560, 1440], [1080, 1920]];

// the shown layer's rect on screen in Fill for a crop position
function fillRect(aspect, W, H, pos) {
  const g = coverGeometry(aspect, W, H, pos);
  return { g, left: W / 2 + g.offX - g.w / 2, top: H / 2 + g.offY - g.h / 2, w: g.w, h: g.h };
}
const noGaps = (r, W, H) => r.left <= 1e-6 && r.top <= 1e-6 && r.left + r.w >= W - 1e-6 && r.top + r.h >= H - 1e-6;

test("the artwork follows the pointer 1:1 inside its range", () => {
  for (const [W, H] of SIZES) for (const aspect of [ASPECT.still, ASPECT.tall]) {
    const start = cropPosition(W, H);
    const before = fillRect(aspect, W, H, start);
    for (const [dx, dy] of [[10, 0], [-25, 0], [0, 12], [0, -7], [8, -9]]) {
      const pos = dragPan(start, dx, dy, before.g, W, H);
      const after = fillRect(aspect, W, H, pos);
      // an axis with room moves exactly with the pointer; one without does not move
      const rx = before.g.w - W, ry = before.g.h - H;
      near(after.left - before.left, rx > 0.5 ? dx : 0, 1e-6, `x ${W}x${H} a${aspect}`);
      near(after.top - before.top, ry > 0.5 ? dy : 0, 1e-6, `y ${W}x${H} a${aspect}`);
    }
  }
});

test("never past the edges: any drag, any size, no gaps", () => {
  for (const [W, H] of SIZES) for (const aspect of [ASPECT.still, ASPECT.tall, ASPECT.wide]) {
    const g = coverGeometry(aspect, W, H);
    for (const dx of [-1e5, -3000, -1, 0, 1, 3000, 1e5]) for (const dy of [-1e5, -900, 0, 900, 1e5]) {
      const pos = dragPan({ x: 0.5, y: 0.4 }, dx, dy, g, W, H);
      assert.ok(pos.x >= 0 && pos.x <= 1 && pos.y >= 0 && pos.y <= 1);
      assert.ok(noGaps(fillRect(aspect, W, H, pos), W, H), `${W}x${H} a${aspect} ${dx},${dy}`);
    }
  }
});

test("dragging to an edge shows exactly that edge of the artwork", () => {
  const [W, H] = [2560, 1440];
  const g = coverGeometry(1, W, H);
  const top = fillRect(1, W, H, dragPan({ x: 0.5, y: 0.4 }, 0, 1e5, g, W, H));
  near(top.top, 0, 1e-6);
  const bottom = fillRect(1, W, H, dragPan({ x: 0.5, y: 0.4 }, 0, -1e5, g, W, H));
  near(bottom.top + bottom.h, H, 1e-6);
  const [pw, ph] = [1080, 1920];
  const gp = coverGeometry(1, pw, ph);
  const left = fillRect(1, pw, ph, dragPan({ x: 0.5, y: 0.5 }, 1e5, 0, gp, pw, ph));
  near(left.left, 0, 1e-6);
  const right = fillRect(1, pw, ph, dragPan({ x: 0.5, y: 0.5 }, -1e5, 0, gp, pw, ph));
  near(right.left + right.w, pw, 1e-6);
});

test("past the edge and back: the picture moves again as soon as the pointer comes back", () => {
  const [W, H] = [2560, 1440];
  const g = coverGeometry(1, W, H);
  const start = { x: 0.5, y: 0.4 };
  // relative to the press, so pulling back after overshooting picks up from the edge clamp
  const far = dragPan(start, 0, 5000, g, W, H);
  assert.equal(far.y, 0);
  const back = dragPan(start, 0, -10, g, W, H);
  near(back.y, 0.4 + 10 / (g.h - H), 1e-12);
});

test("canPan: only when something is cropped", () => {
  assert.equal(canPan(coverGeometry(1, 1000, 1000), 1000, 1000), false);
  assert.equal(canPan(coverGeometry(1, 2560, 1440), 2560, 1440), true);
  assert.equal(canPan(coverGeometry(0.75, 1080, 1920), 1080, 1920), true);
  assert.equal(canPan(null, 100, 100), false);
  const p = dragPan({ x: 0.3, y: 0.7 }, 50, 50, coverGeometry(1, 1000, 1000), 1000, 1000);
  assert.deepEqual(p, { x: 0.3, y: 0.7 });
});

test("easePan: starts at from, lands exactly on to, monotonic", () => {
  const a = { x: 0.1, y: 0.9 }, b = { x: 0.5, y: 0.4 };
  assert.deepEqual(easePan(a, b, 0), a);
  assert.deepEqual(easePan(a, b, -1), a);
  assert.deepEqual(easePan(a, b, 1), b);
  assert.deepEqual(easePan(a, b, 7), b);
  let last = a.x;
  for (let t = 0.05; t < 1; t += 0.05) {
    const p = easePan(a, b, t);
    assert.ok(p.x >= last - 1e-12);
    last = p.x;
  }
});

test("normPan and readPans reject bad stored values", () => {
  assert.deepEqual(normPan([0.2, 0.3]), { x: 0.2, y: 0.3 });
  assert.deepEqual(normPan({ x: 2, y: -1 }), { x: 1, y: 0 });
  for (const bad of [null, "x", [1], [NaN, 0], { x: "1", y: 0 }, [0, Infinity]]) assert.equal(normPan(bad), null);
  assert.deepEqual(readPans(""), {});
  assert.deepEqual(readPans("not json"), {});
  assert.deepEqual(readPans("[1,2]"), {});
  assert.deepEqual(readPans(JSON.stringify({ a: [0.1, 0.2], b: "x", c: [5, 0.5] })), { a: [0.1, 0.2], c: [1, 0.5] });
});

test("albumKey: per album, case-insensitive, art as fallback", () => {
  assert.equal(albumKey({ artist: "Low Tide", album: "Glass Rooms" }), albumKey({ artist: "low tide ", album: "GLASS ROOMS" }));
  assert.notEqual(albumKey({ artist: "A", album: "X" }), albumKey({ artist: "B", album: "X" }));
  assert.equal(albumKey({ artist: "A", album: "", art_url: "/art/ab.jpg" }), "u:/art/ab.jpg");
  assert.equal(albumKey({ artist: "A" }), null);
  assert.equal(albumKey(null), null);
});

test("rememberPan: most recent last, capped, null forgets, rounded", () => {
  let m = {};
  for (let i = 0; i < PAN_MAX_ALBUMS + 25; i++) m = rememberPan(m, `a:k${i}`, { x: 0.123456789, y: 1 });
  const keys = Object.keys(m);
  assert.equal(keys.length, PAN_MAX_ALBUMS);
  assert.equal(keys[0], "a:k25");
  assert.deepEqual(m["a:k30"], [0.1235, 1]);
  m = rememberPan(m, "a:k25", { x: 0, y: 0 });   // used again: now the newest
  assert.equal(Object.keys(m).at(-1), "a:k25");
  m = rememberPan(m, "a:k26", null);
  assert.equal("a:k26" in m, false);
  assert.ok(JSON.stringify(m).length < 8000, "store stays small");
});

test("open/close lands on the chosen crop: p = 1 in Fill is exactly the dragged place, Fit is unchanged", () => {
  for (const [W, H] of SIZES) {
    const pos = { x: 0.1, y: 0.95 };
    const still = coverGeometry(1, W, H, pos);
    const cover = { x: W * 0.3, y: H * 0.4, w: Math.min(W, H) * 0.44 };
    const fill = expandLook({ p: 1, m: 1, W, H, cover, still });
    near(fill.art.x, still.offX); near(fill.art.y, still.offY);
    const fit = expandLook({ p: 1, m: 0, W, H, cover, still });
    near(fit.art.x, 0); near(fit.art.y, 0);
    // a slow approach: the place moves continuously towards the crop, no jump at the end
    const prev = expandLook({ p: 0.99, m: 1, W, H, cover, still });
    near(prev.art.x, fill.art.x, Math.abs(cover.x - W / 2 - fill.art.x) * 0.0101 + 1e-6);
  }
});
