// What's new in the home window (home/renderer/whatsnew.mjs): commit text is drawn
// as plain text only (a stand-in document that refuses innerHTML), the newest
// version in full and older ones folded.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderWhatsNew, formatDate, whatsNewLead, changeCount, SECTIONS } from "../home/renderer/whatsnew.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A tiny DOM: elements with tag, className, textContent, children. Setting
// innerHTML / outerHTML or calling insertAdjacentHTML fails the test.
class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.className = "";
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
  { version: "0.5.0", date: "2026-12-04", new: ["Glass view", NASTY], fixed: ["Lyrics stay in time"], faster: [] },
  { version: "0.4.0", date: "2026-12-03", new: ["Aura view"], fixed: [], faster: ["Settings opens faster"] },
  { version: "0.3.1", date: "bad", new: [], fixed: ["One fix"], faster: [] },
];

test("drawn as text only: markup in a note stays visible text", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  const items = box.all("li").map((li) => li.textContent);
  assert.ok(items.includes(NASTY), "the note's text, untouched");
  assert.equal(box.all("img").length, 0);
  assert.equal(box.all("script").length, 0);
});

test("newest version in full, older ones folded with a count", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  assert.equal(box.children.length, 3);
  const [latest, older, oldest] = box.children;
  assert.equal(latest.tagName, "SECTION");
  assert.match(latest.textContent, /Afterglow 0\.5\.0/);
  assert.match(latest.textContent, /December 4, 2026/);
  assert.deepEqual(latest.all("h4").map((h) => h.textContent), ["New", "Fixed"]); // no empty "Faster"
  assert.equal(older.tagName, "DETAILS");
  assert.equal(older.open, undefined); // folded
  const summary = older.all("summary")[0];
  assert.match(summary.textContent, /Afterglow 0\.4\.0/);
  assert.match(summary.textContent, /2 changes/);
  assert.match(oldest.all("summary")[0].textContent, /1 change$/);
  assert.doesNotMatch(oldest.textContent, /bad/); // an unreadable date is left out
});

test("rendering again replaces what was there; nothing to show is empty", () => {
  const box = new FakeEl("div");
  renderWhatsNew(box, VERSIONS, doc);
  renderWhatsNew(box, VERSIONS.slice(1), doc);
  assert.equal(box.children.length, 2);
  renderWhatsNew(box, null, doc);
  assert.equal(box.children.length, 0);
  renderWhatsNew(box, [null, { nope: 1 }, "x"], doc);
  assert.equal(box.children.length, 0);
});

test("dates, counts and the lead line", () => {
  assert.equal(formatDate("2026-12-03"), "December 3, 2026");
  assert.equal(formatDate("2026-01-31"), "January 31, 2026");
  for (const bad of ["", null, "2026-13-01", "2026-12-00", "3 Dec", "2026-12-03T00:00:00Z"]) assert.equal(formatDate(bad), "", String(bad));
  assert.equal(changeCount(VERSIONS[0]), 3);
  assert.deepEqual(SECTIONS.map((s) => s.title), ["New", "Fixed", "Faster"]);
  assert.match(whatsNewLead({ mode: "update", versions: VERSIONS.slice(0, 1) }), /updated to 0\.5\.0\. Here's what changed\./);
  assert.match(whatsNewLead({ mode: "update", versions: VERSIONS }), /since you last looked/);
  assert.match(whatsNewLead({ mode: "history", versions: VERSIONS }), /newest first/);
  assert.match(whatsNewLead({ mode: "history", versions: [] }), /no notes/);
  assert.match(whatsNewLead(null), /no notes/);
});

test("the page never uses innerHTML for What's new", () => {
  const mod = readFileSync(join(HERE, "..", "home", "renderer", "whatsnew.mjs"), "utf8");
  assert.doesNotMatch(mod.replace(/\/\/.*$/gm, ""), /innerHTML|outerHTML|insertAdjacentHTML/);
  const page = readFileSync(join(HERE, "..", "home", "renderer", "home.mjs"), "utf8");
  const fn = page.slice(page.indexOf("function renderWhatsNewDialog"), page.indexOf("function renderByline"));
  assert.ok(fn.length > 0);
  assert.doesNotMatch(fn, /innerHTML/);
  const html = readFileSync(join(HERE, "..", "home", "renderer", "index.html"), "utf8");
  for (const id of ["whatsnew", "whatsnew-body", "whatsnew-lead", "open-whatsnew", "close-whatsnew", "whatsnew-done", "app-version"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});
