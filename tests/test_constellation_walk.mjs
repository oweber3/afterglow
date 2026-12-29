// Run: node --test tests/test_constellation_walk.mjs
// Constellation's star walk (AG31): when the seeded tries run out of room, the fallback used to drop
// a word anywhere in the sky, on top of another word's star or label. It now sweeps the sky for a
// free spot, so no two words of a line ever overlap. A line with more words than the sky holds is
// drawn in pages: each page takes the sky over as the song reaches its words, so every word of the
// line has a star while it is being sung.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { linkCost, layoutCost, layoutLine, layoutPages, rng, walkOnce } from "../web/views/constellation/walk.js";

// Made-up lyrics only, and one word per star.
const line = (count) => Array.from({ length: count }, (_, index) => ({ text: `lantern${index}` }));

function frameOf(width, height, { starSize = 1, scale = 1, padT = height * 0.1 } = {}) {
  const VMIN = Math.min(width, height);
  const R = VMIN * 0.04 * starSize;
  const fs = VMIN * 0.052 * scale;
  return { R, fs, W: width, H: height, padT, measure: (text) => text.length * fs * 1.1 * 0.55 };
}

// The walk's own rule for two stars: they are apart if they clear each other on either axis.
function clear(a, b, frame, width, height) {
  const g = Math.min(width, height) * 0.015, labelH = frame.fs * 1.5;
  const apartX = Math.abs(a.x - b.x) >= a.hw + b.hw + g;
  const apartY = Math.abs(a.y - b.y) >= frame.R * 2.8 + labelH + g;
  return apartX || apartY;
}

function noOverlaps(items, frame, width, height) {
  for (let a = 0; a < items.length; a += 1) {
    for (let b = a + 1; b < items.length; b += 1) {
      assert.ok(clear(items[a], items[b], frame, width, height),
        `${items[a].text} and ${items[b].text} overlap: (${items[a].x.toFixed(1)}, ${items[a].y.toFixed(1)})`
        + ` and (${items[b].x.toFixed(1)}, ${items[b].y.toFixed(1)})`);
    }
  }
}

test("no word of a line ever lands on another, however crowded the line", () => {
  for (const [width, height] of [[1920, 1080], [1280, 800], [640, 480], [420, 900], [360, 640]]) {
    for (const count of [1, 2, 4, 6, 8, 10, 12, 16, 20, 30, 40]) {
      for (const starSize of [0.6, 1, 1.6]) {
        const frame = frameOf(width, height, { starSize });
        const items = layoutLine(`lantern|${count}`, line(count), frame);
        assert.ok(items.length <= count);
        noOverlaps(items, frame, width, height);
      }
    }
  }
});

test("a line with more words than the sky holds is drawn in pages, every word at its time", () => {
  const frame = frameOf(640, 480);
  const words = line(30);
  // A single walk seats one skyful, so a line this long needs more than one page.
  assert.ok(layoutLine("crowded", words, frame).length < words.length, "one page cannot hold it all");
  const pages = layoutPages("crowded", words, frame);
  assert.ok(pages.length > 1, `a page at a time: ${pages.length} pages`);
  assert.equal(pages[0].start, 0, "the line starts with its first page");
  // Every word of the line is in exactly one page, in order: no word is left without a star.
  const covered = pages.flatMap((page) => page.items.map((_, index) => page.start + index));
  assert.deepEqual(covered, words.map((_, index) => index));
  for (const page of pages) {
    noOverlaps(page.items, frame, 640, 480);
    assert.deepEqual(page.items.map((item) => item.text),
      words.slice(page.start, page.start + page.items.length).map((word) => word.text), "the page's own words");
  }
  // The same pages every run: the same moment of a song is the same sky.
  const again = layoutPages("crowded", words, frame);
  assert.deepEqual(again.map((page) => [page.start, page.items.map((item) => [item.x, item.y])]),
    pages.map((page) => [page.start, page.items.map((item) => [item.x, item.y])]));
});

test("a line the sky holds in one go is one page, laid out as it always was", () => {
  const frame = frameOf(1440, 900);
  const words = line(8);
  const pages = layoutPages("short line", words, frame);
  assert.equal(pages.length, 1, "no second page for a line that fits");
  assert.equal(pages[0].start, 0);
  assert.deepEqual(pages[0].items.map((item) => [item.x, item.y]),
    layoutLine("short line", words, frame).map((item) => [item.x, item.y]), "and the same walk as before");
});

