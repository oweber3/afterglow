// Floating lyrics page: which lines and word it shows (web/views/floating/model.js).
// Made-up lyrics only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frameAt, renderKey, stateFromSearch, cleanState } from "../web/views/floating/model.js";

const track = { id: "abc123abc123", title: "Paper Lanterns", artist: "The Tidepools" };
const lyrics = {
  track_id: track.id,
  status: "synced",
  lines: [
    { start_ms: 1000, end_ms: 4000, text: "Folded light along the river", sung_end_ms: 3600,
      words: [
        { text: "Folded", start_ms: 1000, end_ms: 1600 }, { text: "light", start_ms: 1600, end_ms: 2100 },
        { text: "along", start_ms: 2100, end_ms: 2600 }, { text: "the", start_ms: 2600, end_ms: 2900 },
        { text: "river", start_ms: 2900, end_ms: 3600 }] },
    { start_ms: 4000, end_ms: 9000, text: "" },
    { start_ms: 9000, end_ms: 12000, text: "Quiet boats and copper evenings" },
    { start_ms: 12000, end_ms: 15000, text: "Humming home" },
  ],
};

test("before the first line: no current line, the first one coming", () => {
  const f = frameAt(track, lyrics, 200);
  assert.equal(f.mode, "lines");
  assert.equal(f.current, -1);
  assert.equal(f.next, 0);
});

test("in a line: the word being sung and its progress; the next line skips the gap", () => {
  const f = frameAt(track, lyrics, 1300);
  assert.equal(f.current, 0);
  assert.equal(f.next, 2, "the instrumental gap is skipped");
  assert.equal(f.wordIndex, 0);
  assert.ok(f.wordProgress > 0 && f.wordProgress < 1);
  assert.equal(frameAt(track, lyrics, 2950).wordIndex, 4);
});

test("after the line is sung it stays fully lit until the gap", () => {
  const f = frameAt(track, lyrics, 3800);
  assert.equal(f.current, 0);
  assert.equal(f.wordIndex, 4);
  assert.equal(f.wordProgress, 1);
});

test("in a gap: nothing current, the coming line shown", () => {
  const f = frameAt(track, lyrics, 6000);
  assert.equal(f.current, -1);
  assert.equal(f.next, 2);
});

test("a line without word timing is estimated; the last line has no next", () => {
  const f = frameAt(track, lyrics, 13000);
  assert.equal(f.current, 3);
  assert.equal(f.next, -1);
  assert.ok(f.wordIndex >= 0);
});

test("no lyrics to read, lyrics of another song, nothing playing", () => {
  // Plain lyrics are read as text (AG34), so they are lines like any other; a song with no text at
  // all keeps the title, with a note that says why.
  assert.equal(frameAt(track, { ...lyrics, status: "instrumental" }, 1000).mode, "title");
  assert.equal(frameAt(track, { ...lyrics, status: "instrumental" }, 1000).status, "instrumental");
  assert.equal(frameAt(track, { ...lyrics, track_id: "other" }, 1000).status, "loading");
  assert.equal(frameAt(track, { ...lyrics, lines: [{ start_ms: 0, end_ms: 9, text: " " }] }, 1).mode, "title");
  assert.equal(frameAt(track, null, 1000).mode, "title");
  assert.equal(frameAt(null, lyrics, 1000).mode, "empty");
});

// --- AG32: the connection is part of the frame, and an instrumental is not missing lyrics ---

test("a reconnect with no song redraws: the connection is part of the key", () => {
  const empty = frameAt(null, lyrics, 1000);
  assert.equal(empty.mode, "empty");
  assert.notEqual(renderKey(empty, null, false), renderKey(empty, null, true),
    "Waiting for Afterglow… and Nothing playing are two different pictures");
  // Everything else that changes the page is in the key too.
  const early = frameAt(track, lyrics, 200);
  const inLine = frameAt(track, lyrics, 1300);
  assert.notEqual(renderKey(early, track, true), renderKey(inLine, track, true), "the line");
  assert.notEqual(renderKey(frameAt(track, lyrics, 1300), { ...track, id: "zzz" }, true), renderKey(inLine, track, true), "the song");
  assert.equal(renderKey(inLine, track, true), renderKey(inLine, track, true), "an unchanged frame is not rewritten");
});

