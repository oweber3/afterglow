// The website's "With your music" reel (site/site.js) in a stand-in DOM. It keeps the four
// real-song clips off the network until the section is on screen and until a tab is shown, and it
// stops cycling once the section leaves the screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "site", "site.js"), "utf8");
const clips = ["drake-fullscreen-cover", "homecoming-bubbles", "trance-glass", "astroworld-kinetic"];

function element(attrs = {}) {
  const el = {
    attrs: { ...attrs },
    handlers: {},
    classes: new Set(),
    children: [],
    parts: {},
    lists: {},
    styleProps: {},
    getAttribute(name) { return el.attrs[name] ?? null; },
    setAttribute(name, value) { el.attrs[name] = String(value); },
    addEventListener(type, fn) { (el.handlers[type] ??= []).push(fn); },
    appendChild(child) { el.children.push(child); return child; },
    querySelector(selector) { return el.parts[selector] ?? null; },
    querySelectorAll(selector) { return el.lists[selector] ?? []; },
    focus() {},
    fire(type, event = {}) { for (const fn of el.handlers[type] ?? []) fn(event); },
  };
  el.classList = {
    add: (name) => el.classes.add(name),
    remove: (name) => el.classes.delete(name),
    contains: (name) => el.classes.has(name),
  };
  el.style = { setProperty(name, value) { el.styleProps[name] = value; } };
  return el;
}

function video() {
  const el = element();
  el.paused = true;
  el.currentTime = 0;
  el.duration = 0;
  el.canPlayType = (type) => (type.startsWith("video/webm") || type === "video/mp4" ? "probably" : "");
  el.play = () => { el.plays = (el.plays ?? 0) + 1; el.paused = false; return Promise.resolve(); };
  el.pause = () => { el.paused = true; el.pauses = (el.pauses ?? 0) + 1; };
  el.load = () => { el.loads = (el.loads ?? 0) + 1; };
  return el;
}

// Site.js runs as the page's script: give it just the document, window and observers it asks for.
function boot({ reduced = false } = {}) {
  const section = element();
  const wrap = element();
  const screen = element();
  const poster = element();
  const tabs = clips.map((clip, i) => {
    const tab = element({ "data-clip": clip, "data-color": "#c08a55", "data-alt": `Clip ${i}`, id: `reel-tab-${i}` });
    tab.parts[".reel-bar"] = element();
    return tab;
  });
  section.parts[".reel-wrap"] = wrap;
  section.parts[".reel-screen"] = screen;
  section.parts[".reel-poster"] = poster;
  section.lists[".reel-tab"] = tabs;

  const document = {
    getElementById: (id) => (id === "real" ? section : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: video,
  };
  const observers = [];
  class FakeIntersectionObserver {
    constructor(callback, options) { this.callback = callback; this.options = options; this.targets = []; observers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.targets = []; }
    fire(entries) { this.callback(entries, this); }
  }
  const frames = [];
  const timers = [];
  const window = {
    innerWidth: 1280,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: reduced }),
    addEventListener() {},
    scrollTo() {},
    IntersectionObserver: FakeIntersectionObserver,
  };
  const run = new Function(
    "window", "document", "history", "location", "IntersectionObserver", "Image",
    "requestAnimationFrame", "setTimeout", "clearTimeout", source,
  );
  run(
    window, document, {}, { hash: "", pathname: "/", search: "" }, FakeIntersectionObserver, function Image() {},
    (fn) => frames.push(fn),
    (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    () => {},
  );
  const loaded = () => screen.children.filter((v) => v.src).map((v) => (v.src.match(/\/([a-z0-9-]+)\.\w+$/) || [])[1]);
  return { section, wrap, screen, poster, tabs, observers, frames, timers, loaded };
}

test("no real-song clip is fetched before the section is on screen", () => {
  const page = boot();
  assert.equal(page.observers.length, 1, "the reel watches the screen");
  assert.equal(page.screen.children.length, 4, "one video per tab");
  for (const v of page.screen.children) {
    assert.equal(v.preload, "none", "nothing is preloaded");
    assert.equal(v.src, undefined, "no source until it is shown");
    assert.match(v.getAttribute("data-src"), /^video\/real\/[a-z0-9-]+\.(webm|mp4)$/);
  }
  assert.deepEqual(page.loaded(), [], "no clip asked for");
});

test("the section fetches only the clip it is showing", () => {
  const page = boot();
  page.observers[0].fire([{ isIntersecting: true, target: page.screen }]);
  assert.deepEqual(page.loaded(), [clips[0]], "the visible clip, and only that one");
  const [shown] = page.screen.children;
  assert.equal(shown.preload, "auto");
  assert.equal(shown.plays, 1, "it plays");
  for (const v of page.screen.children.slice(1)) assert.equal(v.src, undefined);
});

test("choosing a tab fetches that clip, and still not the rest", () => {
  const page = boot();
  page.observers[0].fire([{ isIntersecting: true, target: page.screen }]);
  page.tabs[2].fire("click");
  assert.deepEqual(page.loaded(), [clips[0], clips[2]]);
  assert.equal(page.tabs[2].getAttribute("aria-selected"), "true");
  assert.equal(page.tabs[0].getAttribute("aria-selected"), "false");
  assert.equal(page.poster.src, `video/real/${clips[2]}.webp`, "the still under it matches");
});

test("a clip that ends does not start another while the section is off screen", () => {
  const page = boot();
  const [observer] = page.observers;
  observer.fire([{ isIntersecting: true, target: page.screen }]);
  observer.fire([{ isIntersecting: false, target: page.screen }]);
  assert.equal(page.screen.children[0].paused, true, "paused off screen");
  page.screen.children[0].fire("ended");
  assert.deepEqual(page.loaded(), [clips[0]], "no next clip is fetched");
  assert.equal(page.tabs[0].getAttribute("aria-selected"), "true", "still showing the first");
});

test("on screen, a finished clip hands over to the next one", () => {
  const page = boot();
  page.observers[0].fire([{ isIntersecting: true, target: page.screen }]);
  page.screen.children[0].fire("ended");
  assert.equal(page.tabs[1].getAttribute("aria-selected"), "true");
  assert.deepEqual(page.loaded(), [clips[0], clips[1]]);
});

test("with reduced motion the stills stay and no clip is fetched at all", () => {
  const page = boot({ reduced: true });
  assert.equal(page.observers.length, 0, "nothing to watch");
  assert.equal(page.screen.children.length, 0, "no videos");
  page.tabs[1].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[1]}.webp`);
  assert.deepEqual(page.loaded(), []);
});
