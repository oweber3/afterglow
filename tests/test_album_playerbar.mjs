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
  assert.match(js, /import \{ mountControlBar, isEditableOrControlTarget \} from "\.\.\/\.\.\/shared\/controlbar\.js"/);
  assert.match(js, /const bar = mountControlBar\(ag, \{ avoidTop: \['body\[data-layout="card"\] #left'\], avoidTopCap: false \}\)/,
    "at the top of the screen the bar sits under the song card (card layout), however tall the card");
  assert.match(bar, /barTopPx\(win\.innerHeight, b, rects, gap, options\.avoidTopCap !== false\)/);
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

test("lyrics: a toggle button on the bar, before the settings gear, hidden in the card layout and with no song", () => {
  const add = js.indexOf('bar.addButton({\n  id: "lyrics"');
  assert.ok(add > 0, "added with bar.addButton");
  assert.ok(add < js.indexOf("mountQuickPanel(ag,"), "added before the gear");
  assert.match(js, /pressed: false/);
  const fn = js.slice(js.indexOf("function applyLyricsOpen("), js.indexOf("\n}\n", js.indexOf("function applyLyricsOpen(")));
  assert.match(fn, /const hide = isCardLayout\(opts\) \|\| !ag\.track;/);
  assert.match(fn, /lyrBtn\.hidden = hide;\n\s*bar\.refresh\(\);/, "the bar looks again (it may hide with only the gear left)");
  assert.match(js, /ag\.on\("track", \(\) => \{[^}]*applyLyricsOpen\(\);/, "checked again on every song change");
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
  assert.match(js, /ag\.settings\.controlbar_position === "top"/);
});

test("the room the bar takes comes from the bar itself (its real height and edge)", () => {
  // the song details, the expanded title and the card layout's lyrics stay clear of it
  assert.match(css, /#main \{[^}]*padding: max\(4vmin, calc\(var\(--ag-cb-space-top, 0px\) \+ 1\.5vmin\)\) 4vmin max\(4vmin, calc\(var\(--ag-cb-space-bottom, 12vmin\) \+ 1\.5vmin\)\)/);
  assert.match(css, /#bigInfo \{[^}]*var\(--ag-cb-space-bottom/);
  assert.match(cardCss, /body\[data-layout="card"\] #main \{[^}]*padding: 4vmin 4vmin max\(4vmin, calc\(var\(--ag-cb-space-bottom/,
    "the card stays at the top (the bar at the top sits under it)");
  assert.match(cardCss, /body\[data-layout="card"\]\[data-bar="top"\]\.lyr-open #lyr \{ margin-top: calc\(var\(--ag-cb-h/);
  assert.doesNotMatch(css + cardCss, /4vmin 1[0-4]vmin;|padding: 1[0-4]vmin 4vmin 4vmin|6vmin 13vmin/, "no guessed sizes left");
});

test("keyboard: Esc and F for the expanded cover, arrows seek, [ and ] nudge the lyrics", () => {
  for (const key of ['"Escape"', '"f"', '"ArrowLeft"', '"ArrowRight"', '"["', '"]"']) assert.ok(js.includes(`e.key === ${key}`), key);
});

test("keys on the bar's slider, buttons, menus or the settings panel are theirs, not Album's", () => {
  assert.match(js, /import \{ mountControlBar, isEditableOrControlTarget \} from "\.\.\/\.\.\/shared\/controlbar\.js"/);
  const handler = js.slice(js.indexOf('addEventListener("keydown"'));
  const guard = handler.indexOf('if (e.key !== "Escape" && isEditableOrControlTarget(e.target)) return;');
  assert.ok(guard > 0 && guard < handler.indexOf('"ArrowLeft"') && guard < handler.indexOf('"["'), "checked before any shortcut");
  assert.match(handler, /e\.defaultPrevented\) return;/);
});

test("one pending seek: arrows and lyric lines seek through the bar, counting from its position", () => {
  assert.match(js, /const requestSeek = \(ms\) => bar\.seek\(ms\);/);
  assert.match(js, /requestSeek\(Math\.round\(clamp\(bar\.positionMs\(\) \+ \(e\.key === "ArrowRight" \? 5000 : -5000\), 0, dur\)\)\)/);
  assert.match(js, /requestSeek\(Math\.max\(0, ln\.start_ms - ag\.lyricsShiftMs\)\)/);
  assert.doesNotMatch(js, /pendingSeek|ag\.control\("seek"/, "no second pending seek of its own");
});

test("the expanded cover closes onto where the cover is now", () => {
  const fn = (name) => { const i = js.indexOf(`function ${name}(`); return js.slice(i, js.indexOf("\n}\n", i)); };
  assert.match(fn("setExpanded"), /if \(!on && overlayOn\) measureCover\(\);/, "measured again as it starts to close");
  assert.match(fn("applyLyricsOpen"), /relayoutOverlay\(\);/, "the lyrics opened or closed under it");
  assert.match(fn("syncBarPlace"), /relayoutOverlay\(\);/, "the bar moved between bottom and top");
  assert.match(fn("relayoutOverlay"), /if \(overlayOn\) layoutExpanded\(\);/);
});

test("a layout change places the bar again at once (not at the next pointer move)", () => {
  const i = js.indexOf("function applyOptions(");
  const fn = js.slice(i, js.indexOf("\n}\n", i));
  const first = fn.indexOf("if (first) return;");
  const refresh = fn.indexOf("bar.refresh();");
  assert.ok(first > 0 && refresh > first, "after the new layout's attributes are set, on every later change");
  assert.match(bar, /refresh\(\) \{\n\s*syncExtras\(\);\n\s*placeTop\(\);\n\s*measureSpace\(\);\n\s*syncVisibility\(\);/);
});
