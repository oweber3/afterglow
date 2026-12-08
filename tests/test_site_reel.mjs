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
const css = readFileSync(join(root, "site", "style.css"), "utf8");
const clips = ["drake-fullscreen-cover", "homecoming-bubbles", "trance-glass", "astroworld-kinetic"];
// The still's own layer, from the stylesheet: it has to sit over every clip that is not playing, which
// site.js puts at 0, and under the playing one, which it puts at 2.
const stillZ = (() => {
  const m = /\.reel-poster\s*\{[^}]*z-index:\s*(-?\d+)/.exec(css);
  assert.ok(m, "style.css gives the still a z-index of its own");
  return Number(m[1]);
})();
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
  el.arrive = () => { el.readyState = 2; el.fire("loadeddata"); };
  el.frame = () => { el.arrive(); el.fire("playing"); };
  return el;
}

// Site.js runs as the page's script: give it just the document, window and observers it asks for.
function boot({ reduced = false, formats = BOTH, refusePlay = false } = {}) {
  const section = element();
  const wrap = element();
  const screen = element();
  // As the markup has it: the first tab's picture is showing before a script has run.
  const poster = element({ src: `video/real/${clips[0]}.webp` });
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
    return (entries) => found[0].fire(entries.map((e) => ({ isIntersecting: e.on, intersectionRatio: e.ratio ?? 1, target: screen })));
  };
  const report = (...entries) => watching(/"threshold"/)(entries);
  // What the frame paints on top, worked out from the classes and the inline styles site.js sets: a
  // clip counts only when it is displayed and not fully transparent, the still only while it is not
  // hidden waiting for its own file, and the higher z-index wins.
  const top = () => {
    const layers = [{ name: "the still", z: stillZ, shown: !poster.classes.has("swap") }];
    screen.children.forEach((v, k) => {
      layers.push({ name: `clip ${k}`, z: Number(v.style.zIndex ?? 0), shown: v.style.display !== "none" && v.classes.has("on") });
    });
    const shown = layers.filter((l) => l.shown).sort((a, b) => a.z - b.z);
    return shown.length ? shown.at(-1).name : "nothing";
  };
  return {
    section, wrap, screen, poster, tabs, observers, frames, timers, loaded, top,
    // The frame is really on screen, or not: playback follows it, with no early margin. A callback
    // that says intersecting with ratio 0 is not on screen.
    view: (on, ratio) => report({ on, ratio }),
    // One callback can carry several entries for the frame; the browser puts them in the order it saw
    // them, and only the last one is where the frame is now.
    report,
  };
}

test("no real-song clip is fetched before the section is on screen", () => {
  const page = boot();
  assert.equal(page.observers.length, 1, "one observer, for the frame itself");
  assert.deepEqual(page.observers[0].options, { threshold: 0.25 }, "no early margin: nothing is fetched from afar");
  assert.equal(page.screen.children.length, 4, "one video per tab");
  for (const v of page.screen.children) {
    assert.equal(v.preload, "none", "nothing is preloaded");
    assert.equal(v.src, undefined, "no source until it is shown");
    assert.match(v.getAttribute("data-src"), /^video\/real\/[a-z0-9-]+\.(webm|mp4)$/);
  }
  assert.deepEqual(page.loaded(), [], "no clip asked for");
});

test("the stylesheet hides the still while its next picture loads", () => {
  assert.match(css, /\.reel-poster\.swap\s*\{[^}]*opacity:\s*0/,
    "site.js puts `swap` on the still while a new file is on its way");
});

