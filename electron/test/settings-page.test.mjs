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
// One declaration from a rule body.
function prop(body, name) {
  const m = new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`).exec(body);
  return m ? m[1].trim() : null;
}
const px = (value) => Number(String(value).replace(/px$/, ""));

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

// AG51: every tab has the same column geometry, so switching tabs does not jump.
test("one page width on every tab: the columns do not jump when you switch", () => {
  assert.match(prop(rule(css, ":root"), "--page-w") || "", /^\d+px$/, "one width, in a token");
  assert.match(prop(rule(css, ":root"), "--col-w") || "", /^\d+px$/, "one row width, in a token");
  for (const sel of [".content", ".page.plain .content", ".page.split .content"]) {
    assert.equal(prop(rule(css, sel), "max-width"), "var(--page-w)", `${sel} uses the page width`);
  }
  assert.ok(!/\.page\[data-page="screens"\] \.content \{/.test(css), "the Looks page has no width of its own");
  assert.equal(prop(rule(css, ".rail"), "max-width"), "var(--page-w)", "the looks' rail lines up with the page");
  assert.equal(prop(rule(css, ".page.plain .content > *"), "max-width"), "var(--col-w)",
    "a plain page's rows keep to one column");
  assert.equal(prop(rule(css, ".vp-head, .vp-rows, .view-panel"), "max-width"), "var(--col-w)",
    "the looks panel keeps the same row width as the other tabs");
  assert.ok(!/max-width: 860px/.test(css), "the plain pages' own narrower width is gone");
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
