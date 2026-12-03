import { test } from "node:test";
import assert from "node:assert/strict";
import { hasLyricText } from "../web/shared/timing.js";
import { createSeekDrag } from "../web/views/album/seekdrag.js";
import { createArtSwap, RETRY_MS } from "../web/views/album/artswap.js";

// --- synced lyrics with nothing to show ---------------------------------------

test("hasLyricText: only lines with non-blank text count", () => {
  assert.equal(hasLyricText(undefined), false);
  assert.equal(hasLyricText(null), false);
  assert.equal(hasLyricText([]), false);
  assert.equal(hasLyricText([{ start_ms: 0, end_ms: 900, text: "" }]), false);
  assert.equal(hasLyricText([{ start_ms: 0, text: "   " }, { start_ms: 5, text: "\t\n" }, null, {}]), false);
  assert.equal(hasLyricText([{ start_ms: 0, text: "" }, { start_ms: 4000, text: "Paper boats at noon" }]), true);
  assert.equal(hasLyricText([{ start_ms: 0, text: "灯りの下で" }]), true);
});

// --- album: seek-bar drag across a song change --------------------------------

test("seek drag: releasing seeks the song the drag started on", () => {
  const d = createSeekDrag();
  assert.equal(d.active, false);
  assert.equal(d.end(true, "a"), null, "no drag, no seek");
  d.start(7, 0.2, "a");
  assert.equal(d.active, true);
  d.move(8, 0.9);                       // another pointer is ignored
  assert.equal(d.frac, 0.2);
  assert.equal(d.owns(8), false);
  d.move(7, 0.6);
  assert.equal(d.owns(7), true);
  assert.equal(d.end(true, "a"), 0.6);
  assert.equal(d.active, false);
  assert.equal(d.end(true, "a"), null, "ends once");
});

test("seek drag: cancelled or song changed means no seek", () => {
  const d = createSeekDrag();
  d.start(1, 0.5, "a");
  assert.equal(d.end(false, "a"), null);
  assert.equal(d.active, false);
  // the song changed while dragging: even a commit does not seek the new song
  d.start(1, 0.5, "a");
  assert.equal(d.end(true, "b"), null);
  d.start(1, 0.5, "a");
  assert.equal(d.end(true, null), null, "nothing playing");
});

// --- album: cover that fails to load ------------------------------------------

function fakeImg() {
  const attrs = {};
  const cls = new Set();
  return {
    onload: null, onerror: null, complete: false, naturalWidth: 0,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    removeAttribute: (k) => { delete attrs[k]; },
    set src(v) { attrs.src = v; },
    get src() { return attrs.src; },
    get on() { return cls.has("on"); },
    loads: 0,
  };
}
function setup() {
  let t = 1000;
  const a = fakeImg(), b = fakeImg(), ph = fakeImg();
  ph.classList.add("on");
  const changes = [];
  const art = createArtSwap({ a, b, ph, onChange: (u) => changes.push(u), now: () => t });
  return { a, b, ph, art, changes, tick: (ms) => { t += ms; } };
}
const shown = ({ a, b, ph }) => (a.on ? a.src : b.on ? b.src : ph.on ? "placeholder" : "nothing");

test("art: a cover that loads replaces the previous one", () => {
  const s = setup();
  s.art.set("/art/1.jpg");
  assert.equal(shown(s), "placeholder", "old picture stays until the new one has loaded");
  s.a.onload();
  assert.equal(shown(s), "/art/1.jpg");
  s.art.set("/art/2.jpg");
  assert.equal(s.b.src, "/art/2.jpg");
  s.b.onload();
  assert.equal(shown(s), "/art/2.jpg");
  assert.equal(s.a.on, false);
  assert.equal(s.art.url, "/art/2.jpg");
  s.art.set(null);
  assert.equal(shown(s), "placeholder");
  assert.equal(s.art.url, null);
});

test("art: a cover that fails shows the placeholder, not the previous song's cover", () => {
  const s = setup();
  s.art.set("/art/1.jpg");
  s.a.onload();
  s.art.set("/art/broken.jpg");
  assert.equal(s.art.url, "/art/broken.jpg");
  s.b.onerror();
  assert.equal(shown(s), "placeholder");
  assert.equal(s.a.on, false, "previous cover removed");
  assert.equal(s.art.url, null, "expanded view follows: no cover");
  assert.equal(s.changes.at(-1), null, "the expanded view is told");
  assert.equal(s.b.getAttribute("src"), null, "the broken URL is dropped from the layer");
});

test("art: the same URL is retried by a later update, but not in a tight loop", () => {
  const s = setup();
  s.art.set("/art/x.jpg");
  s.a.onerror();
  const before = s.changes.length;
  s.art.set("/art/x.jpg");                  // right away: not yet
  assert.equal(s.a.getAttribute("src"), null);
  assert.equal(shown(s), "placeholder");
  assert.equal(s.changes.length, before, "nothing changes");
  s.tick(RETRY_MS);
  s.art.set("/art/x.jpg");                  // later: tried again
  assert.equal(s.a.getAttribute("src"), "/art/x.jpg");
  s.a.onload();
  assert.equal(shown(s), "/art/x.jpg");
  assert.equal(s.art.url, "/art/x.jpg");
});

test("art: a stale error from an earlier request does nothing", () => {
  const s = setup();
  s.art.set("/art/1.jpg");
  const staleError = s.a.onerror;
  s.art.set("/art/2.jpg");                  // replaces the request on the same layer
  staleError();
  assert.equal(s.art.url, "/art/2.jpg");
  s.a.onload();
  assert.equal(shown(s), "/art/2.jpg");
});

test("art: a cover already in the cache shows at once", () => {
  const s = setup();
  s.a.complete = true; s.a.naturalWidth = 300;
  s.art.set("/art/cached.jpg");
  assert.equal(shown(s), "/art/cached.jpg");
});
