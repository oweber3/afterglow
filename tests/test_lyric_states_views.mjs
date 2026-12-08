// Run: node --test tests/test_lyric_states_views.mjs
// The shared lyric states, as each look wires them (AG33, AG34):
//   - no look keeps wording of its own: the text comes from web/shared/lyricstatus.js
//   - no look goes blank: ribbon and kinetic carry a status line, and Aura's poster names an empty
//     screen too
//   - untimed (plain) lyrics are read as text, through timedLines(), in every look that draws lines
// The pieces that decide the words are pure and tested in tests/test_lyric_status.mjs; these are the
// wirings, checked where they live (the repository's own style for a page's own code).
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";

const view = (name, file) => readFileSync(new URL(`../web/views/${name}/${file}`, import.meta.url), "utf8");
const LOOKS = ["album", "aura", "bubbles", "cascade", "constellation", "eclipse", "floating", "glass",
  "kinetic", "lens", "liquid", "map", "neon", "notifications", "ribbon"];

test("no look keeps the status wording to itself: it is the shared one", () => {
  for (const name of LOOKS) {
    for (const entry of readdirSync(new URL(`../web/views/${name}`, import.meta.url))) {
      if (!entry.endsWith(".js")) continue;
      const source = view(name, entry);
      assert.ok(!/STATUS_TEXT\s*=/.test(source), `${name}/${entry} keeps a wording table`);
      // The old, disagreeing phrasings are gone with it.
      for (const bad of ["Looking for lyrics", "No lyrics for this song", "No lyrics found",
        "Lyrics aren't synced for this song", "Lyrics aren’t synced for this song", "These lyrics aren’t timed"]) {
        assert.ok(!source.includes(`"${bad}"`), `${name}/${entry} still says "${bad}"`);
      }
    }
  }
});

test("every look that says something says it with the shared helper", () => {
  const uses = {
    album: ["statusWords"],
    aura: ["timedLines"],
    bubbles: ["statusWords", "timedLines"],
    cascade: ["timedLines"],
    constellation: ["statusWords", "timedLines"],
    eclipse: ["statusWords", "timedLines"],
    floating: ["statusOf"],            // through model.js, which draws the words itself
    glass: ["statusWords"],
    kinetic: ["mountStatus", "statusAt", "statusOf", "timedLines"],
    lens: ["statusWords"],
    liquid: ["statusWords"],
    map: ["statusOf"],
    neon: ["mountStatus", "statusAt", "statusOf", "timedLines"],
    notifications: ["statusOf", "statusLine"],
    ribbon: ["mountStatus", "statusAt", "statusOf", "timedLines"],
  };
  for (const [name, names] of Object.entries(uses)) {
    const files = readdirSync(new URL(`../web/views/${name}`, import.meta.url)).filter((f) => f.endsWith(".js"));
    const source = files.map((file) => view(name, file)).join("\n");
    assert.match(source, /from "\.\.\/\.\.\/shared\/lyricstatus\.js"/, `${name} imports the helper`);
    for (const wanted of names) assert.ok(source.includes(wanted), `${name} uses ${wanted}`);
  }
});

test("AG33: Ribbon and Kinetic show a status line, so neither goes blank", () => {
  const ribbon = view("ribbon", "ribbon.js");
  assert.match(ribbon, /const status = mountStatus\(document\)/, "ribbon mounts the line");
  assert.match(ribbon, /status\.set\(statusAt\(statusNow, \{ reading: !!linesNow \}\)\)/);
  assert.match(ribbon, /statusNow = statusOf\(\{ connected: ag\.connected/, "the connection is asked about");
  // The idle branch still clears the lyrics, but the line is set before it returns, and the status
  // element is mounted by the helper as a sibling of the faded root (so the view is not blank).
  assert.match(ribbon, /status\.set\(statusAt\(statusNow, \{ reading: !!linesNow \}\)\);\s*\n  if \(!track\) \{/,
    "the line is set before the empty screen returns");
  assert.ok(!view("ribbon", "index.html").includes('id="status"'), "the element lives outside #root");
  const ribbonCss = view("ribbon", "ribbon.css");
  assert.match(ribbonCss, /--ag-status-top:/, "and it has somewhere to sit");

  const kinetic = view("kinetic", "kinetic.js");
  assert.match(kinetic, /const status = mountStatus\(document\)/, "kinetic mounts the line");
  // With the song card off there is no other text on screen, so the line is the only thing there.
  assert.match(kinetic, /status\.set\(statusAt\(statusNow, \{ reading, blank: /);
  assert.match(kinetic, /showCard\(track, !!track && !reading\)/);
  assert.match(view("kinetic", "kinetic.css"), /--ag-status-top:/);
  // A gap shows the dots, not a blank middle: statusAt returns GAP for `blank`.
  assert.match(kinetic, /blank: !shown && ag\.livePositionMs\(\) >= linesNow\[0\]\.start_ms/);
});

test("AG33: Aura's poster names an empty screen and a song with no lyric", () => {
  const js = view("aura", "aura.js");
  assert.match(js, /setPoster\(track, !reading, reading \? "" : posterNote\(track, lyr, ag\.syncedLines, ag\.connected\)\)/);
  // With no song the poster still shows: only its note, so the screen is never empty.
  assert.match(js, /posterTitle\.textContent = track \? track\.title \|\| "" : ""/);
});

test("AG34: untimed lyrics are laid out and drawn as lines, in every look that draws lines", () => {
  // Each look asks for the lines instead of reading only the synced message.
  for (const name of ["ribbon", "kinetic", "neon", "cascade", "constellation", "eclipse", "bubbles", "aura"]) {
    const files = readdirSync(new URL(`../web/views/${name}`, import.meta.url)).filter((f) => f.endsWith(".js"));
    const source = files.map((file) => view(name, file)).join("\n");
    assert.match(source, /timedLines\(/, `${name} draws the plain lyrics as lines`);
    assert.ok(!/status === "synced" && hasLyricText/.test(source), `${name} no longer reads only synced lyrics`);
  }
  // Floating keeps its own frame model, and gets the same lines through it.
  assert.match(view("floating", "model.js"), /timedLines\(track, lyrics, synced\)/);
  assert.match(view("floating", "floating.js"), /const lines = f\.lines;/);
});
