import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { edgeMap, placement } from "../web/shared/liquid-glass.js";

const at = (map, x, y) => {
  const i = (y * map.width + x) * 4;
  return [map.data[i], map.data[i + 1], map.data[i + 2], map.data[i + 3]];
};

test("edge map: flat in the middle, pulled inward at every edge", () => {
  const map = edgeMap(150, 120, 11);
  assert.equal(map.width, 150);
  assert.equal(map.height, 120);
  assert.equal(map.data.length, 150 * 120 * 4);
  assert.deepEqual(at(map, 75, 60), [128, 128, 128, 255]);
  assert.ok(at(map, 0, 60)[0] > 200, "left edge samples to the right");
  assert.ok(at(map, 149, 60)[0] < 56, "right edge samples to the left");
  assert.ok(at(map, 75, 0)[1] > 200, "top edge samples downward");
  assert.ok(at(map, 75, 119)[1] < 56, "bottom edge samples upward");
  const corner = at(map, 1, 1);
  assert.ok(corner[0] > 150 && corner[1] > 150, "corners pull in diagonally");
});

test("edge map: tiny or odd sizes never throw and stay in range", () => {
  for (const [w, h, r] of [[0, 0, 0], [1, 1, 50], [3.4, 9.7, 2], [40, 12, 100]]) {
    const map = edgeMap(w, h, r);
    assert.ok(map.width >= 2 && map.height >= 2);
    assert.ok(map.data.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));
  }
});

test("placement: always drops down; scrolls when the room below is short; flips sideways only when needed", () => {
  const view = { width: 780, height: 640 };
  const button = { top: 384, bottom: 416, left: 158, right: 263 };
  assert.deepEqual(placement(button, { width: 480, height: 192 }, view), { v: "down", h: "right", maxHeight: null });
  // too tall for the room below: still down, capped to the room (640 - 384 - 8)
  assert.deepEqual(placement(button, { width: 480, height: 400 }, view), { v: "down", h: "right", maxHeight: 248 });
  // a button near the right edge opens leftward
  assert.equal(placement({ top: 100, bottom: 132, left: 600, right: 700 }, { width: 480, height: 192 }, view).h, "left");
  // no room either way: the side with more room
  assert.equal(placement({ top: 100, bottom: 132, left: 200, right: 300 }, { width: 900, height: 192 }, view).h, "right");
});

test("the installed app ships the liquid glass files Home loads from web/shared", () => {
  const pkg = JSON.parse(readFileSync(new URL("../electron/package.json", import.meta.url), "utf8"));
  const shipped = pkg.build.extraResources.map((r) => r.to);
  for (const f of ["liquid-glass.js", "liquid-glass.css", "quality.js"]) assert.ok(shipped.includes(`web/shared/${f}`), f);
  const html = readFileSync(new URL("../electron/home/renderer/index.html", import.meta.url), "utf8");
  assert.match(html, /web\/shared\/liquid-glass\.css/);
  assert.match(html, /class="[^"]*lg-popover[^"]*" id="customise-popover"/);
  assert.match(html, /<div class="lg-content customise-content">/);
});
