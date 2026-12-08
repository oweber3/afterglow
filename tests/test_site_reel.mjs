// The website's "With your music" reel (site/site.js) in a stand-in DOM. It keeps the four
// real-song clips off the network until the frame is on screen and a tab is showing, plays and
// advances only while the frame is on screen, and holds the still until a clip has a frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "site", "site.js"), "utf8");
const clips = ["drake-fullscreen-cover", "homecoming-bubbles", "trance-glass", "astroworld-kinetic"];
// What canPlayType says: a browser sure of VP9 WebM, one that only takes MP4, and one that takes neither.
const BOTH = { webm: "probably", mp4: "probably" };
const MP4_ONLY = { webm: "", mp4: "probably" };
const NEITHER = { webm: "", mp4: "" };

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

// A video stand-in with no media of its own: readyState stays 0 (the still shows) until the test
// says a frame arrived. play() can refuse, the way a browser blocks it before a click.
function video(formats, { refusePlay = false } = {}) {
  const el = element();
  el.paused = true;
  el.currentTime = 0;
  el.duration = 0;
  el.readyState = 0;
  el.refusePlay = refusePlay;
  el.canPlayType = (type) => (type.startsWith("video/webm") ? formats.webm : type === "video/mp4" ? formats.mp4 : "");
  el.play = () => {
    el.plays = (el.plays ?? 0) + 1;
    if (el.refusePlay) return Promise.reject(new Error("play() refused"));
    el.paused = false;
    return Promise.resolve();
  };
  el.pause = () => { el.paused = true; el.pauses = (el.pauses ?? 0) + 1; };
  el.load = () => { el.loads = (el.loads ?? 0) + 1; };
  // The media arrives late: first a frame, then playing.
  el.frame = () => { el.readyState = 2; el.fire("loadeddata"); el.fire("playing"); };
  return el;
}

// Site.js runs as the page's script: give it just the document, window and observers it asks for.
function boot({ reduced = false, formats = BOTH, refusePlay = false } = {}) {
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
    createElement: () => video(formats, { refusePlay }),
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
  const watching = (re) => {
    const found = observers.filter((o) => re.test(JSON.stringify(o.options)));
    assert.equal(found.length, 1, `one observer with ${re}`);
    return (on) => found[0].fire([{ isIntersecting: on, target: screen }]);
  };
  return {
    section, wrap, screen, poster, tabs, observers, frames, timers, loaded,
    // The frame is really on screen (or not): playback follows it, with no early margin.
    view: (on) => watching(/"threshold"/)(on),
    // A little before it reaches the screen: the clip's length only, nothing plays.
    near: (on) => watching(/"rootMargin"/)(on),
  };
}

test("no real-song clip is fetched before the section is on screen", () => {
  const page = boot();
  assert.equal(page.observers.length, 2, "one for the frame, one for the early length");
  assert.equal(page.screen.children.length, 4, "one video per tab");
  for (const v of page.screen.children) {
    assert.equal(v.preload, "none", "nothing is preloaded");
    assert.equal(v.src, undefined, "no source until it is shown");
    assert.match(v.getAttribute("data-src"), /^video\/real\/[a-z0-9-]+\.(webm|mp4)$/);
  }
  assert.deepEqual(page.loaded(), [], "no clip asked for");
});

test("the section fetches only the clip it is showing, and only plays it on screen", () => {
  const page = boot();
  page.view(true);
  assert.deepEqual(page.loaded(), [clips[0]], "the visible clip, and only that one");
  const [shown] = page.screen.children;
  assert.equal(shown.preload, "auto");
  assert.equal(shown.plays, 1, "it plays");
  for (const v of page.screen.children.slice(1)) assert.equal(v.src, undefined);
});

test("a clip covers the still only once it has a frame", () => {
  const page = boot();
  page.view(true);
  const [shown] = page.screen.children;
  assert.equal(shown.plays, 1, "play() was asked");
  assert.equal(shown.classList.contains("on"), false, "the still stays up while the media loads");
  shown.frame();
  assert.equal(shown.classList.contains("on"), true, "the first frame fades it in");
});

