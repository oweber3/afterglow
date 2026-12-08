// Checks the GitHub Pages site in site/: local links resolve, nothing points outside site/,
// in-page anchors exist, and images have alt text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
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
    // The community projects Afterglow gets lyrics from have their own pages here.
    const community = ["amll-dev/", "ibratabian17/"];
    for (const ref of refs(html)) {
      const gh = ref.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)/);
      if (gh && !community.some((owner) => gh[1].startsWith(owner))) assert.equal(gh[1], "oweber3/afterglow", ref);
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

const css = readFileSync(join(root, "style.css"), "utf8");
const index = readFileSync(join(root, "index.html"), "utf8");

test("animations only move transform and opacity, so they stay off the main thread", () => {
  const blocks = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)];
  assert.ok(blocks.length > 0, "found keyframes");
  for (const [, name, body] of blocks) {
    for (const [, props] of body.matchAll(/\{([^}]*)\}/g)) {
      for (const decl of props.split(";").map((d) => d.trim()).filter(Boolean)) {
        assert.match(decl, /^(opacity|transform)\s*:/, `@keyframes ${name}: ${decl}`);
      }
    }
  }
});

const js = readFileSync(join(root, "site.js"), "utf8");

test("the opening plays on every load, and not at all with reduced motion", () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*\.hero \*[^}]*animation: none/);
  // Nothing remembers that it already played: no "seen" flag, no storage.
  for (const [name, text] of [["style.css", css], ["index.html", index], ["site.js", js]]) {
    assert.doesNotMatch(text, /sessionStorage|localStorage|\.seen\b|"seen"/, name);
  }
});

