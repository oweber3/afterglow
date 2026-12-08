// Run: node --test tests/test_lyric_status.mjs
// The shared lyric states (web/shared/lyricstatus.js): the one wording every look uses, what a
// look says when it has no line to draw, and untimed lyrics read as text on an even share of the
// song. The owner's rule: a look never goes blank, an instrumental is not "missing lyrics", and
// what is on screen is what a screen reader is told.
// Made-up lyrics only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  GAP, STATUS, mountStatus, plainText, statusAt, statusLine, statusOf, statusWords, timedLines,
} from "../web/shared/lyricstatus.js";
import { hasLyricText } from "../web/shared/timing.js";

const track = { id: "abc123abc123", title: "Paper Lanterns", artist: "The Tidepools", duration_ms: 48000 };
const syncedLines = [
  { start_ms: 1000, end_ms: 4000, text: "Folded light along the river" },
  { start_ms: 4000, end_ms: 9000, text: " " },                        // instrumental gap
  { start_ms: 9000, end_ms: 12000, text: "Quiet boats and copper evenings" },
];
const synced = { track_id: track.id, status: "synced", lines: syncedLines };
const plain = { track_id: track.id, status: "plain", plain: "Folded light\n\n  Copper evenings  \nHumming home", lines: [] };
const at = (lyrics) => statusOf({
  track,
  lyrics,
  syncedLines: lyrics && lyrics.status === "synced" ? (lyrics.lines ?? syncedLines) : [],
});

// --- the wording -----------------------------------------------------------------

test("one wording for every look, and an instrumental is not missing lyrics", () => {
  assert.deepEqual(STATUS, {
    idle: "Nothing playing",
    waiting: "Waiting for Afterglow…",
    loading: "Loading lyrics…",
    instrumental: "Instrumental",
    unavailable: "Lyrics unavailable",
  });
  assert.equal(GAP, "…");
  // Short enough to read at a glance, and no "no lyrics"/"not found" for an instrumental.
  for (const [kind, text] of Object.entries(STATUS)) {
    assert.ok(text.length <= 24, `${kind}: ${text}`);
    assert.ok(!/\n/.test(text), kind);
    if (kind !== "unavailable") assert.ok(!/no lyrics|not found|nothing found/i.test(text), kind);
  }
  assert.ok(!/lyrics/i.test(STATUS.instrumental), "an instrumental has no lyrics to miss");
});

test("nothing playing: idle when connected, waiting for the app when not", () => {
  assert.deepEqual(statusOf({ connected: true }), { kind: "idle", text: "Nothing playing" });
  assert.deepEqual(statusOf({}), { kind: "idle", text: "Nothing playing" }, "connected by default");
  assert.deepEqual(statusOf({ connected: false }), { kind: "waiting", text: "Waiting for Afterglow…" });
  // A song on screen outlives a dropped connection: its lyrics are what it has to show.
  assert.deepEqual(statusOf({ connected: false, track, lyrics: synced, syncedLines }), { kind: "", text: "" });
});

test("loading, instrumental, unavailable and the two cases with text to show", () => {
  assert.deepEqual(at({ track_id: track.id, status: "loading" }), { kind: "loading", text: "Loading lyrics…" });
  assert.deepEqual(at({ track_id: "other", status: "synced", lines: syncedLines }), { kind: "loading", text: "Loading lyrics…" }, "the last song's lyrics");
  assert.deepEqual(at(null), { kind: "loading", text: "Loading lyrics…" });
  assert.deepEqual(at({ track_id: track.id, status: "instrumental" }), { kind: "instrumental", text: "Instrumental" });
  assert.deepEqual(at({ track_id: track.id, status: "not_found" }), { kind: "unavailable", text: "Lyrics unavailable" });
  assert.deepEqual(at({ track_id: track.id, status: "synced", lines: [{ start_ms: 0, text: " " }] }), { kind: "unavailable", text: "Lyrics unavailable" });
  assert.deepEqual(at({ track_id: track.id, status: "plain", plain: " \n " }), { kind: "unavailable", text: "Lyrics unavailable" }, "no words at all");
  // Timed, and untimed: both are text to draw, so no message.
  assert.deepEqual(at(synced), { kind: "", text: "" });
  assert.deepEqual(at(plain), { kind: "", text: "" });
});

// --- untimed lyrics as text -------------------------------------------------------

test("plainText keeps the printed lines and drops the blank ones", () => {
  assert.deepEqual(plainText("one\n\n  two \r\nthree\n"), ["one", "two", "three"]);
  assert.deepEqual(plainText(""), []);
  assert.deepEqual(plainText(null), []);
});