test("a frame that is only just touching the screen (ratio 0) neither fetches nor plays", () => {
  const page = boot();
  page.view(true, 0);
  assert.deepEqual(page.loaded(), [], "no clip asked for");
  for (const v of page.screen.children) {
    assert.equal(v.src, undefined, "no source");
    assert.equal(v.plays, undefined, "and nothing plays");
  }
  // The same frame at the threshold does play it.
  page.view(true, 0.25);
  assert.deepEqual(page.loaded(), [clips[0]]);
  assert.equal(page.screen.children[0].plays, 1);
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

test("a clip covers the still only once it is playing", () => {
  const page = boot();
  page.view(true);
  const [shown] = page.screen.children;
  assert.equal(shown.plays, 1, "play() was asked");
  assert.equal(shown.classList.contains("on"), false, "the still stays up while the media loads");
  shown.arrive();
  assert.equal(shown.classList.contains("on"), false, "a frame on its own is not enough");
  shown.fire("playing");
  assert.equal(shown.classList.contains("on"), true, "playing fades it in");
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
  // The media turns up anyway (loadeddata): the browser refused to play it, so the still stays.
  shown.arrive();
  assert.equal(shown.classList.contains("on"), false, "loadeddata alone leaves the still on top");
  assert.equal(shown.paused, true, "and nothing plays underneath it");
  shown.refusePlay = false;
  page.tabs[0].fire("click");
  assert.equal(shown.plays, 3);
  assert.equal(shown.paused, false, "the third try plays");
  shown.fire("playing");
  assert.equal(shown.classList.contains("on"), true, "and only playing covers the still");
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
  const [first] = page.screen.children;
  assert.equal(first.src, undefined, "nothing fetched from afar");
  page.tabs[0].fire("click"); // off screen: the still only
  assert.equal(first.src, undefined, "and a click off screen fetches nothing either");
  page.view(true);
  assert.deepEqual(page.loaded(), [clips[0]]);
  assert.equal(first.preload, "auto");
  assert.equal(first.plays, 1);
});

// The reported sequence: play A, switch to B, leave the frame, pick A again from the tabs while they
// are still on screen, then come back. The layers have to follow the selection, not what played last.
test("coming back to the reel shows the clip that is selected, not the one that played last", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  assert.equal(a.classList.contains("on"), true);
  page.tabs[1].fire("click");
  b.frame();
  assert.equal(b.classList.contains("on"), true, "B is showing");
  page.view(false);
  assert.equal(b.paused, true, "the frame left: B stops");
  page.tabs[0].fire("click"); // A picked while the tabs are on screen and the frame is not
  assert.equal(page.tabs[0].getAttribute("aria-selected"), "true");
  assert.equal(page.poster.src, `video/real/${clips[0]}.webp`, "the still under the frame is A's");
  page.view(true);
  assert.equal(b.classList.contains("on"), false, "B is not left covering the frame");
  assert.equal(b.paused, true, "and it is not playing under A");
  assert.ok(Number(b.style.zIndex) < Number(a.style.zIndex), "A is above B");
  assert.equal(a.paused, false, "A plays");
  a.fire("playing");
  assert.equal(a.classList.contains("on"), true, "and A is what shows");
});

test("a clip paused mid-way picks up where it stopped when the frame comes back", () => {
  const page = boot();
  page.view(true);
  const [a] = page.screen.children;
  a.frame();
  a.currentTime = 4;
  page.view(false);
  assert.equal(a.paused, true);
  page.view(true);
  assert.equal(a.currentTime, 4, "not started over");
  assert.equal(a.paused, false);
});

// Reported: playing, then scrolling down until the frame is a sliver on screen (under the 0.25
// threshold, so "off screen"), then fully past it, which is a second "off screen" for a frame that has
// already stopped, then back. The second one must not forget which clip was playing, or the return
// starts it over from 0.
test("scrolling past the reel in two steps and back resumes the clip where it stopped", () => {
  const page = boot();
  page.view(true, 0.3);
  const [a, b] = page.screen.children;
  a.frame();
  a.currentTime = 4;
  page.view(false, 0.1);
  assert.equal(a.paused, true, "a sliver under the threshold is off screen: it stops");
  page.view(false, 0);
  assert.equal(a.paused, true, "and it stays stopped as the frame goes fully out of sight");
  page.view(true, 0.3);
  assert.equal(a.currentTime, 4, "back, the clip carries on where it stopped");
  assert.equal(a.paused, false);
  assert.equal(a.plays, 2, "play() was asked again, without starting over");
  assert.equal(b.paused, true, "and no other clip plays");
  // Saying "on screen" again, which the observer does as the frame moves about, changes nothing.
  a.currentTime = 6;
  page.view(true, 0.8);
  assert.equal(a.currentTime, 6);
  assert.equal(a.plays, 2);
});

test("leaving the frame during a crossfade stops every clip at once", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  page.tabs[1].fire("click");
  assert.equal(a.paused, true, "the outgoing clip stops the moment its tab is replaced");
  assert.equal(a.classList.contains("on"), false, "and it is hidden, so the still shows");
  assert.equal(b.paused, false);
  page.view(false);
  assert.equal(b.paused, true, "and everything stops as the frame leaves");
  assert.equal(a.paused, true);
});

test("a slow tab switch shows the new still, not the old clip", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  page.tabs[1].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[1]}.webp`, "the still is the new tab's");
  assert.equal(a.classList.contains("on"), false, "the old clip is hidden at once");
  assert.equal(b.classList.contains("on"), false, "and the new one waits for its frame");
  b.arrive();
  assert.equal(b.classList.contains("on"), false, "a frame alone does not cover the still");
  b.fire("playing");
  assert.equal(b.classList.contains("on"), true);
});

// A new still is a file of its own, and on a slow connection it arrives after the switch: until it is
// there, the picture on screen belongs to the tab left behind. The frame shows neither rather than the
// wrong one, and the still comes back once its own picture has loaded.
test("a new tab's still waits for its own picture instead of showing the last tab's", () => {
  const page = boot();
  page.view(true);
  assert.equal(page.poster.classList.contains("swap"), false, "the picture the page already shows is this tab's");
  const [a] = page.screen.children;
  a.frame();
  page.tabs[1].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[1]}.webp`, "the still is pointed at the new tab");
  assert.equal(page.poster.classList.contains("swap"), true, "and the last tab's picture is hidden while it loads");
  assert.equal(page.top(), "nothing", "so the tab picked is not painted under the wrong picture");
  page.poster.fire("load");
  assert.equal(page.poster.classList.contains("swap"), false, "its own picture is there, and it shows");
  assert.equal(page.top(), "the still");
});

