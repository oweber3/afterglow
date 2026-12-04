// Run: node --test tests/test_album_playerbar.mjs
// The Album screen has the same hover player bar as every other view (web/shared/controlbar.js)
// instead of its own seek bar, buttons and toolbar; its lyrics button sits on that bar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// a Windows checkout has CRLF
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const html = read("web/views/album/index.html");
const js = read("web/views/album/album.js");
const css = read("web/views/album/album.css");
const cardCss = read("web/views/album/card.css");
const bar = read("web/shared/controlbar.js");

const GONE = ["progress", "barHit", "times", "controls", "bShuffle", "bPlay", "pillRow", "lyrPill", "toolbar", "tView", "tGlow", "tSettings", "tMotion", "tAll", "bigCtl"];

test("mounts the shared player bar and its settings panel, like the other views", () => {
  assert.match(js, /import \{ mountControlBar \} from "\.\.\/\.\.\/shared\/controlbar\.js"/);
  assert.match(js, /const bar = mountControlBar\(ag, \{ avoidTop: \['body\[data-layout="card"\] #left'\] \}\)/,
    "at the top of the screen the bar sits under the song card (card layout)");
  assert.match(js, /mountQuickPanel\(ag, \{ title: "Album", groups: QUICK_SETTINGS, bar \}\)/,
    "the gear on the bar, with the bar's own options in the panel");
  assert.doesNotMatch(js, /anchor:/, "no panel anchored to a toolbar of its own");
});

test("no seek bar, player buttons or toolbar of its own", () => {
  for (const id of GONE) {
    assert.doesNotMatch(html, new RegExp(`id="${id}"`), `#${id} in index.html`);
    assert.doesNotMatch(js, new RegExp(`\\$\\("${id}"\\)`), `$("${id}") in album.js`);
    for (const [name, text] of [["album.css", css], ["card.css", cardCss]]) {
      assert.doesNotMatch(text, new RegExp(`#${id}\\b`), `#${id} in ${name}`);
    }
  }
  for (const cls of [".rb", ".tb", ".pill", ".badge"]) {
    assert.doesNotMatch(css, new RegExp(`\\${cls}\\b`), `${cls} in album.css`);
  }
  assert.doesNotMatch(js, /ag\.control\("play_pause"\)/, "Space is the bar's (it would toggle twice)");
  assert.doesNotMatch(js, /seekdrag|createSeekDrag/);
});

test("every icon left in the page is used", () => {
  const symbols = [...html.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(symbols.sort(), ["i-fill", "i-fit", "i-note"]);
  for (const id of symbols) assert.ok(html.includes(`#${id}"`) || js.includes(`#${id}`), id);
});

test("lyrics: a toggle button on the bar, before the settings gear, hidden in the card layout", () => {
  const add = js.indexOf('bar.addButton({\n  id: "lyrics"');
  assert.ok(add > 0, "added with bar.addButton");
  assert.ok(add < js.indexOf("mountQuickPanel(ag,"), "added before the gear");
  assert.match(js, /pressed: false/);
  assert.match(js, /lyrBtn\.hidden = isCardLayout\(opts\)/);
  assert.match(js, /lyrBtn\.setAttribute\("aria-pressed", String\(lyricsOpen\)\)/);
  // lit like the bar's other buttons while on: a white disc, as the play button
  assert.match(bar, /\.ag-cb-btn\.ag-cb-extra\[aria-pressed="true"\]/);
});

test("the cover is bigger now the controls are gone, and makes room for the bar", () => {
  const root = css.match(/:root \{([^}]*)\}/)[1];
  const vmin = Number(root.match(/--cover: min\((\d+)vmin/)[1]);
  assert.ok(vmin >= 60, `landscape cover ${vmin}vmin (was 44vmin)`);
  const portrait = css.match(/@media \(orientation: portrait\) \{\n  :root \{ --cover: min\((\d+)vw, (\d+)vh\); \}/);
  assert.ok(portrait && Number(portrait[1]) >= 80 && Number(portrait[2]) >= 45, "portrait cover (was min(70vw, 36vh))");
  // the song details stay clear of the bar at the bottom, or at the top (controlbar_position)
  assert.match(css, /body\[data-bar="top"\] #main \{ padding: 12vmin 4vmin 4vmin; \}/);
  assert.match(js, /ag\.settings\.controlbar_position === "top"/);
});

test("keyboard: Esc and F for the expanded cover, arrows seek, [ and ] nudge the lyrics", () => {
  for (const key of ['"Escape"', '"f"', '"ArrowLeft"', '"ArrowRight"', '"["', '"]"']) assert.ok(js.includes(`e.key === ${key}`), key);
});