test("timedLines: the song's own timed lines, or plain lyrics on an even share of it", () => {
  assert.equal(timedLines(track, synced, syncedLines), syncedLines, "timed lines are used as they are");
  assert.equal(timedLines(track, synced, [{ start_ms: 0, text: " " }]), null, "timed but no words");
  assert.equal(timedLines(track, { ...synced, track_id: "other" }, syncedLines), null, "another song's lyrics");
  assert.equal(timedLines(null, synced, syncedLines), null);
  assert.equal(timedLines(track, { track_id: track.id, status: "loading" }, []), null);
  assert.equal(timedLines(track, { track_id: track.id, status: "instrumental" }, []), null);

  const lines = timedLines(track, plain, []);
  assert.deepEqual(lines.map((l) => l.text), ["Folded light", "Copper evenings", "Humming home"]);
  // 48 s over three lines: 16 s each, but a plain line is never shown for more than 6 s.
  assert.equal(lines[0].start_ms, 0);
  assert.equal(lines[0].end_ms, 6000);
  assert.equal(lines[1].start_ms, 6000);
  assert.equal(lines[2].start_ms, 12000);
  assert.ok(hasLyricText(lines), "a look's timed path can draw them");
});

// --- what a look's own status line says -------------------------------------------

test("statusAt: nothing to read says why, a gap shows the dots, a line says nothing", () => {
  const idle = { kind: "idle", text: STATUS.idle };
  assert.equal(statusAt(idle, { reading: false }), STATUS.idle, "nothing to read: the wording");
  assert.equal(statusAt(idle, { reading: true }), "", "a line on screen: no message");
  assert.equal(statusAt(idle, { reading: true, blank: true }), GAP, "a gap between two lines: dots");
  assert.equal(statusAt(null), "", "no state at all says nothing");
});

test("statusWords: the wording for a look that reads the messages itself", () => {
  assert.equal(statusWords("idle"), STATUS.idle);
  assert.equal(statusWords("idle", false), STATUS.waiting, "the app is not there");
  assert.equal(statusWords("loading"), STATUS.loading);
  assert.equal(statusWords("instrumental"), STATUS.instrumental);
  assert.equal(statusWords("not_found"), STATUS.unavailable);
  assert.equal(statusWords("anything else"), STATUS.unavailable);
  assert.equal(statusWords("synced"), "", "lines to read: no message");
  assert.equal(statusWords("plain"), "", "untimed lyrics are text to read too");
});

test("statusLine: the song, then the status, as the views have always read it", () => {
  assert.equal(statusLine({ title: "Paper Lanterns", artist: "The Tidepools", text: STATUS.instrumental }),
    "Paper Lanterns. The Tidepools. Instrumental");
  assert.equal(statusLine({ title: "Paper Lanterns", artist: "", text: STATUS.loading }), "Paper Lanterns. Loading lyrics…");
  assert.equal(statusLine({ text: STATUS.idle }), STATUS.idle);
  assert.equal(statusLine({ title: " Song ", artist: null, text: undefined }), "Song", "trimmed, empty parts dropped");
  assert.equal(statusLine(), "");
});

// --- the status line a look mounts -------------------------------------------------

test("mountStatus shows one message at a time and hides on empty", () => {
  const made = [];
  const node = (tag) => {
    const classes = new Set();
    const el = {
      tag, className: "", textContent: "", attrs: {}, classes,
      setAttribute: (k, v) => { el.attrs[k] = v; },
      append: (child) => { made.push(child); return child; },
      appendChild: (child) => { made.push(child); return child; },
      classList: {
        toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); },
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
      },
    };
    return el;
  };
  const doc = {
    head: node("head"), body: node("body"), documentElement: node("html"),
    getElementById: () => null,
    createElement: (tag) => node(tag),
  };
  const status = mountStatus(doc);
  const el = status.element;
  assert.equal(el.tag, "p");
  assert.equal(el.attrs.role, "status", "a live region: the words on screen are announced");
  assert.equal(el.textContent, "");
  assert.equal(el.classes.has("on"), false);

  status.set("Nothing playing");
  assert.equal(el.textContent, "Nothing playing");
  assert.equal(el.classes.has("on"), true, "visible while it has something to say");
  const text = el.textContent;
  status.set("Nothing playing");
  assert.equal(el.textContent, text, "the same message is not written twice");

  status.set("");
  assert.equal(el.textContent, "");
  assert.equal(el.classes.has("on"), false, "hidden again");
  assert.equal(made.filter((n) => n.tag === "style").length, 1, "one stylesheet per page");

  const source = readFileSync(new URL("../web/shared/lyricstatus.js", import.meta.url), "utf8");
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(source), false, "no hard-coded colour");
  for (const token of ["--ag-font-system", "--ag-white-60"]) assert.ok(source.includes(token), token);
});