test("a refused play() keeps the still, and picking the tab again tries once more", () => {
  const page = boot({ refusePlay: true });
  page.view(true);
  const [shown] = page.screen.children;
  assert.equal(shown.plays, 1, "play() was asked");
  assert.equal(shown.paused, true, "the browser refused");
  assert.equal(shown.classList.contains("on"), false, "the still is still up");
  page.tabs[0].fire("click");
  assert.equal(shown.plays, 2, "clicking the tab it shows tries play() again");
  shown.refusePlay = false;
  page.tabs[0].fire("click");
  assert.equal(shown.plays, 3);
  assert.equal(shown.paused, false, "the third try plays");
  shown.frame();
  assert.equal(shown.classList.contains("on"), true, "and the frame fades it in");
});

test("choosing a tab fetches that clip, and still not the rest", () => {
  const page = boot();
  page.view(true);
  page.tabs[2].fire("click");
  assert.deepEqual(page.loaded(), [clips[0], clips[2]]);
  assert.equal(page.tabs[2].getAttribute("aria-selected"), "true");
  assert.equal(page.tabs[0].getAttribute("aria-selected"), "false");
  assert.equal(page.poster.src, `video/real/${clips[2]}.webp`, "the still under it matches");
});

test("a tab clicked while the frame is off screen waits for it to be on screen", () => {
  const page = boot();
  page.tabs[2].fire("click");
  assert.equal(page.tabs[2].getAttribute("aria-selected"), "true", "the tab is picked straight away");
  assert.equal(page.poster.src, `video/real/${clips[2]}.webp`, "and its still shows");
  assert.deepEqual(page.loaded(), [], "but nothing is fetched");
  assert.equal(page.screen.children[2].plays, undefined, "and nothing plays");
  page.view(true);
  assert.deepEqual(page.loaded(), [clips[2]], "the clip it is showing, and only that one");
  assert.equal(page.screen.children[2].plays, 1);
});

test("clicking the first tab before it has ever loaded loads it", () => {
  const page = boot();
  page.near(true);
  const [first] = page.screen.children;
  assert.equal(first.preload, "metadata", "its length is fetched early");
  assert.equal(first.plays, undefined, "and nothing plays from there");
  page.tabs[0].fire("click");
  page.view(true);
  assert.deepEqual(page.loaded(), [clips[0]]);
  assert.equal(first.preload, "auto", "the early metadata fetch is raised to a playable one");
  assert.equal(first.plays, 1);
});

test("an early margin fetches the clip's length, but nothing plays or advances", () => {
  const page = boot();
  page.near(true);
  assert.deepEqual(page.loaded(), [clips[0]], "only the clip it is showing");
  const [first] = page.screen.children;
  assert.equal(first.preload, "metadata");
  assert.equal(first.plays, undefined, "no playing from the margin");
  assert.equal(page.timers.length, 0, "nothing is queued to advance");
});

test("a clip that ends does not start another while the section is off screen", () => {
  const page = boot();
  page.view(true);
  page.view(false);
  assert.equal(page.screen.children[0].paused, true, "paused off screen");
  page.screen.children[0].fire("ended");
  assert.deepEqual(page.loaded(), [clips[0]], "no next clip is fetched");
  assert.equal(page.tabs[0].getAttribute("aria-selected"), "true", "still showing the first");
});

test("on screen, a finished clip hands over to the next one", () => {
  const page = boot();
  page.view(true);
  page.screen.children[0].fire("ended");
  assert.equal(page.tabs[1].getAttribute("aria-selected"), "true");
  assert.deepEqual(page.loaded(), [clips[0], clips[1]]);
  assert.equal(page.screen.children[1].plays, 1);
});

test("a browser without VP9 WebM gets the MP4 clips", () => {
  const page = boot({ formats: MP4_ONLY });
  for (const v of page.screen.children) assert.match(v.getAttribute("data-src"), /^video\/real\/[a-z0-9-]+\.mp4$/);
  page.view(true);
  assert.equal(page.screen.children[0].src, `video/real/${clips[0]}.mp4`);
});

test("a browser that can play neither format keeps the stills and fetches nothing", () => {
  const page = boot({ formats: NEITHER });
  assert.equal(page.observers.length, 0, "nothing to watch");
  assert.equal(page.screen.children.length, 0, "no videos");
  page.tabs[1].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[1]}.webp`, "the tab still switches the still");
  assert.deepEqual(page.loaded(), []);
});

test("with reduced motion the stills stay and no clip is fetched at all", () => {
  const page = boot({ reduced: true });
  assert.equal(page.observers.length, 0, "nothing to watch");
  assert.equal(page.screen.children.length, 0, "no videos");
  page.tabs[1].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[1]}.webp`);
  assert.deepEqual(page.loaded(), []);
});
