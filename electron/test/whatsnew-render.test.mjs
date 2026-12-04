// What's new in the home window (home/renderer/whatsnew.mjs): a short list per
// version drawn as plain text only (a stand-in document that refuses innerHTML),
// "and N more", the release-page link for released versions, the newest open.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderWhatsNew, formatDate, whatsNewLead, moreLine, hasReleasePage } from "../home/renderer/whatsnew.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A tiny DOM: elements with tag, className, textContent, dataset, children. Setting
// innerHTML / outerHTML or calling insertAdjacentHTML fails the test.
class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.className = "";
    this.dataset = {};
    this.children = [];
    this._text = "";
  }
  set textContent(t) { this._text = String(t); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerHTML(_v) { throw new Error("innerHTML used"); }
  set outerHTML(_v) { throw new Error("outerHTML used"); }
  insertAdjacentHTML() { throw new Error("insertAdjacentHTML used"); }
  append(...nodes) {
    for (const n of nodes) {
      assert.ok(n instanceof FakeEl, "only elements are appended (no HTML strings)");
      this.children.push(n);
    }
  }
  replaceChildren() { this.children = []; this._text = ""; }
  all(tag) {
    const out = [];
    const walk = (e) => { for (const c of e.children) { if (c.tagName === tag.toUpperCase()) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
}
const doc = { createElement: (tag) => new FakeEl(tag) };

const NASTY = '<img src=x onerror="alert(1)"> & <script>bad()</script>';
const VERSIONS = [
  { version: "0.5.0", date: "2026-12-04", highlights: ["New Glass view", NASTY, "Floating lyrics"], more: 30 },
  { version: "0.4.0", date: "2026-12-03", highlights: ["A fresh first-time setup"], more: 1 },
  { version: "0.3.1", date: "bad", highlights: ["One fix"], more: 0 },
  { version: "0.3.2-dev.4", date: "2026-12-05", highlights: ["Dev build"], more: 2 },
];

test("drawn as text only: markup in a line stays visible text", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  const items = box.all("li").map((li) => li.textContent);
  assert.ok(items.includes(NASTY), "the line's text, untouched");
  assert.equal(box.all("img").length, 0);
  assert.equal(box.all("script").length, 0);
});

test("one short list per version, then 'and N more', and the release page", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  assert.equal(box.children.length, 4);
  const [latest, older, oldest, dev] = box.children;
  assert.equal(latest.tagName, "SECTION");
  assert.match(latest.textContent, /Afterglow 0\.5\.0/);
  assert.match(latest.textContent, /December 4, 2026/);
  assert.equal(latest.all("li").length, 3);
  assert.equal(latest.all("h4").length, 0); // no New / Fixed / Faster groups
  assert.match(latest.textContent, /and 30 more fixes and improvements/);
  const link = latest.all("button")[0];
  assert.equal(link.textContent, "See everything that changed");
  assert.equal(link.dataset.release, "0.5.0");
  assert.equal(link.type, "button");
  // older versions: folded, each with its own short list
  assert.equal(older.tagName, "DETAILS");
  assert.equal(older.open, undefined);
  assert.match(older.all("summary")[0].textContent, /Afterglow 0\.4\.0/);
  assert.match(older.textContent, /and 1 more fix or improvement/);
  assert.equal(older.all("button")[0].dataset.release, "0.4.0");
  // nothing more: no "more" line, still the link; an unreadable date left out
  assert.doesNotMatch(oldest.textContent, /more/);
  assert.equal(oldest.all("button").length, 1);
  assert.doesNotMatch(oldest.textContent, /bad/);
  // a dev build's version has no release page
  assert.equal(dev.all("button").length, 0);
  assert.match(dev.textContent, /and 2 more/);
});

test("rendering again replaces what was there; nothing to show is empty", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  renderWhatsNew(box, VERSIONS.slice(1), doc);
  assert.equal(box.children.length, 3);
  renderWhatsNew(box, null, doc);
  assert.equal(box.children.length, 0);
  renderWhatsNew(box, [null, { nope: 1 }, "x"], doc);
  assert.equal(box.children.length, 0);
});

test("dates, 'more' lines, release pages and the lead line", () => {
  assert.equal(formatDate("2026-12-03"), "December 3, 2026");
  assert.equal(formatDate("2026-01-31"), "January 31, 2026");
  for (const bad of ["", null, "2026-13-01", "2026-12-00", "3 Dec", "2026-12-03T00:00:00Z"]) assert.equal(formatDate(bad), "", String(bad));
  assert.equal(moreLine(0), "");
  assert.equal(moreLine(-2), "");
  assert.equal(moreLine("5"), "");
  assert.equal(moreLine(1), "and 1 more fix or improvement");
  assert.equal(moreLine(30), "and 30 more fixes and improvements");
  assert.ok(hasReleasePage("0.5.0"));
  for (const bad of ["0.5.1-dev.2", "v0.5.0", "", null]) assert.ok(!hasReleasePage(bad), String(bad));
  assert.match(whatsNewLead({ mode: "update", versions: VERSIONS }), /updated to 0\.5\.0\. The highlights:/);
  assert.match(whatsNewLead({ mode: "history", versions: VERSIONS }), /newest first/);
  assert.match(whatsNewLead({ mode: "history", versions: [] }), /no notes/);
  assert.match(whatsNewLead(null), /no notes/);
});

test("the page never uses innerHTML for What's new, and asks the main process to open links", () => {
  const mod = readFileSync(join(HERE, "..", "home", "renderer", "whatsnew.mjs"), "utf8");
  assert.doesNotMatch(mod.replace(/\/\/.*$/gm, ""), /innerHTML|outerHTML|insertAdjacentHTML|window\.open|location/);
  const page = readFileSync(join(HERE, "..", "home", "renderer", "home.mjs"), "utf8");
  const fn = page.slice(page.indexOf("function renderWhatsNewDialog"), page.indexOf("function renderByline"));
  assert.ok(fn.length > 0);
  assert.doesNotMatch(fn, /innerHTML/);
  assert.match(page, /bridge\.action\("openRelease", \{ version: b\.dataset\.release \}\)/);
  const html = readFileSync(join(HERE, "..", "home", "renderer", "index.html"), "utf8");
  for (const id of ["whatsnew", "whatsnew-body", "whatsnew-lead", "open-whatsnew", "close-whatsnew", "whatsnew-done", "app-version"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});
