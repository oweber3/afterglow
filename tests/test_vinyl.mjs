// The Vinyl look: where covers land in the rendered room, and which album is on the stand or the pile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { SCENES } from "../web/views/vinyl/scene.js";
import { carry, clipMatrix, corners, frontEdges, layoutFor, pilePose, placePlate, project, standPose } from "../web/views/vinyl/geometry.js";
import { coverOf, createPile, KEEP_MS, loadPile, PILE_MAX, sameCover, savePile, seedOf } from "../web/views/vinyl/pile.js";
import { fitSize, inkEdge } from "../web/views/vinyl/lyrics.js";

const near = (a, b, slack, note) => assert.ok(Math.abs(a - b) <= slack, `${note}: ${a} is not ${b}`);
const SCREENS = [[2560, 1440], [1920, 1200], [3440, 1440], [1024, 768], [1080, 1920], [1200, 1920], [320, 180]];

test("the plate covers every screen, and its safe area shows", () => {
  for (const [w, h] of SCREENS) {
    const scene = SCENES[layoutFor(w, h)], p = placePlate(scene, w, h);
    assert.ok(p.x <= .01 && p.y <= .01, `${w}x${h}: no gap at the top left`);
    assert.ok(p.x + scene.width * p.scale >= w - .01 && p.y + scene.height * p.scale >= h - .01, `${w}x${h}: nor at the bottom right`);
  }
  for (const [w, h] of [[2560, 1440], [1920, 1200], [1080, 1920]]) {
    const scene = SCENES[layoutFor(w, h)], p = placePlate(scene, w, h), [sx, sy, sw, sh] = scene.safe;
    assert.ok(p.x + sx * p.scale >= -1 && p.y + sy * p.scale >= -1);
    assert.ok(p.x + (sx + sw) * p.scale <= w + 1 && p.y + (sy + sh) * p.scale <= h + 1);
  }
});

test("the matrix WebGL uses puts a point where the plate has it", () => {
  for (const [w, h] of SCREENS) {
    const scene = SCENES[layoutFor(w, h)], place = placePlate(scene, w, h), m = clipMatrix(scene, place);
    for (const point of [...scene.sleeve, scene.record.center, scene.pile.center]) {
      const clip = [0, 1, 3].map((row) => m[row] * point[0] + m[4 + row] * point[1] + m[8 + row] * point[2] + m[12 + row]);
      const [px, py] = project(scene, point);
      near((clip[0] / clip[2] * .5 + .5) * w, place.x + px * place.scale, .05, "x");
      near((.5 - clip[1] / clip[2] * .5) * h, place.y + py * place.scale, .05, "y");
    }
  }
});

test("the room's numbers: a 12-inch sleeve stands and lies inside the safe area", () => {
  for (const [name, scene] of Object.entries(SCENES)) {
    const placed = corners(standPose(scene), .315);
    placed.forEach((p, i) => p.forEach((v, k) => near(v, scene.sleeve[i][k], .0005, `${name}: sleeve corner ${i}`)));
    const [sx, sy, sw, sh] = scene.safe;
    for (const p of [...placed, ...corners(pilePose(scene, 0, 0x808080), .315)]) {
      const [x, y] = project(scene, p);
      assert.ok(x >= sx - 2 && x <= sx + sw + 2 && y >= sy - 2 && y <= sy + sh + 2, `${name}: ${x}, ${y}`);
    }
    for (const file of ["", "-small", "-pile"]) assert.ok(existsSync(new URL(`../web/views/vinyl/room/${name}${file}.webp`, import.meta.url)));
  }
});

test("a sleeve is carried from the stand to its place, rigid all the way", () => {
  const scene = SCENES.landscape, from = standPose(scene), to = pilePose(scene, 3, seedOf("a"));
  for (const t of [0, .25, .5, .75, 1]) {
    const { right, up } = carry(from, to, t);
    near(Math.hypot(...right), 1, 1e-6, "right"); near(Math.hypot(...up), 1, 1e-6, "up");
    near(right[0] * up[0] + right[1] * up[1] + right[2] * up[2], 0, 1e-6, "square");
  }
  carry(from, to, 1).center.forEach((v, i) => near(v, to.center[i], 1e-6, "lands"));
  assert.equal(frontEdges(scene, to, .315, .0035).length, 2, "two edges of a turned sleeve face the camera");
});

test("each sleeve lies one thickness higher, and always the same way", () => {
  const { pile } = SCENES.landscape;
  near(pilePose(SCENES.landscape, 4, 9).center[2] - pilePose(SCENES.landscape, 3, 9).center[2], pile.thickness, 1e-9, "step");
  assert.deepEqual(pilePose(SCENES.landscape, 1, seedOf("/art/a.jpg")), pilePose(SCENES.landscape, 1, seedOf("/art/a.jpg")));
});

const song = (id, album, url = `/art/${album}.jpg`) => coverOf({ id, artist: "A", album, art_url: url });

test("a new album sends the old one to the pile, and they keep stacking", () => {
  const p = createPile();
  assert.equal(p.show(song("1", "one")), "swap", "the first one just appears");
  assert.equal(p.show(song("2", "one")), "same", "another song of the album changes nothing");
  assert.equal(p.show(song("3", "two")), "stack");
  assert.equal(p.show(song("4", "three")), "stack");
  assert.deepEqual(p.pile.map((c) => c.url), ["/art/one.jpg", "/art/two.jpg"]);
  assert.equal(p.show(song("5", "one")), "stack", "an album played again comes back out of the pile");
  assert.deepEqual(p.pile.map((c) => c.url), ["/art/two.jpg", "/art/three.jpg"]);
  for (let i = 0; i < 40; i++) p.show(song(`x${i}`, `x${i}`));
  assert.equal(p.pile.length, PILE_MAX);
  assert.equal(p.pile.at(-1).url, "/art/x38.jpg");
});

test("a better picture of the same cover replaces it, and losing it keeps the old one", () => {
  const p = createPile();
  p.show(song("1", "one", null));
  assert.equal(p.show(song("1", "one", "/art/a.jpg")), "swap");
  assert.equal(p.show(song("1", "one", "/art/b.jpg")), "swap");
  assert.equal(p.show(song("1", "one", null)), "same");
  assert.equal(p.stand.url, "/art/b.jpg");
  assert.equal(p.pile.length, 0);
  assert.equal(sameCover(song("1", ""), song("2", "", null)), false, "songs with no album are not one album");
});

test("the pile survives a reload for a while, and a broken or hostile one is dropped", () => {
  const box = { getItem() { return this.v ?? null; }, setItem(_, v) { this.v = v; } };
  const p = createPile();
  p.show(song("1", "one")); p.show(song("2", "two"));
  savePile(box, p, 1000);
  assert.deepEqual(loadPile(box, 2000), { stand: p.stand, pile: p.pile });
  assert.equal(loadPile(box, 1000 + KEEP_MS), null);
  box.v = JSON.stringify({ at: 1000, stand: { url: "https://example.com/x.jpg" }, pile: [{ url: "javascript:1" }, 4, null] });
  assert.deepEqual(loadPile(box, 1000), { stand: null, pile: [] });
  box.v = "{";
  assert.equal(loadPile(box), null);
});

test("ink covers a word from none to all, and long lines shrink no further than the least size", () => {
  assert.equal(inkEdge(-1), 0);
  assert.equal(inkEdge(1), 170, "the soft edge has left the word");
  assert.equal(fitSize(100, 20, 200, (px) => px * 2), 100);
  assert.equal(fitSize(100, 20, 200, () => 999), 20);
});