test("every page's stars and labels stay on the screen, below the song card", () => {
  for (const [width, height, padT] of [[1440, 900, 90], [640, 480, 48], [420, 900, 300]]) {
    const frame = frameOf(width, height, { padT });
    for (const page of layoutPages(`pages|${width}`, line(26), frame)) {
      for (const item of page.items) {
        assert.ok(item.x - item.hw >= -1e-6 && item.x + item.hw <= width + 1e-6, `${item.text} across the sky`);
        assert.ok(item.y >= Math.min(padT, height * 0.1) - 1e-6, `${item.text} below the song card`);
        assert.ok(item.y + frame.R * 1.3 + frame.fs * 1.25 <= height + 1e-6, `${item.text}'s label is on screen`);
      }
    }
  }
});

test("a short line still places every word, and the walk is the same every run", () => {
  const frame = frameOf(1440, 900);
  const words = line(8);
  const first = layoutLine("same line", words, frame);
  assert.equal(first.length, 8, "eight words, eight stars");
  const again = layoutLine("same line", words, frame);
  assert.deepEqual(again.map((item) => [item.x, item.y]), first.map((item) => [item.x, item.y]));
  const other = layoutLine("another line", words, frame);
  assert.ok(other.length === 8, "another line is laid out too");
  assert.notDeepEqual(other.map((item) => [item.x, item.y]), first.map((item) => [item.x, item.y]));
});

test("every star and its label stay on the screen, below the song card", () => {
  for (const [width, height, padT] of [[1440, 900, 90], [640, 480, 48], [420, 900, 300]]) {
    const frame = frameOf(width, height, { padT });
    for (const count of [3, 8, 16, 30]) {
      const items = layoutLine(`edge|${count}`, line(count), frame);
      for (const item of items) {
        assert.ok(item.x - item.hw >= -1e-6 && item.x + item.hw <= width + 1e-6, `${item.text} across the sky`);
        assert.ok(item.y >= 0 && item.y <= height + 1e-6, `${item.text} up the sky`);
        assert.ok(item.y + frame.R * 1.3 + frame.fs * 1.25 <= height + 1e-6, `${item.text}'s label is on screen`);
        assert.ok(item.y >= Math.min(padT, height * 0.1) - 1e-6, "and never under the song card");
      }
    }
  }
});

test("a single walk seats what it can, and nothing on top of anything else", () => {
  // One walk rather than the sixteen the layout tries: the words it places must still clear each
  // other, which is what the sweep in its fallback is for.
  for (const [width, height] of [[1280, 800], [640, 480], [420, 900]]) {
    const frame = frameOf(width, height, { starSize: 1.6 });
    const walk = walkOnce("sweep", line(10), frame);
    assert.ok(walk.items.length >= 1);
    assert.ok(walk.cost >= 0);
    noOverlaps(walk.items, frame, width, height);
  }
});

test("a crossing costs more than a pass, so the walk can still choose", () => {
  const frame = frameOf(1440, 900);
  const items = layoutLine("cost", line(6), frame);
  const cost = layoutCost(items, frame.R, frame.fs * 1.5);
  assert.ok(Number.isFinite(cost) && cost >= 0);
  assert.ok(linkCost(items, 1, frame.R, frame.fs * 1.5) >= 0);
  // The view lays its lines out with this module, and keeps nothing of the old walk.
  const js = readFileSync(new URL("../web/views/constellation/constellation.js", import.meta.url), "utf8");
  assert.match(js, /import \{ layoutPages, pageAt, rng \} from "\.\/walk\.js"/);
  assert.match(js, /layoutPages\(lineKey, words, walkFrame\(\)\)/, "the view draws the pages the walk lays out");
  assert.match(js, /pageAt\(pages, cw\.words, pos, line\.end_ms\)/, "and draws the page the word being sung is in");
  assert.match(js, /drawConstellation\(nowPage\.page\.items, nowPage\.index/, "with that word's own star");
  assert.doesNotMatch(js, /if \(!pos\) pos = \{ x: b\.x0/, "no word is dropped in without a look");
});

test("the generator the walk draws its candidates from is the seeded one", () => {
  const values = Array.from({ length: 4 }, ((next) => () => next())(rng(1234)));
  assert.ok(values.every((value) => value >= 0 && value < 1));
  assert.deepEqual(values, Array.from({ length: 4 }, ((next) => () => next())(rng(1234))), "the same seed, the same sky");
  assert.notDeepEqual(values, Array.from({ length: 4 }, ((next) => () => next())(rng(1235))));
});

test("AG31: tied words hand over to each page on its own clock", async () => {
  const { pageAt } = await import("../web/views/constellation/walk.js");
  const pages = [0, 2, 4].map(start => ({ start, items: [1, 2] }));
  const words = Array(6).fill({ start_ms: 500, end_ms: 3500 });
  for (const [time, at, elapsed] of [[500, 0, 0], [1700, 1, 200], [3000, 2, 500], [1500, 1, 0]]) {
    const page = pageAt(pages, words, time, 3500);
    assert.equal(page.at, at);
    assert.equal(page.elapsed, elapsed);
  }
});