test("a reload lands at the top, but a link to a section is honoured", () => {
  const head = index.slice(0, index.indexOf("</head>"));
  // In <head>, before the page is laid out: the browser must not put back the old scroll position,
  // and a reload drops a leftover #section so it starts at the top.
  assert.match(head, /<script>[^<]*history\.scrollRestoration = "manual"/);
  assert.match(head, /<script>[^<]*type === "reload"[^<]*replaceState/);
  assert.match(js, /scrollRestoration = "manual"/);
  assert.match(js, /if \(!location\.hash[^)]*\) window\.scrollTo\(\{ top: 0/);
});

test("the headline and Download button are in the first section, outside the decorative opening", () => {
  const hero = index.slice(index.indexOf("<main"), index.indexOf("</section>"));
  assert.match(hero, /<h1\b/);
  assert.match(hero, /class="pill" href="#download"/);
  const opening = /<div class="opening" aria-hidden="true">([\s\S]*?)<\/div>\s*<h1/.exec(hero);
  assert.ok(opening, "the opening comes before the headline");
  assert.doesNotMatch(opening[1], /<a\b|<h1/);
});

test("images have a size set, so nothing shifts as they load", () => {
  for (const m of index.matchAll(/<img\b[^>]*>/g)) {
    assert.match(m[0], /\swidth="\d+"/, m[0]);
    assert.match(m[0], /\sheight="\d+"/, m[0]);
  }
});

const pickerViews = [...index.matchAll(/role="tab"[^>]*data-view="([\w-]+)"/g)].map((m) => m[1]);

test("every view in the picker has its stills and clip", () => {
  assert.ok(pickerViews.length >= 10, `${pickerViews.length} views`);
  for (const v of ["kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass", "album"]) assert.ok(pickerViews.includes(v), v);
  assert.equal(new Set(pickerViews).size, pickerViews.length, "no view twice");
  for (const v of pickerViews) {
    for (const f of [`img/views/${v}.webp`, `img/views/${v}-800.webp`, `video/views/${v}.mp4`]) assert.ok(existsSync(join(root, f)), f);
  }
});

test("every picker tab describes its view and has alt text for its still", () => {
  const tabs = [...index.matchAll(/<button role="tab"[^>]*>/g)].map((m) => m[0]);
  assert.equal(tabs.length, pickerViews.length);
  for (const t of tabs) {
    assert.match(t, /\sdata-what="[^"]{10,}"/, t);
    assert.match(t, /\sdata-alt="[^"]{10,}"/, t);
    assert.match(t, /\sdata-color="#[0-9a-f]{6}"/i, t);
  }
});

// The looks the app offers: the backend's own list, less "off" (not a look) with Album as the
// web/views/album capture. The site has screenshots and a clip for ten of them.
const repo = resolve(root, "..");
const tuple = (text, name) => {
  const m = new RegExp(`^${name} = \\(([\\s\\S]*?)\\)`, "m").exec(text);
  assert.ok(m, `${name} in its Python module`);
  return [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
};
const looks = tuple(readFileSync(join(repo, "afterglow", "protocol.py"), "utf8"), "VIEWS")
  .filter((v) => v !== "off")
  .map((v) => (v === "album_art" ? { folder: "album", name: "Album" } : { folder: v, name: v[0].toUpperCase() + v.slice(1) }));
const webViews = readdirSync(join(repo, "web", "views")).filter((f) => statSync(join(repo, "web", "views", f)).isDirectory());
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

test("the looks the app ships are the web/views captures, Notifications included", () => {
  assert.ok(looks.length > 10, `${looks.length} looks`);
  for (const look of looks) assert.ok(webViews.includes(look.folder), `web/views/${look.folder}`);
  // Floating lyrics is a small separate window, not a look.
  assert.deepEqual(webViews.filter((dir) => !looks.some((look) => look.folder === dir)), ["floating"]);
  assert.ok(looks.some((look) => look.name === "Notifications"), "Notifications is a look");
});

test("the views heading counts every look the app ships, and names them all", () => {
  const m = /<h2 id="views-title">(\w+) ways to see a song\.<\/h2>/.exec(index);
  assert.ok(m, "views heading");
  assert.equal(m[1].toLowerCase(), NUMBER_WORDS[looks.length], `${looks.length} looks`);
  for (const look of looks) assert.match(index, new RegExp(`(^|[^\\w-])${look.name}([^\\w-]|$)`), look.name);
  // The gallery is a subset with its pictures: it never names a look the app does not have.
  for (const v of pickerViews) assert.ok(looks.some((look) => look.folder === v), v);
});

test("the data disclosure names every lyric provider that is on by default, and what it sends", () => {
  const config = readFileSync(join(repo, "afterglow", "config.py"), "utf8");
  const defaults = /^DEFAULTS: dict\[str, Any\] = \{([\s\S]*?)^\}/m.exec(config);
  assert.ok(defaults, "DEFAULTS in config.py");
  const on = [...defaults[1].matchAll(/"lyrics_([a-z]+)": True/g)].map((m) => m[1]);
  assert.ok(on.length, "optional lyric providers on by default");
  const sends = /<p class="label">Sends<\/p>\s*<p>([\s\S]*?)<\/p>/.exec(index);
  assert.ok(sends, "the privacy section's Sends tile");
  const text = sends[1];
  // A provider added to config.py fails here until the site names it too.
  const names = { kpoe: "KPoe", netease: "NetEase" };
  for (const key of on) {
    assert.ok(names[key], `add ${key}'s name to this test and to the Sends tile`);
    assert.ok(text.includes(names[key]), `the Sends tile names ${names[key]}`);
  }
  assert.match(text, /LRCLIB/);
  assert.match(text, /AMLL TTML DB/);
  // What goes out, for the providers that take it.
  for (const word of ["title", "artist", "album", "length"]) assert.match(text, new RegExp(word));
  assert.match(text, /on by default/);
});

test("the FAQ sends people to Settings pages that exist", () => {
  const settings = readFileSync(join(repo, "electron", "settings", "renderer", "index.html"), "utf8");
  const pages = [...settings.matchAll(/<button type="button" role="tab"[^>]*>([\s\S]*?)<\/button>/g)]
    .map((m) => m[1].replace(/<[^>]*>/g, "").trim());
  assert.ok(pages.includes("Looks") && pages.includes("General"), `Settings tabs: ${pages.join(", ")}`);
  for (const m of index.matchAll(/Settings\s*→\s*([A-Z][A-Za-z ]*)/g)) {
    const before = index.slice(Math.max(0, m.index - 20), m.index);
    // The Mac's and Windows' own settings, not Afterglow's.
    if (/System\s*$|Windows:\s*$/.test(before)) continue;
    const page = m[1].trim().split(/\s+/)[0];
    assert.ok(pages.includes(page), `Settings → ${page} is not a Settings page (${pages.join(", ")})`);
  }
});

test("the keyboard shortcut list has the floating lyrics keys", () => {
  const keys = /<dl class="keys">([\s\S]*?)<\/dl>/.exec(index);
  assert.ok(keys, "shortcut list");
  for (const k of ["F", "A", "L", "T", "S", "Q"]) assert.match(keys[1], new RegExp(`<kbd>Alt</kbd> <kbd>${k}</kbd>`), k);
});

test("every 'With your music' tab has its clip in both formats and a still, each small enough for the web", () => {
  const tabs = [...index.matchAll(/<button type="button" class="reel-tab"[\s\S]*?>/g)].map((m) => m[0]);
  assert.ok(tabs.length >= 2, `${tabs.length} tabs`);
  assert.equal(tabs.filter((t) => /aria-selected="true"/.test(t)).length, 1, "exactly one tab selected");
  for (const t of tabs) {
    const clip = (t.match(/\sdata-clip="([a-z0-9-]+)"/) || [])[1];
    assert.ok(clip, t);
    assert.match(t, /\sdata-alt="[^"]{10,}"/, t);
    assert.match(t, /\sdata-color="#[0-9a-f]{6}"/i, t);
    for (const [ext, max] of [["mp4", 2.5e6], ["webm", 2.5e6], ["webp", 2e5]]) {
      const f = join(root, "video", "real", `${clip}.${ext}`);
      assert.ok(existsSync(f), f);
      assert.ok(statSync(f).size <= max, `${clip}.${ext} is ${statSync(f).size} bytes`);
    }
  }
});

test("the primary buttons keep white text at 4.5:1, hover included", () => {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const token = (name) => {
    const m = new RegExp(`--${name}: (#[0-9a-fA-F]{6})`).exec(css);
    assert.ok(m, `--${name} is a token`);
    return m[1];
  };
  for (const state of ["pill", "pill-hover"]) {
    const ratio = contrast(token(state), "#ffffff");
    assert.ok(ratio >= 4.5, `--${state} under white text: ${ratio.toFixed(2)}:1`);
  }
  // Hover uses the token, so it cannot drift below the minimum on its own.
  assert.doesNotMatch(css, /background: #0077ed/);
});

test("the tablet range keeps the privacy tiles wide and the reel labels whole", () => {
  const breakpoints = [...css.matchAll(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/g)]
    .map((m) => ({ width: Number(m[1]), body: m[2] }));
  const widest = (re) => Math.max(0, ...breakpoints.filter((m) => re.test(m.body)).map((m) => m.width));
  // Three privacy columns above the phone layout squeeze sentences into a tall stack.
  assert.ok(widest(/\.trio \{[^}]*grid-template-columns: 1fr/) > 760, "the privacy tiles go full width");
  // Four reel tabs above the phone layout cut their labels ("Metro Boomin") with an ellipsis.
  assert.ok(widest(/\.reel-tabs \{[^}]*repeat\(2, 1fr\)/) > 760, "the reel goes two by two");
});

test("the download tiles share their rows, so the buttons line up", () => {
  assert.match(css, /\.platform \{[^}]*display: grid;[^}]*grid-template-rows: auto auto 1fr auto auto;/);
  assert.doesNotMatch(css, /\.platform > p:not\(\.small\)/);
});
