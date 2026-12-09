// Settings window: the page's layout and the way it reads, from the source (no browser here).
// The numbers the CSS uses are checked against the tokens, so a change to one shows up here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const css = read("../settings/renderer/settings.css");
const tokens = read("../../web/shared/tokens.css");
const html = read("../settings/renderer/index.html");
const js = read("../settings/renderer/settings.mjs");
const design = read("../../docs/design.md");

// The body of the top-level rule for one selector (the rules here are flat: no nested braces).
function rule(source, selector) {
  const at = source.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `no rule for ${selector}`);
  const open = source.indexOf("{", at) + 1;
  const close = source.indexOf("\n}", open);
  assert.ok(close > open, `${selector} is one flat rule`);
  return source.slice(open, close);
}
// One declaration from a rule body. The small rules here keep their declarations on the line
// with the brace, so a `{` or a `;` counts as the start of one, like a line does.
function prop(body, name) {
  const m = new RegExp(`(?:^|[{;\\n])\\s*${name}:\\s*([^;]+);`).exec(body);
  return m ? m[1].trim() : null;
}
const px = (value) => Number(String(value).replace(/px$/, ""));

test("the lock screen preference starts hidden and requires Mac support from the snapshot", () => {
  assert.match(html, /id="lock-screen-lyrics-row" hidden/);
  assert.match(js, /lockScreenAvailable: msg\.platform === "darwin" && msg\.lockScreenAvailable === true/);
  assert.match(js, /\$\("lock-screen-lyrics-row"\)\.hidden = !server\.lockScreenAvailable/);
});

// AG22: the tab bar is fixed over the window, so the page scrolls in the space above it.
test("the tab bar has its own strip at the bottom: nothing scrolls under it", () => {
  const tabsH = px(prop(rule(css, ":root"), "--tabs-h"));
  const barH = px(prop(rule(css, ".tabs"), "height"));
  const gap = px(prop(tokens, "--ag-space-16"));
  assert.ok(tabsH > 0 && barH > 0, "--tabs-h and the bar's height are numbers");
  assert.equal(tabsH, barH + gap, "--tabs-h is the bar plus the gap under it");
  assert.equal(prop(rule(css, ".tabs"), "bottom"), "var(--ag-space-16)", "the bar sits in its strip");
  assert.equal(prop(rule(css, ".app"), "height"), "calc(100% - var(--tabs-h))",
    "the page scrolls above the bar, never behind it");
  assert.doesNotMatch(prop(rule(css, ".content"), "padding") || "", /110px/,
    "no padding left over from hiding rows under the bar");
  assert.ok(barH >= 56, "the bar is still tall enough for its labels");
});

// AG22: the page that fades out during a tab switch is fixed to the window (it must not jump
// when the incoming page resets the scroll), so it has to be told where the room ends: it used
// to run to the window's bottom edge and paint over the tab bar's strip.
test("the page leaving on a tab switch is clipped to the room above the tab bar", () => {
  const leaving = rule(css, ".page.is-leaving");
  assert.equal(prop(leaving, "position"), "fixed", "still fixed, so the switch does not move it");
  assert.equal(prop(leaving, "bottom"), "var(--tabs-h)", "it ends where the tab bar's strip begins");
  assert.equal(prop(leaving, "overflow"), "hidden", "nothing inside it spills past that edge");
  assert.match(js, /prevEl\.style\.top = /, "its top is the scroll position it had, set by the page");
  // The same line as the room it is clipped to: in an 800 px tall window the leaving page's
  // bottom edge is the scroll area's, which is the tab bar's top edge.
  const tabsH = px(prop(rule(css, ":root"), "--tabs-h"));
  const barH = px(prop(rule(css, ".tabs"), "height"));
  const barBottom = length(prop(rule(css, ".tabs"), "bottom"));
  assert.equal(prop(rule(css, ".app"), "height"), "calc(100% - var(--tabs-h))", "the room the pages scroll in");
  assert.equal(800 - tabsH, 800 - barBottom - barH, "the leaving page stops at the bar, never over it");
});