test("a song with no lyrics says what it is: an instrumental is not missing lyrics", () => {
  const instrumental = frameAt(track, { ...lyrics, status: "instrumental" }, 1000);
  assert.equal(instrumental.note, "Instrumental");
  assert.ok(!/no lyrics|not found/i.test(instrumental.note), "never worded as missing lyrics");
  assert.equal(frameAt(track, { track_id: "other" }, 1000).note, "Loading lyrics…", "the last song's lyrics");
  assert.equal(frameAt(track, null, 1000).note, "Loading lyrics…");
  assert.equal(frameAt(track, { track_id: track.id, status: "not_found" }, 1000).note, "Lyrics unavailable");
  assert.equal(frameAt(track, { track_id: track.id, status: "synced", lines: [] }, 1000).note, "Lyrics unavailable");
  assert.equal(frameAt(track, lyrics, 1300).note, undefined, "timed lyrics: nothing to explain");
});

test("plain (untimed) lyrics are read as text, on an even share of the song", () => {
  const sung = { id: "abc123abc123", duration_ms: 60000 };
  const plain = { track_id: sung.id, status: "plain", plain: ["Folded light", "", "Copper evenings"].join("\n"), lines: [] };
  const f = frameAt(sung, plain, 1000);
  assert.equal(f.mode, "lines", "the page shows lines, not a note");
  assert.deepEqual(f.lines.map((line) => line.text), ["Folded light", "Copper evenings"]);
  assert.equal(f.current, 0, "the first line is the one being read");
  assert.equal(f.next, 1);
  assert.ok(f.wordIndex >= 0, "the words inside it are estimated, so the highlight still moves");
  // 60 s over two lines is 30 s each (shared/lyricstatus.js spreads a plain lyric over the whole
  // song, so there is always a line to read), and the page is on the second one at 31 s.
  assert.equal(f.lines[1].start_ms, 30000);
  assert.equal(frameAt(sung, plain, 31000).current, 1);
  assert.equal(f.lines[0].start_ms, 0, "the first line starts with the song");
});

test("settings from the URL (previews) and from the app", () => {
  assert.deepEqual(stateFromSearch(""), { fontSize: 28, opacity: 0.6, clickThrough: false, keys: { toggle: "Ctrl+Alt+L", clickThrough: "Ctrl+Alt+T" } });
  const s = stateFromSearch("?size=200&opacity=0.2&clickthrough=1");
  assert.equal(s.fontSize, 72);
  assert.equal(s.opacity, 0.2);
  assert.equal(s.clickThrough, true);
  assert.equal(stateFromSearch("?size=abc").fontSize, 28);
  const c = cleanState({ fontSize: 40, opacity: "x", clickThrough: true, keys: { toggle: "⌃⌥L" } }, s);
  assert.deepEqual(c, { fontSize: 40, opacity: 0.2, clickThrough: true, keys: { toggle: "⌃⌥L", clickThrough: null } });
  assert.deepEqual(cleanState(null, s), s);
});

test("the page caps rendering at 60 fps and runs only while playing and visible", () => {
  const js = readFileSync(new URL("../web/views/floating/floating.js", import.meta.url), "utf8");
  assert.match(js, /frameGate\(\)/);
  assert.match(js, /if \(gate\(now\)\) render\(\)/);
  assert.match(js, /ag\.playback\.playing\) && document\.visibilityState === "visible"/);
  const css = readFileSync(new URL("../web/views/floating/floating.css", import.meta.url), "utf8");
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), "colours come from tokens.css");
});