test("the still is not hidden again for the picture it is already showing", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  page.tabs[1].fire("click");
  page.poster.fire("load");
  b.fire("playing");
  b.pause();                  // the clip stopped, its tab still showing
  page.tabs[1].fire("click"); // so it plays again
  assert.equal(b.plays, 2);
  assert.equal(page.poster.classList.contains("swap"), false, "the same file needs no second wait");
});

test("a still that cannot load does not leave the frame empty", () => {
  const page = boot();
  page.tabs[1].fire("click");
  assert.equal(page.poster.classList.contains("swap"), true, "waiting for it");
  page.poster.fire("error");
  assert.equal(page.poster.classList.contains("swap"), false, "the browser's own sign that it is missing shows instead");
});

// What the frame paints, not just which classes are set: the clip on its way out is hidden on the
// spot and the still is on its own layer, so nothing of the old clip can be seen over the new still
// while the new clip loads.
test("the still is painted over a clip on its way out, and the playing clip over the still", () => {
  assert.ok(stillZ > 0 && stillZ < 2, `the still's layer (${stillZ}) sits between the clips' 0 and 2`);
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  assert.equal(page.top(), "clip 0", "the clip that is playing covers the still");
  page.tabs[1].fire("click");
  assert.equal(page.top(), "nothing", "neither the clip it replaces nor another tab's picture is painted");
  assert.equal(a.style.display, "none", "it is hidden on the spot, with no fade to sit through");
  page.poster.fire("load");
  assert.equal(page.top(), "the still", "its own picture is there: the still is what shows");
  b.arrive();
  assert.equal(page.top(), "the still", "a frame alone leaves the still on top");
  b.fire("playing");
  assert.equal(page.top(), "clip 1", "playing, it is painted over the still");
});

// The frame is only just on screen (a sliver under the threshold): picking a tab then must not leave
// the clip that was playing painted over the new tab's still until the frame comes back.
test("picking a tab while the frame is barely on screen hides the old clip at once", () => {
  const page = boot();
  page.view(true);
  const [a] = page.screen.children;
  a.frame();
  page.view(false, 0.05);
  assert.equal(a.paused, true, "off screen, everything stops");
  page.tabs[2].fire("click");
  assert.equal(page.poster.src, `video/real/${clips[2]}.webp`, "the still is the new tab's");
  page.poster.fire("load");
  assert.equal(page.top(), "the still", "and it is what the frame shows");
  assert.equal(a.style.display, "none", "the old clip is hidden straight away");
  assert.equal(a.classList.contains("on"), false);
  assert.deepEqual(page.loaded(), [clips[0]], "still nothing fetched while the frame is away");
  assert.equal(page.screen.children[2].paused, true, "and nothing plays");
});

// A clip picked while the frame is away starts at its start, even when it played earlier in the visit;
// only the clip that was playing when the frame left carries on from where it stopped.
test("a clip picked while the frame was away starts from its start", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  a.currentTime = 4;           // A played first, and stopped early
  page.tabs[1].fire("click");  // then B
  b.frame();
  b.currentTime = 3;
  page.view(false);            // the frame leaves with B playing
  page.tabs[0].fire("click");  // and A is picked from the tabs while it is away
  page.view(true);
  assert.equal(a.currentTime, 0, "A has a position of its own from earlier, but it is not resumed");
  assert.equal(a.paused, false, "and it plays");
  assert.equal(b.paused, true, "B is not left playing under it");
});

test("the clip that was playing when the frame left resumes while it is still the one showing", () => {
  const page = boot();
  page.view(true);
  const [a, b] = page.screen.children;
  a.frame();
  a.currentTime = 4;
  page.view(false);
  assert.equal(a.paused, true);
  page.tabs[1].fire("click"); // another tab, away from the frame
  page.tabs[0].fire("click"); // and back to the clip that was playing
  page.view(true);
  assert.equal(a.currentTime, 4, "the clip that was playing, still showing, carries on");
  assert.equal(a.paused, false);
  assert.equal(b.paused, true, "the tab picked in between does not");
});

// A callback can carry two entries for the frame at once (a quick scroll in and back out). Only the
// last one is where the frame is now: acting on each in turn would fetch and play a clip the frame
// has already left.
test("an observer callback with two entries for the frame acts on the last one only", () => {
  const page = boot();
  page.report({ on: true, ratio: 0.3 }, { on: false, ratio: 0.05 });
  assert.deepEqual(page.loaded(), [], "the frame had left by the end of the callback: nothing is fetched");
  for (const v of page.screen.children) assert.equal(v.plays, undefined, "and nothing plays");
  // The other way round: it came back, so the last entry is the one that counts.
  page.report({ on: false, ratio: 0.05 }, { on: true, ratio: 0.5 });
  assert.deepEqual(page.loaded(), [clips[0]], "the frame is on screen at the end of this one");
  assert.equal(page.screen.children[0].plays, 1);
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