// AG51: every tab has the same column geometry, so switching tabs does not jump.
test("one page width on every tab: the columns do not jump when you switch", () => {
  assert.match(prop(rule(css, ":root"), "--page-w") || "", /^\d+px$/, "one width, in a token");
  assert.match(prop(rule(css, ":root"), "--col-w") || "", /^\d+px$/, "one row width, in a token");
  for (const sel of [".content", ".page.plain .content", ".page.split .content"]) {
    assert.equal(prop(rule(css, sel), "max-width"), "var(--page-w)", `${sel} uses the page width`);
  }
  assert.ok(!/\.page\[data-page="screens"\] \.content \{/.test(css), "the Looks page has no width of its own");
  assert.equal(prop(rule(css, ".rail"), "max-width"), "var(--page-w)", "the looks' rail lines up with the page");
  assert.equal(prop(rule(css, ".page.plain .content > *"), "max-width"), "var(--row-w)",
    "a plain page's rows keep to the one row width");
  assert.equal(prop(rule(css, ".view-panel"), "max-width"), "var(--row-w)",
    "the looks panel keeps the same row width as the other tabs");
  assert.ok(!/max-width: 860px/.test(css), "the plain pages' own narrower width is gone");
});

// Only a split page has a preview to make room for: the other tabs center their column.
test("Looks, Lights and General center their rows; only Appearance and Glow sit left", () => {
  assert.equal(prop(rule(css, ".page.plain .content > *"), "margin-inline"), "auto",
    "a plain page's rows are centered");
  assert.equal(prop(rule(css, ".view-panel"), "margin"), "var(--ag-space-18) auto 0",
    "the looks panel is centered under the rail");
  assert.equal(prop(rule(css, ".page.split .content > *"), "margin-inline"), null,
    "a split page's settings keep to the left of the preview");
});

// -- the page's geometry, as the browser works it out ---------------------------------------
// The numbers below are read from the CSS (and the tokens it uses), then summed the way layout
// does: a centred content box capped at --page-w, less its side padding, then the column a row
// sits in. Checking the declaration alone missed 732 px rows on a 1280 px window, so this test
// asks what width the rows really get. (The scroll bar's gutter is not counted here, since only
// the browser knows its width; with Electron's own layout at a 1120 px window the rows measure
// 652 px, which is these numbers less the 10 px thin scroll bar.)

// A token's value: settings.css's own first, then the shared tokens.
function tokenValue(name) {
  const own = prop(rule(css, ":root"), name);
  if (own) return own;
  const shared = prop(rule(tokens, ":root"), name);
  assert.ok(shared, `no token ${name}`);
  return shared;
}
// "var(--x)" or "46px" -> a number of px, through a token that points at another one.
function length(value, seen = []) {
  const text = String(value).trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(text);
  if (!ref) return px(text);
  assert.ok(!seen.includes(ref[1]), `${ref[1]} points at itself`);
  return length(tokenValue(ref[1]), [...seen, ref[1]]);
}
// A track list's tracks: split on the spaces outside their parentheses.
function tracks(value) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of String(value)) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const splitRule = () => rule(css, ".page.split .content");
const pageW = () => length("var(--page-w)");
const colW = () => length("var(--col-w)");
const pvW = () => length("var(--pv-w)");
const padX = () => length(tracks(prop(rule(css, ".content"), "padding"))[1]);
const splitGap = () => length(prop(splitRule(), "gap"));
// Parse a CSS width media query condition (supports both `(min-width: 1000px)` / `(max-width: 999px)`
// and CSS Media Queries Level 4 range syntax `(width >= 1000px)` / `(width < 1000px)`).
function parseWidthQuery(query) {
  const range = /^\(\s*width\s*(<=|>=|<|>)\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(query.trim());
  if (range) {
    const op = range[1];
    const n = Number(range[2]);
    return {
      query: query.trim(),
      matches: (w) => (op === ">=" ? w >= n : op === ">" ? w > n : op === "<=" ? w <= n : w < n),
    };
  }
  const legacy = /^\(\s*(min|max)-width:\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(query.trim());
  if (legacy) {
    const kind = legacy[1];
    const n = Number(legacy[2]);
    return {
      query: query.trim(),
      matches: (w) => (kind === "min" ? w >= n : w <= n),
    };
  }
  assert.fail(`unrecognised width media query: ${query}`);
}
// The side-by-side rule: sets --row-w on :root.
function sideBySideRule() {
  const m = /@media\s*(\([^)]+\))\s*\{\s*:root\s*\{\s*--row-w:\s*([^;]+);/.exec(css);
  assert.ok(m, "side by side, the row width follows the split column");
  return { ...parseWidthQuery(m[1]), formula: m[2].trim() };
}
// What --row-w comes to in a content box of this width: the split column's width, --col-w or
// what the preview and the gap leave, whichever is less.
const rowAt = (inner) => Math.min(colW(), Math.max(0, inner - pvW() - splitGap()));
// The stacked rule: stacks a split page's settings and preview into one column.
function stackedRule() {
  const m = /@media\s*(\([^)]+\))\s*\{\s*\.page\.split \.content\s*\{\s*grid-template-columns:\s*1fr;/.exec(css);
  assert.ok(m, "a narrow window stacks a split page's settings and preview");
  return parseWidthQuery(m[1]);
}
// One tab's rows at a window width: the content box, whether the preview sits beside them, and
// the widths the two columns (and the preview) get.
function layout(windowW) {
  const inner = Math.min(windowW, pageW()) - 2 * padX();
  const side = sideBySideRule().matches(windowW);
  const stack = stackedRule().matches(windowW);
  assert.notEqual(side, stack, `at ${windowW} px, side-by-side and stacked must be complementary (no gap or overlap)`);
  const beside = side && !stack;
  const row = beside ? Math.min(rowAt(inner), inner - splitGap()) : Math.min(colW(), inner);
  return { inner, beside, row, preview: beside ? inner - row - splitGap() : inner };
}

// AG51: the widths the review measured: Appearance and Glow put their rows in a 732 px column
// at 1280 wide (an 858 px one at 950, where they stack) while General and Lights had 760. A
// second review found the stack had moved up to 1218 px, so the app's usual 1120 px window put
// the preview above the controls and pushed them down. Side by side starts at 1000 px again,
// and the row width is the split column's, so every tab still matches. At 150% display scaling,
// innerWidth can be fractional (e.g. 999.5 px), so the two rules must have zero gap between them.
test("one row width on every tab, wide and narrow: the rows the browser lays out", () => {
  assert.equal(pageW(), 1280, "one page width");
  assert.equal(colW(), 760, "the widest a row gets");
  assert.equal(padX(), 46, "the page's side padding, from the shared spacing token");
  assert.equal(pvW(), 320, "the preview keeps its own width beside the rows");
  assert.equal(splitGap(), 46, "the gap between the two columns");
  const side = sideBySideRule();
  const stack = stackedRule();
  assert.equal(side.formula, "min(var(--col-w), max(0px, 100% - var(--pv-w) - var(--split-gap)))",
    "side by side, a row is the split column's width: --col-w or what the preview leaves");
  // Every width around the breakpoint (including fractional 150% scaling widths) hits one rule only.
  for (const w of [950, 999, 999.25, 999.5, 999.99, 1000, 1000.5, 1120, 1280]) {
    assert.notEqual(side.matches(w), stack.matches(w), `no gap or overlap at ${w} px`);
  }
  assert.equal(stack.matches(999.5), true, "999.5 px (150% scaling) resolves to stacked");
  assert.equal(side.matches(999.5), false, "999.5 px does not match side-by-side");
  assert.equal(side.query, "(width >= 1000px)", "side by side uses range syntax from 1000 px up");
  assert.equal(stack.query, "(width < 1000px)", "stacked uses its exact negation below 1000 px");
  const at999_5 = layout(999.5);
  assert.equal(at999_5.beside, false, "999.5 px stacks preview above settings");
  assert.equal(at999_5.row, 760, "999.5 px stacked rows use --col-w");
  assert.equal(js.includes("window.innerWidth < 1000"), true, "preview height check in JS uses the same < 1000 px boundary");
  assert.equal(prop(splitRule(), "grid-template-columns"), "minmax(0, var(--row-w)) minmax(0, 1fr)",
    "side by side, the settings column is the row width and the preview takes the rest");
  // A stacked split page keeps its rows in the one column rather than the whole window, and the
  // settings column is never narrowed to --row-w's own value there: percentages there would be
  // of the column, so the preview would be taken off the rows a second time.
  assert.equal(prop(rule(css, ".page.split .content > *"), "max-width"), "var(--col-w)",
    "a split page's settings column keeps the widest row width");

  // The app's usual window: the preview is beside the controls, not above them, and the rows
  // are narrower than --col-w so that they can be.
  const at1120 = layout(1120);
  assert.equal(at1120.beside, true, "1120 px: the preview sits beside the settings");
  assert.equal(at1120.row, 662, "1120 px: a row is what the preview leaves of the page");
  assert.equal(at1120.preview, 320, "1120 px: the preview keeps its 320 px beside them");
  assert.equal(at1120.row + splitGap() + at1120.preview, at1120.inner, "1120 px: the three fill the page");

  const at1280 = layout(1280);
  assert.equal(at1280.beside, true, "1280 px: the preview sits beside the settings");
  assert.equal(at1280.row, 760, "1280 px: a row has the whole --col-w");
  assert.equal(at1280.preview, 382, "1280 px: the preview takes the rest of the page");

  // Narrow: the preview stacks above the settings and a row is --col-w again (or the page, if
  // that is narrower), on every tab.
  const at950 = layout(950);
  assert.equal(at950.beside, false, "950 px: the preview stacks above the settings");
  assert.equal(at950.row, 760, "950 px: a stacked page's rows are the one row width");

  // Every tab reads the same token, so plain and split pages cannot drift apart again.
  assert.equal(prop(rule(css, ".page.plain .content > *"), "max-width"), "var(--row-w)",
    "a plain page's rows are the row width");
  assert.equal(prop(rule(css, ".view-panel"), "max-width"), "var(--row-w)",
    "the looks panel is the row width");
  assert.equal(prop(rule(css, ".vp-head, .vp-rows"), "max-width"), "var(--col-w)",
    "and its own rows are capped inside it, not narrowed by the preview again");
  assert.ok(!/max-width: 860px/.test(css), "the plain pages' own narrower width is gone");

  // What the old layout gave: 732 px rows at 1280 (the preview took the row's width from the
  // first column), 858 px when stacked at 950, and a preview above the controls at 1120.
  assert.notEqual(at1280.row, 732, "not the 732 px the first column used to get");
  assert.equal(at950.row, 760, "not the 858 px a stacked page used to get");
});

// AG51: the look arrows read as disabled. Nothing in Settings set that state before, so they
// never showed it; the Looks page's no-screens state is what dims them now.
test("the look arrows read as disabled", () => {
  const nav = rule(css, ".nav:disabled");
  assert.match(prop(nav, "opacity") || "", /^\.\d+$/, "faded");
  assert.equal(prop(nav, "cursor"), "default", "no pointer");
  assert.equal(prop(nav, "pointer-events"), "none", "no hover or click");
  assert.match(css, /\.nav:hover:not\(:disabled\)/, "the hover lift leaves the disabled arrows alone");
  assert.match(js, /\$\("hero-prev"\)\.disabled = none/, "the page disables them while there is no screen");
  assert.match(js, /\$\("hero-next"\)\.disabled = none/);
});

// The arrows step through looks, and a reader hears that: they said "Previous view" and
// "Next view", the word the page never uses for them.
test("the look arrows are announced as looks", () => {
  assert.match(html, /id="hero-prev"[^>]*aria-label="Previous look"/, "the left arrow names a look");
  assert.match(html, /id="hero-next"[^>]*aria-label="Next look"/, "so does the right one");
  assert.doesNotMatch(html, /aria-label="(Previous|Next) view"/, "no reader says view for a look");
});

// AG69: the owner's decision: white on-state with a dark thumb, not the look's colour.
test("switches are white when on, with a dark thumb, as the design guide says", () => {
  assert.equal(prop(rule(css, 'input.switch, input[role="switch"]'), "background"), "var(--ag-quick-switch-off)",
    "off is the recessed track");
  const on = rule(css, 'input.switch:checked, input[role="switch"]:checked');
  assert.equal(prop(on, "background"), "var(--ag-switch-on)", "on is the switch-on token");
  assert.doesNotMatch(on, /look-colour/, "not tinted by the look");
  assert.equal(prop(rule(css, 'input.switch:checked::after, input[role="switch"]:checked::after'), "background"),
    "var(--ag-control-ink)", "the thumb is the dark control ink, as on the quick panel's switch");
  assert.match(tokens, /--ag-switch-on: var\(--ag-white\);/, "the on-state's token is white");
  assert.match(tokens, /--ag-control-ink: #1c1c1e;/, "the thumb's token is dark");
  assert.match(design, /a white track \(`--ag-switch-on`\) with a dark thumb \(`--ag-control-ink`\)/, "the guide says the same");
  // Every switch in the page is the one control (no page draws its own).
  const switches = [...html.matchAll(/<input type="checkbox" role="switch" class="switch"/g)];
  assert.ok(switches.length >= 6, "the page's switches carry the class the rule reads");
});

// AG69: the guide is the UI reference, so it records what the room looks like now.
test("the design guide records the room's tokens and the switch treatment", () => {
  for (const token of ["--ag-canvas", "--ag-room-ink", "--ag-room-screen", "--look-colour", "--ag-switch-on", "--ag-control-ink"]) {
    assert.ok(design.includes(token), `design.md names ${token}`);
  }
  assert.match(design, /settings\.css/, "which file holds the room's own values");
  assert.match(design, /40 × 24|40px × 24px/, "the switch's size");
});

// AG70: the owner's decision is that Afterglow is MIT licensed and ships one notices file, so
// Settings names both licenses a user could otherwise miss and offers the file itself. The
// GeoNames line is the one that lived only in the shipped data (places.json's meta.attribution,
// tools/build_places.py:30).
test("Credits names Afterglow's license and the map data's, and offers the notices file", () => {
  const general = html.slice(html.indexOf('data-page="general"'), html.indexOf('</section>', html.indexOf('data-page="general"')));
  assert.match(general, /<h3 class="group-title" id="h-credits">Credits<\/h3>/, 'a Credits area on the General page');
  assert.match(general, /<div class="group" role="group" aria-labelledby="h-credits">/, 'one group, named by it');
  // Afterglow's own license, in the words of its LICENSE.
  assert.match(general, /MIT licen[sc]e/, "Afterglow's MIT license");
  assert.match(general, /Copyright \(c\) 2026 Owen Weber/, 'and who holds it');
  assert.match(read("../../LICENSE"), /MIT License\r?\n\r?\nCopyright \(c\) 2026 Owen Weber/, 'the same line as LICENSE');
  // GeoNames, which the data file credits and no page showed.
  assert.match(general, /GeoNames/, 'the map data is credited');
  assert.match(general, /CC BY 4\.0/, 'under the license it is used under');
  assert.match(read("../../web/shared/data/places.json").slice(0, 600), /City and country data from GeoNames/, 'the same source as the data file');
  // The button opens the notices: a real button, so Enter and Space work, and it says what it
  // does without the small text beside it.
  assert.match(general, /<button type="button" id="open-notices" class="btn small"[^>]*>Open third-party notices<\/button>/, 'one clear button');
  assert.match(general, /aria-describedby="notices-note"/, 'it points at the note beside it');
  assert.match(general, /<small id="notices-note">Every app, font and library/, 'which says what the file holds');
  // What went wrong is said beside the button, in the room's own error colour, and only then.
  assert.match(general, /<small id="notices-error" class="notices-error" role="status"><\/small>/, 'an empty status for what goes wrong');
  const error = rule(css, '.setting .text .notices-error');
  assert.equal(prop(error, 'color'), 'var(--ag-error)', 'the colour a failed save already uses');
  assert.ok(/:empty \{ display: none; \}/.test(css), 'nothing shows while it is empty');
  // Wired: the page asks the bridge, the bridge asks the main process, which opens its own file.
  assert.match(js, /\$\("open-notices"\)\.addEventListener\("click", async \(\) => \{/, 'the page listens for it');
  assert.match(js, /await bridge\.openNotices\(\)/, 'through the preload bridge');
  const preload = read("../settings/preload.js");
  assert.match(preload, /openNotices\(\) \{\r?\n\s*return ipcRenderer\.invoke\('settings:open-notices'\);/, 'which names no path');
  assert.doesNotMatch(preload, /openPath|openExternal/, 'the page has no shell of its own');
});

// Settings P3: the review found General and Lights rows spanning the whole page, leaving a label
// and its switch over 1000 px apart. The page keeps the one width it has on every tab; the rows
// inside it keep to a narrow inner column instead, the same one the other tabs' rows use.
test('General and Lights keep their rows in a narrow inner column', () => {
  for (const name of ['general', 'lights']) {
    const at = html.indexOf(`data-page="${name}"`);
    assert.ok(at > 0, `the ${name} page is there`);
    const tag = html.slice(html.lastIndexOf('<section', at), html.indexOf('>', at));
    assert.match(tag, /class="page plain"/, `${name} is a plain page`);
  }
  // A plain page's rows read the row width, not the page's: that is the inner column.
  assert.equal(prop(rule(css, '.page.plain .content > *'), 'max-width'), 'var(--row-w)',
    "a plain page's rows keep to the one row width inside the page");
  assert.ok(!/\.page\[data-page="(general|lights)"\] \.content \{/.test(css), 'neither tab sets a width of its own');
  // The column a row gets at every window the app is opened at is inside the 860 px the review
  // asked for, so a label and the control beside it are never 1000 px apart.
  const inner = (w) => Math.min(w, pageW()) - 2 * padX();
  for (const w of [760, 900, 999.5, 1000, 1120, 1280, 1600, 2560]) {
    const i = inner(w);
    const row = sideBySideRule().matches(w) ? Math.min(rowAt(i), i - splitGap()) : Math.min(colW(), i);
    assert.ok(row <= 860, `${w} px: a row is ${row} px, inside the 860 px inner column`);
    assert.ok(row <= colW(), `${w} px: never wider than the one row width (${colW()} px)`);
    assert.ok(row > 0, `${w} px: a row is still there`);
  }
});
