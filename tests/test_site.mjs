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

test("the update and removal FAQ distinguishes Windows cleanup from Mac caches", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const removal = html.split("How do I uninstall it?</summary>")[1].split("</details>")[0];
  assert.match(removal, /Windows[^.]*removes[^.]*update/i);
  assert.match(removal, /~\/Library\/Caches\/com\.afterglow\.desktop\.update/);
  assert.match(removal, /~\/Library\/Logs/);
  assert.match(html, /next time you open Afterglow/i);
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

// Every rule for one selector, in file order, with the max-width of the @media block it sits in
// (null at the top level). These rules all have the same specificity, so the last match wins.
function rulesFor(text, selector) {
  const out = [];
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
  (function walk(sheet, width) {
    let i = 0;
    while (i < sheet.length) {
      const open = sheet.indexOf("{", i);
      if (open === -1) break;
      const head = sheet.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < sheet.length && depth) {
        if (sheet[j] === "{") depth++;
        else if (sheet[j] === "}") depth--;
        j++;
      }
      const body = sheet.slice(open + 1, j - 1);
      if (/^@media\b/.test(head)) {
        const max = /max-width:\s*(\d+)px/.exec(head);
        walk(body, max ? Number(max[1]) : width);
      } else if (!head.startsWith("@")) {
        for (const one of head.split(",").map((s) => s.trim())) if (one === selector) out.push({ width, body });
      }
      i = j;
    }
  })(clean, null);
  return out;
}

// The text inside the block that starts with `head`, braces balanced (the block may hold an @media).
function blockAt(text, head) {
  const at = text.indexOf(head);
  assert.ok(at >= 0, `${head} is in the stylesheet`);
  let depth = 0;
  const open = text.indexOf("{", at);
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  assert.fail(`unclosed ${head}`);
}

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

