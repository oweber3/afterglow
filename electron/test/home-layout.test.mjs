// Home window: the look gallery's scroll cues, the look arrows' disabled state, the
// setup steps in a narrow or short window, and the preview's own waiting state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { hasMoreBelow, previewNote, setupScreensLead, setupTips } from "../home/renderer/model.mjs";

const read = (file) => readFileSync(new URL(`../home/renderer/${file}`, import.meta.url), "utf8");
const home = read("home.css");
const room = read("room.css");
const look = read("look.css");
const page = read("index.html");
const script = read("home.mjs");
const picker = read("picker.mjs");

// Every selector that brightens an icon button on hover without saying it can be used.
function bareIconButtonHovers(css) {
  return [...css.matchAll(/\.icon-btn[^\s,{:]*:hover/g)].map((m) => m[0]);
}

test("the gallery fades its bottom edge while there are looks below", () => {
  // The cue itself: a rule the picker switches on, in tokens rather than a raw colour.
  assert.match(room, /\.look-grid\.has-more \{[^}]*mask-image: linear-gradient\(/);
  assert.match(room, /\.look-grid\.has-more \{[^}]*var\(--ag-space-24\)/);
  assert.match(picker, /classList\.toggle\("has-more", hasMoreBelow\(grid\)\)/);
  // A row cut in half can be scrolled clear: the grid keeps room under its last row.
  assert.match(room, /\.look-grid \{[^}]*padding: var\(--ag-space-6\) var\(--ag-space-6\) var\(--ag-space-18\)/);
  assert.match(room, /\.look-grid \{[^}]*scroll-padding-block: var\(--ag-space-6\) var\(--ag-space-18\)/);

  assert.equal(hasMoreBelow({ scrollTop: 0, scrollHeight: 900, clientHeight: 400 }), true);
  assert.equal(hasMoreBelow({ scrollTop: 480, scrollHeight: 900, clientHeight: 400 }), true);
  assert.equal(hasMoreBelow({ scrollTop: 500, scrollHeight: 900, clientHeight: 400 }), false, "the last row is in view");
  assert.equal(hasMoreBelow({ scrollTop: 497, scrollHeight: 900, clientHeight: 400 }), false, "a sliver is not more");
  assert.equal(hasMoreBelow({ scrollTop: 0, scrollHeight: 380, clientHeight: 400 }), false, "nothing to scroll");
  assert.equal(hasMoreBelow({}), false);
  assert.equal(hasMoreBelow(null), false);
});

test("a narrow window keeps the look heading and its buttons on their own lines", () => {
  const narrow = room.match(/@media \(max-width: 939px\) \{([\s\S]*?)\n\}/);
  assert.ok(narrow, "@media (max-width: 939px)");
  const css = narrow[1];
  assert.match(css, /\.look-heading \{[^}]*flex-wrap: wrap/, "the heading wraps instead of squeezing");
  assert.match(css, /\.look-identity \{[^}]*flex: 1 1 100%/, "its name and buttons take a line of their own");
  assert.match(css, /#look-title \{[^}]*min-width: 0/);
  assert.match(css, /\.look-nav \{[^}]*margin-left: auto/, "the arrows keep a row of their own");
  assert.match(css, /--look-title-size: var\(--ag-text-24\)/, "the name steps down rather than wrapping");
  const side = room.match(/@media \(max-width: 700px\) \{([\s\S]*?)\n\}/);
  assert.ok(side, "@media (max-width: 700px)");
  assert.match(side[1], /\.lyrics-actions \{[^}]*grid-template-columns: minmax\(0, 1fr\)/, "one button per line");
});

test("a short window keeps the setup bar and its tip cards whole", () => {
  const short = home.match(/@media \(max-height: 680px\) \{([\s\S]*?)\n\}/);
  assert.ok(short, "@media (max-height: 680px)");
  assert.match(short[1], /ul\.tips \{[^}]*margin-top/);
  assert.match(short[1], /ul\.tips li \{[^}]*padding: var\(--ag-space-12\)/);
  assert.match(short[1], /\.setup-bar \{[^}]*height: 48px/);
  // The step scrolls its last card clear of the bar, and a centred welcome step never
  // overflows out of reach.
  assert.match(home, /\.step \{[^}]*padding: var\(--ag-space-10\) 0 var\(--ag-space-12\)/);
  assert.match(home, /\.step\.welcome \{[^}]*align-items: safe center/);
});

test("the look arrows say when they cannot move, and hover leaves them alone", () => {
  // the state, in tokens: no glass fill, dimmed ink
  assert.match(home, /\.home-window #home \.icon-btn:disabled \{[^}]*background: transparent/);
  assert.match(home, /\.home-window #home \.icon-btn:disabled \{[^}]*color: var\(--ag-white-25\)/);
  for (const [name, css] of [["home.css", home], ["look.css", look], ["room.css", room]]) {
    assert.ok(css.includes(".icon-btn:not(:disabled):hover"), `${name} guards its hover`);
    assert.deepEqual(bareIconButtonHovers(css), [], `${name} never brightens a disabled icon button`);
  }
});

test("Home says look and screen, never view or monitor", () => {
  const copy = [
    setupScreensLead([]),
    setupScreensLead([{ id: "a" }, { id: "b" }]),
    ...setupTips("win32").map(({ text }) => text),
    ...setupTips("darwin").map(({ text }) => text),
  ].join(" ");
  assert.doesNotMatch(copy, /monitor/i);
  assert.doesNotMatch(copy, /\bviews?\b/i);
  assert.match(copy, /screens?/);
  assert.match(copy, /looks?/);
});

test("the preview says what it is waiting for, and nothing once a look can load", () => {
  assert.equal(previewNote({ backend: "starting" }), "Starting the lyrics service…");
  assert.equal(previewNote({ backend: "restarting" }), "Restarting the lyrics service…");
  assert.equal(previewNote({ backend: "failed" }), "The lyrics service stopped");
  assert.equal(previewNote({ backend: "running" }), "Reconnecting to the lyrics service…");
  assert.equal(previewNote({ backend: "starting", connected: true }), "", "a look can load: no stand-in");
  assert.equal(previewNote({ backend: "starting", setup: true }), "", "first-time setup has no preview");
});

test("the waiting preview is drawn, announced by the dock instead, and stands still when asked", () => {
  assert.match(page, /<div class="preview-wait" id="preview-wait" aria-hidden="true" hidden>/);
  assert.match(page, /id="preview-wait-draw"/);
  assert.match(page, /id="preview-wait-text"/);
  assert.match(script, /function renderPreviewWait\(app, connected\)/);
  assert.match(script, /previewNote\(\{ backend: app\.backend \|\| "starting", connected, setup: app\.setup === true \}\)/);
  assert.match(script, /renderPreviewWait\(app, connected\);/);
  assert.match(room, /\.preview-wait \{[^}]*border-radius: var\(--ag-radius-10\)/);
  assert.match(room, /keyframes preview-wait \{/);
  assert.match(room, /\.is-reduced \.preview-wait-draw > \.pv \{ animation: none/);
});
