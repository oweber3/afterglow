import { test } from "node:test";
import assert from "node:assert/strict";
import { hasLyricText } from "../web/shared/timing.js";
import { createArtSwap, RETRY_MS } from "../web/views/album/artswap.js";
import { cardFontSize, splitLongWord, FIT_SAFETY, MIN_SCALE } from "../web/views/neon/cardfit.js";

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

test("hasLyricText: placeholder and zero-width text is not lyrics", () => {
  // Something to sing: a letter or a digit. A note glyph, dots, a zero-width
  // space pasted from a lyrics site, or a bracketed stage direction is not.
  for (const text of ["♪", "♪ ♪", "...", "—", "\u200b", "\u200b\u200b ", "[Guitar solo]", "(Instrumental)"]) {
    assert.equal(hasLyricText([{ start_ms: 0, text }]), false, JSON.stringify(text));
  }
  assert.equal(hasLyricText([{ start_ms: 0, text: "♪" }, { start_ms: 4000, text: "Paper boats at noon" }]), true);
  assert.equal(hasLyricText([{ start_ms: 0, text: "\u200bPaper boats" }]), true);
});

test("hasLyricText: a sung interjection in brackets counts, a stage tag does not", () => {
  // "(Oh!)" is sung; "[Chorus]" and the other stage directions are not, the same
  // rule as afterglow/lyrics.py's _is_sung_text.
  for (const text of ["(Oh!)", "(yeah!)", "(ooh la la)", "Oh!"]) {
    assert.equal(hasLyricText([{ start_ms: 0, text }]), true, JSON.stringify(text));
  }
  for (const text of ["[Chorus]", "[Verse 2]", "[Bridge]", "(instrumental)", "[Guitar solo]", "(Intro)"]) {
    assert.equal(hasLyricText([{ start_ms: 0, text }]), false, JSON.stringify(text));
  }
  assert.equal(hasLyricText([{ start_ms: 0, text: "[Chorus]" }, { start_ms: 8000, text: "(Oh!)" }]), true);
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

// --- neon: title card fit -------------------------------------------------------

test("cardFontSize keeps titles that fit and shrinks ones that do not", () => {
  assert.equal(cardFontSize(92, 400, 2048), 92, "fits: unchanged");
  assert.equal(cardFontSize(92, 2048, 2048), 92, "exactly fits");
  const fs = cardFontSize(92, 4096, 2048);
  assert.ok(Math.abs(fs - 46 * FIT_SAFETY) < 1e-9, String(fs));
  assert.ok((4096 * fs) / 92 <= 2048, "the widest word now fits the box");
  assert.equal(cardFontSize(92, 0, 2048), 92, "nothing measured yet");
  assert.equal(cardFontSize(92, 500, 0), 92, "box not laid out");
  assert.equal(cardFontSize(0, 500, 100), 0);
});

test("splitLongWord: a word wider than the card is cut into pieces that fit", () => {
  assert.deepEqual(splitLongWord("Lanterns", 300, 1000), ["Lanterns"], "fits: whole");
  assert.deepEqual(splitLongWord("", 300, 100), [""]);
  assert.deepEqual(splitLongWord("X", 3000, 100), ["X"], "one character cannot be split");
  const title = "夜明けまでずっと続く紙の灯籠の長い長い歌のタイトル";
  const n = [...title].length;
  const parts = splitLongWord(title, n * 100, 1000);   // 100 px per character
  assert.equal(parts.join(""), title, "nothing lost");
  assert.ok(parts.length >= 3);
  for (const p of parts) assert.ok([...p].length * 100 <= 1000, p);
  const long = "Wanderlightsoverthequietharbour";
  const lp = splitLongWord(long, long.length * 50, 500);
  assert.equal(lp.join(""), long);
  for (const p of lp) assert.ok(p.length * 50 <= 500, p);
  // an emoji with a skin tone stays in one piece
  const wave = "👋🏽";
  const e = splitLongWord("ab" + wave + "cd", 500, 260);
  assert.equal(e.join(""), "ab" + wave + "cd");
  assert.ok(e.some((p) => p.includes(wave)), JSON.stringify(e));
  assert.ok(MIN_SCALE > 0 && MIN_SCALE < 1);
});