// The Sends tile says one thing per provider, and each has to match what the code does: the AMLL
// index is searched here but the lyric file it fetches is named after the song; NetEase takes the
// title and artist, then the NetEase id of the song it picked; LRCLIB and KPoe take it all; the
// Apple catalog takes title and artist, then the ids of what it matched.
test("each provider in the Sends tile is described by what the code really sends", () => {
  const sends = /<p class="label">Sends<\/p>\s*<p>([\s\S]*?)<\/p>/.exec(index);
  const plain = sends[1].replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  const sentences = plain.split(/(?<=\.)\s+/);
  const about = (name) => sentences.filter((s) => s.includes(name));

  // AMLL: lyrics_amll.py searches its (downloaded) index locally, then fetches raw-lyrics/<file>.ttml.
  const amllPy = readFileSync(join(repo, "afterglow", "lyrics_amll.py"), "utf8");
  assert.match(amllPy, /TTML_URL = .*raw-lyrics\/\{\{file\}\}/, "the TTML URL is built from the file name");
  assert.match(amllPy, /MAX_CANDIDATES = \d+/, "it works through a few candidates");
  const amll = about("AMLL TTML DB");
  assert.equal(amll.length, 1, "one sentence about the AMLL TTML DB");
  assert.match(amll[0], /download/i, "it says the list is downloaded");
  // The index is matched by title and artist here; the files it then fetches are the ones the index
  // lists for that song, more than one if the first does not match, so the request can show which
  // song it is without the name saying so.
  assert.match(amll[0], /file[^.]*indexed for that song/i, "the file it asks for is the one indexed for that song");
  assert.match(amll[0], /one or more/i, "it says a search can fetch more than one candidate");
  assert.match(amll[0], /which song/i, "and that the request can reveal which song it is");
  assert.doesNotMatch(plain, /named after the song|file's name is the title/i, "no claim that the file name is the title");
  assert.doesNotMatch(plain, /never sent|song itself|nothing about the song/i, "no claim that no song detail leaves");

  // NetEase: the title and artist go in the search, then lyrics_netease.py asks for the ids it picked.
  const neteasePy = readFileSync(join(repo, "afterglow", "lyrics_netease.py"), "utf8");
  assert.match(neteasePy, /title = _CLEAN_MARK\.sub\("", query\.title\)\.strip\(\) or query\.title/,
    "the search title comes from the track title with the clean label removed");
  assert.match(neteasePy, /search_params = \{"s": f"\{title\} \{query\.artist\}"\.strip\(\), "type": 1, "limit": 10\}/,
    "the only song details in the search are title and artist");
  assert.match(neteasePy, /\{"id": song_id/, "the lyric request is the NetEase song id");
  assert.match(neteasePy, /MAX_CANDIDATES = \d+/, "it works through a few candidates");
  const netease = about("NetEase").find((s) => /ID/i.test(s));
  assert.ok(netease, "a sentence about the NetEase song ID");
  assert.match(netease, /title and artist/i, "and that the search takes the title and artist");
  assert.match(netease, /one or more/i, "it says the lyrics of more than one candidate can be asked for");

  // LRCLIB and KPoe: track_name/artist_name/album_name/duration, title/artist/album/duration.
  for (const [name, word] of [["LRCLIB", "length"], ["KPoe", "length"]]) {
    const line = about(name).find((s) => /album/i.test(s));
    assert.ok(line, `${name}'s sentence names the album`);
    for (const field of ["title", "artist", word]) assert.match(line, new RegExp(field), `${name}: ${field}`);
  }

  // The Apple catalog: motion_art.py searches by title and artist, then asks for the song and album
  // by id.
  const motionPy = readFileSync(join(repo, "afterglow", "motion_art.py"), "utf8");
  assert.match(motionPy, /_catalog\(f"\/songs\//, "the catalog is asked for the song by its id");
  assert.match(motionPy, /_catalog\(f"\/albums\//, "and for the album by its id");
  const catalog = about("catalog").find((s) => /IDs/.test(s));
  assert.ok(catalog, "a sentence about the Apple ids");
  assert.match(catalog, /title and artist/i, "which starts from the title and artist");

  // The cover the player didn't give: coverlookup.py searches itunes.apple.com/search with the
  // title and artist (engine.py only gates the catalog on live album art), and a catalog cover that
  // won't download sends its album's catalog id to itunes.apple.com/lookup.
  const coverPy = readFileSync(join(repo, "afterglow", "coverlookup.py"), "utf8");
  assert.match(coverPy, /SEARCH_URL = "https:\/\/itunes\.apple\.com\/search"/);
  assert.match(coverPy, /LOOKUP_URL = "https:\/\/itunes\.apple\.com\/lookup"/);
  assert.match(coverPy, /_get\(LOOKUP_URL, \{"id": album_id\}/, "the catalog album's id goes to the public lookup");
  const enginePy = readFileSync(join(repo, "afterglow", "engine.py"), "utf8");
  assert.match(enginePy, /async def _catalog_songs[\s\S]*?if not self\.config\.motion_artwork:\s*\n\s*return None/,
    "live album art gates the catalog only, never the public iTunes search");
  const still = about("iTunes search");
  assert.equal(still.length, 1, "one sentence about the public iTunes search");
  assert.match(still[0], /title and artist/i);
  assert.match(still[0], /whether or not live album art is on/i, "it runs with the setting off too");
  const albumId = about("iTunes lookup");
  assert.equal(albumId.length, 1, "one sentence about the public iTunes lookup");
  assert.match(albumId[0], /catalog ID/i, "and that the album's catalog id goes there");
});

test("the privacy intro says what still goes out with live album art off", () => {
  const intro = /<p class="sub">(No account, no analytics[^<]*)<\/p>/.exec(index);
  assert.ok(intro, "the privacy intro");
  const plain = intro[1].replace(/\s+/g, " ");
  assert.match(plain, /iTunes search/i);
  assert.match(plain, /whether or not live album art is on/i, "the public search runs with the setting off");
  assert.match(plain, /catalog ID/i, "and a catalog album ID can follow it");
  assert.match(plain, /public/i, "both are the public endpoints");
  // The tile's condition for the search, and the two endpoints told apart: an album's catalog ID goes
  // to itunes.apple.com/lookup, which is a different request from itunes.apple.com/search.
  assert.match(plain, /no cover/i, "it says when the search runs, as the Sends tile does");
  assert.match(plain, /iTunes lookup/i, "the lookup is named as the lookup");
  assert.doesNotMatch(plain, /same (public )?lookup/i, "it is not called the same request as the search");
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
  // At 800px these rules all match; same specificity, so the last one in the file wins. That is how
  // the browser picks it, and it is what went wrong when the reel's tablet rule sat above the
  // four-column rule it was meant to override.
  const columnRule = (body) => {
    const m = /grid-template-columns:\s*(repeat\((\d+),|1fr)/.exec(body);
    return m ? (m[2] ? Number(m[2]) : 1) : null;
  };
  const winner = (selector) => rulesFor(css, selector)
    .filter((rule) => rule.width === null || rule.width >= 800)
    .filter((rule) => columnRule(rule.body) !== null)
    .at(-1);
  // Three privacy columns above the phone layout squeeze sentences into a tall stack.
  const trio = winner(".trio");
  assert.equal(columnRule(trio.body), 1, "the privacy tiles go full width");
  assert.ok(trio.width > 760, `the privacy rule is the tablet one, not the phone one (${trio.width})`);
  // Four reel tabs above the phone layout cut their labels ("Metro Boomin") with an ellipsis.
  const reel = winner(".reel-tabs");
  assert.equal(columnRule(reel.body), 2, "the reel goes two by two");
  assert.ok(reel.width > 760, `the reel rule is the tablet one, not the phone one (${reel.width})`);
  // The wide layout keeps its four.
  const wide = rulesFor(css, ".reel-tabs").filter((rule) => rule.width === null).at(-1);
  assert.equal(columnRule(wide.body), 4, "the top-level rule is four columns");
});

test("the site calls them looks, not views", () => {
  // The app's word for a lyric screen is a look (Settings → Looks); the page says the same.
  const plain = index.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  assert.doesNotMatch(plain, /\bviews?\b/i, (/\bviews?\b/i.exec(plain) || [])[0]);
  // Read out loud, so the alt text and labels say it too.
  for (const m of index.matchAll(/\s(?:alt|aria-label|data-alt)="([^"]*)"/g)) {
    assert.doesNotMatch(m[1], /\bviews?\b/i, m[0]);
  }
});

test("the download tiles share their rows, so the buttons line up", () => {
  assert.match(css, /\.platform \{[^}]*display: grid;[^}]*grid-template-rows: auto auto 1fr auto auto;/);
  assert.doesNotMatch(css, /\.platform > p:not\(\.small\)/);
  // Side by side the two tiles' five rows are the parent's five rows (subgrid), so a description
  // that wraps to a line more in one tile cannot push that tile's buttons down: both start theirs
  // at the same row. Stacked on a phone there is nothing to line up with, so it is kept off there.
  assert.match(css, /@media \(min-width: 761px\) \{\s*\.platforms \{[^}]*grid-template-rows: repeat\(5, auto\)/);
  assert.match(css, /\.platform \{[^}]*grid-row: 1 \/ -1;[^}]*grid-template-rows: subgrid/);
  // A browser without subgrid gets the same lineup from flexbox: equal-height cards, the buttons
  // starting at the same height because the row above them is made equal, and only where the two
  // tiles sit side by side. The notes come after the buttons, so they must not be what decides where
  // the buttons go: the space they leave collects between the two, under the buttons.
  const fallback = blockAt(css, "@supports not (grid-template-rows: subgrid)");
  assert.match(fallback, /@media \(min-width: 761px\)/, "only side by side, never stacked");
  assert.match(fallback, /\.platforms \{[^}]*display: flex;[^}]*align-items: stretch/, "cards of equal height");
  assert.match(fallback, /\.platform \{[^}]*display: flex;[^}]*flex-direction: column/, "each tile a column");
  assert.match(fallback, /\.platform p:first-of-type \{[^}]*min-height: [\d.]+em/, "the descriptions share a height");
  assert.match(fallback, /\.platform > \.pill, \.platform > \.pills \{[^}]*margin-bottom: auto/,
    "the space left over pools below the buttons, not above them");
  // A flex column stretches what it holds to its own width: without this the lone Windows link is a
  // bar the width of the card instead of a button the width of its words.
  assert.match(fallback, /\.platform > \.pill, \.platform > \.pills \{[^}]*align-self: flex-start/,
    "the buttons keep the width of their words");
  assert.doesNotMatch(fallback, /margin-top: auto/, "the notes cannot push the buttons down");
  // Same specificity as the margin rule it overrides, so it has to come after it in the file.
  assert.ok(css.indexOf("@supports not (grid-template-rows: subgrid)") > css.indexOf(".platform .pill { margin-top: 22px"),
    "the fallback comes after the margin it overrides");
});

test("both guides use the same keep-running option as setup and Settings", () => {
  const label = "Keep running when I close the window";
  for (const file of ["electron/home/renderer/model.mjs", "electron/settings/renderer/index.html",
    "README.md", "electron/README.md"]) {
    const content = readFileSync(join(root, "..", file), "utf8");
    assert.ok(content.includes(label), file + " must use the current close preference");
    assert.doesNotMatch(content, /closing the afterglow window quits/i, file);
  }
});
