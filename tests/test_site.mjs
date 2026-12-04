// Checks the GitHub Pages site in site/: local links resolve, nothing points outside site/,
// in-page anchors exist, and images have alt text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "site");
const htmlFiles = readdirSync(root, { recursive: true })
  .filter((f) => f.endsWith(".html"))
  .map((f) => join(root, f));

function refs(html) {
  return [...html.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
}

test("site has an index page", () => {
  assert.ok(existsSync(join(root, "index.html")));
});

for (const file of htmlFiles) {
  const name = relative(root, file);
  const html = readFileSync(file, "utf8");

  test(`${name}: starts with a doctype and has a title and lang`, () => {
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.match(html, /<html lang="[a-z-]+">/);
    assert.match(html, /<title>[^<]+<\/title>/);
  });

  test(`${name}: local links and assets exist inside site/`, () => {
    for (const ref of refs(html)) {
      if (/^(https?:|mailto:|#)/.test(ref)) continue;
      const target = resolve(dirname(file), ref.split(/[?#]/)[0]);
      assert.ok(target.startsWith(root + sep), `${ref} points outside site/`);
      assert.ok(existsSync(target), `${ref} does not exist`);
    }
  });

  test(`${name}: in-page anchors have targets`, () => {
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const ref of refs(html)) {
      if (ref.startsWith("#") && ref.length > 1) assert.ok(ids.has(ref.slice(1)), `missing #${ref.slice(1)}`);
    }
  });

  test(`${name}: never references docs/`, () => {
    for (const ref of refs(html)) assert.ok(!/(^|\/)docs\//.test(ref.replace(/^https?:\/\/[^/]+/, "")), ref);
  });

  test(`${name}: every image has alt text`, () => {
    for (const m of html.matchAll(/<img\b[^>]*>/g)) assert.match(m[0], /\salt="/, m[0]);
  });

  test(`${name}: download buttons fetch the latest release's files directly`, () => {
    if (!html.includes('id="download"')) return;
    const latest = "https://github.com/oweber3/afterglow/releases/latest/download/";
    // Version-free names, so the buttons never change between releases (packaging/README.md "Publishing a release").
    for (const file of ["Afterglow-Setup.exe", "Afterglow-Mac.dmg", "Afterglow-Mac-Intel.dmg"]) assert.ok(refs(html).includes(latest + file), file);
  });

  test(`${name}: the Intel Mac link is labelled as one`, () => {
    if (!html.includes('id="download"')) return;
    const m = /<a [^>]*href="[^"]*\/Afterglow-Mac-Intel\.dmg"[^>]*>([^<]+)<\/a>/.exec(html);
    assert.ok(m, "an Intel Mac download link");
    assert.match(m[1], /Intel Mac/);
  });

  test(`${name}: GitHub links point at this project`, () => {
    for (const ref of refs(html)) {
      const gh = ref.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)/);
      if (gh && !gh[1].startsWith("amll-dev/")) assert.equal(gh[1], "oweber3/afterglow", ref);
    }
  });
}

test("site logo matches the shared Eclipse logo assets", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { logoSvg } = require("../electron/lib/logo.js");
  const shared = resolve(root, "..", "web", "shared", "logo");
  const onDisk = readFileSync(join(root, "img", "logo.svg"), "utf8").trim();
  assert.equal(onDisk, logoSvg(), "regenerate site/img/logo.svg with packaging/make-icon.js --all");
  assert.equal(onDisk, readFileSync(join(shared, "logo.svg"), "utf8").trim());
  assert.deepEqual(readFileSync(join(root, "img", "favicon-16.png")), readFileSync(join(shared, "logo-16.png")));
  assert.deepEqual(readFileSync(join(root, "img", "favicon-32.png")), readFileSync(join(shared, "logo-32.png")));
});
