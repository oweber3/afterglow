import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatTime,
  visibleButtons,
  seekMsFromFraction,
  progressFraction,
  progressStep,
  progressMoved,
  playPauseMeta,
  isBarShown,
  isEditableOrControlTarget,
  barPositionMs,
  confirmsSeek,
  mountControlBar,
  needsKeyboardReveal,
  sliderAriaUnit,
} from "../web/shared/controlbar.js";
import { setRenderQuality } from "../web/shared/framecap.js";

// ---- Pure helper tests ----

test("formatTime formats ms as m:ss and handles invalid values", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(999), "0:00");
  assert.equal(formatTime(-500), "0:00");
  assert.equal(formatTime(59999), "0:59");
  assert.equal(formatTime(65400), "1:05");
  assert.equal(formatTime(215000), "3:35");
  assert.equal(formatTime(null), "--:--");
  assert.equal(formatTime(undefined), "--:--");
  assert.equal(formatTime(Number.NaN), "--:--");
  assert.equal(formatTime(Infinity), "--:--");
});

test("visibleButtons follows controls flags and requires a track", () => {
  const none = { bar: false, previous: false, play_pause: false, next: false, seek: false, shuffle: false, repeat: false, volume: false };
  assert.deepEqual(visibleButtons({ play_pause: true, next: true, previous: true, seek: true }, false), none);
  assert.deepEqual(visibleButtons(null, true), none);
  assert.deepEqual(visibleButtons(undefined, true), none);
  assert.deepEqual(visibleButtons({ play_pause: true, next: false, previous: "yes", seek: false }, true), {
    ...none, bar: true, play_pause: true,
  });
  assert.deepEqual(visibleButtons({ play_pause: true, next: true, previous: true, seek: true }, true), {
    ...none, bar: true, previous: true, play_pause: true, next: true, seek: true,
  });
  // shuffle, repeat and volume: only a real `true` (Apple Music for Windows reports some as false)
  assert.deepEqual(visibleButtons({ shuffle: true, repeat: false, volume: true }, true), {
    ...none, bar: true, shuffle: true, volume: true,
  });
  assert.deepEqual(visibleButtons({ shuffle: 1, repeat: "yes", volume: null }, true), { ...none, bar: true });
});

test("seekMsFromFraction clamps fraction and requires positive finite duration", () => {
  assert.equal(seekMsFromFraction(0, 200000), 0);
  assert.equal(seekMsFromFraction(0.5, 200000), 100000);
  assert.equal(seekMsFromFraction(1, 200000), 200000);
  assert.equal(seekMsFromFraction(-0.2, 200000), 0);
  assert.equal(seekMsFromFraction(1.4, 200000), 200000);
  assert.equal(seekMsFromFraction(0.5, 0), null);
  assert.equal(seekMsFromFraction(0.5, null), null);
  assert.equal(seekMsFromFraction(Number.NaN, 200000), null);
});

test("progressFraction clamps position / duration into [0, 1]", () => {
  assert.equal(progressFraction(0, 100000), 0);
  assert.equal(progressFraction(50000, 100000), 0.5);
  assert.equal(progressFraction(150000, 100000), 1);
  assert.equal(progressFraction(-500, 100000), 0);
  assert.equal(progressFraction(50000, 0), 0);
  assert.equal(progressFraction(50000, null), 0);
});

test("progressStep is half a device pixel, in CSS pixels", () => {
  assert.equal(progressStep(1), 0.5);
  assert.equal(progressStep(2), 0.25);
  assert.equal(progressStep(3), 0.5 / 3);
  assert.equal(progressStep(1.5), 0.5 / 1.5);
  // a ratio that makes no sense: one device pixel per CSS pixel
  assert.equal(progressStep(0), 0.5);
  assert.equal(progressStep(-2), 0.5);
  assert.equal(progressStep(Number.NaN), 0.5);
  assert.equal(progressStep(Infinity), 0.5);
  assert.equal(progressStep("2"), 0.5);
  assert.equal(progressStep(undefined), 0.5);
});

test("progressMoved asks for a redraw once the line moved half a device pixel", () => {
  assert.equal(progressMoved(10, 10.25, 0.25), true);
  assert.equal(progressMoved(10, 10.24, 0.25), false, "a quarter pixel at 2x is not worth a write");
  assert.equal(progressMoved(10, 9.75, 0.25), true, "backwards counts too");
  assert.equal(progressMoved(10, 9.76, 0.25), false);
  assert.equal(progressMoved(10, 10, 0.25), false);
  // nothing drawn yet (a resize, a new song): always write
  assert.equal(progressMoved(Number.NaN, 10, 0.25), true);
  assert.equal(progressMoved(10, Number.NaN, 0.25), true);
  // the default step: half a CSS pixel at 1x
  assert.equal(progressMoved(0, 0.5), true);
  assert.equal(progressMoved(0, 0.49), false);
  // a whole CSS pixel is a visible step on any screen
  assert.equal(progressMoved(0, 1, progressStep(4)), true);
});

test("playPauseMeta switches icon and label by playing state", () => {
  assert.deepEqual(playPauseMeta(false), { icon: "play", label: "Play" });
  assert.deepEqual(playPauseMeta(true), { icon: "pause", label: "Pause" });
});

test("isBarShown checks track, controls, idle, hover, and drag", () => {
  assert.equal(isBarShown({ idle: false, hovering: false, dragging: false, hasControls: false, hasTrack: true }), false);
  assert.equal(isBarShown({ idle: false, hovering: true, dragging: true, hasControls: true, hasTrack: false }), false);
  assert.equal(isBarShown({ idle: true, hovering: false, dragging: false, hasControls: true, hasTrack: true }), false);
  assert.equal(isBarShown({ idle: false, hovering: false, dragging: false, hasControls: true, hasTrack: true }), true);
  assert.equal(isBarShown({ idle: true, hovering: true, dragging: false, hasControls: true, hasTrack: true }), true);
  assert.equal(isBarShown({ idle: true, hovering: false, dragging: true, hasControls: true, hasTrack: true }), true);
});

test("barPositionMs prioritizes active drag, then pending seek, then clamped live ms", () => {
  assert.equal(barPositionMs(10000, 100000, 0.75, { ms: 20000, at: 1000, playing: false }, 1100), 75000);
  assert.equal(barPositionMs(10000, 100000, null, { ms: 40000, at: 1000, playing: true }, 1250), 40250);
  assert.equal(barPositionMs(10000, 100000, null, { ms: 40000, at: 1000, playing: false }, 1250), 40000);
  assert.equal(barPositionMs(-500, 100000), 0);
  assert.equal(barPositionMs(120000, 100000), 100000);
});

// ---- Minimal DOM test harness (same pattern as test_cursor.mjs) ----

function makeEmitter() {
  const listeners = {};
  return {
    addEventListener(type, fn) { (listeners[type] ||= new Set()).add(fn); },
    removeEventListener(type, fn) { listeners[type]?.delete(fn); },
    dispatchEvent(ev) {
      ev.target ??= this;
      for (const fn of [...(listeners[ev.type] || [])]) fn(ev);
      return true;
    },
    listenerCount(type) { return listeners[type] ? listeners[type].size : 0; },
    totalListeners() { return Object.values(listeners).reduce((n, s) => n + s.size, 0); },
  };
}

function makeElement(tagName, ownerDocument) {
  const emitter = makeEmitter();
  const classes = new Set();
  const attrs = {};
  const styleProps = {};
  const children = [];
  let hidden = false;
  let rect = { left: 0, width: 200, top: 0, height: 10 };

  const el = {
    tagName: tagName.toUpperCase(),
    nodeType: 1,
    ownerDocument,
    children,
    dataset: {},
    style: new Proxy(styleProps, {
      set(t, k, v) { t[k] = v; return true; },
      get(t, k) {
        if (k === "setProperty") return (p, v) => { t[p] = v; };
        if (k === "getPropertyValue") return (p) => t[p] || "";
        return t[k];
      },
    }),
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    set className(v) {
      classes.clear();
      String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    get className() { return [...classes].join(" "); },
    set hidden(v) { hidden = !!v; },
    get hidden() { return hidden; },
    set title(v) { attrs.title = String(v); },
    get title() { return attrs.title || ""; },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "class") el.className = v;
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    append(...nodes) {
      for (const n of nodes) {
        n.parentNode = el;
        children.push(n);
      }
    },
    appendChild(n) { n.parentNode = el; children.push(n); return n; },
    remove() {
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      }
    },
    closest(sel) {
      const m = /^button\[data-act\]$/i.test(sel);
      let cur = el;
      while (cur) {
        if (m && cur.tagName === "BUTTON" && cur.dataset.act !== undefined) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    blurCalled: 0,
    blur() { el.blurCalled++; },
    setPointerCapture() {},
    getBoundingClientRect: () => rect,
    setRect(r) { rect = r; },
    get clientWidth() { return rect.width; },
    textContent: "",
    innerHTML: "",
    id: "",
    ...emitter,
  };
  return el;
}

function findByClass(root, cls) {
  if (root.classList?.contains(cls)) return root;
  for (const ch of root.children || []) {
    const hit = findByClass(ch, cls);
    if (hit) return hit;
  }
  return null;
}

// Count the style writes on a fake element (its `style` keeps them in a proxy): how often the bar
// really redraws its fill and thumb, not just how many frames it looked at.
function countStyleWrites(el) {
  const writes = { count: 0 };
  const target = el.style;
  el.style = new Proxy(target, {
    set(t, k, v) { writes.count++; return Reflect.set(t, k, v); },
    get(t, k) { return Reflect.get(t, k); },
  });
  return writes;
}

// The thumb's offset along the bar, in CSS pixels, from its transform.
function thumbOffset(el) {
  const m = /translate3d\((-?[\d.]+)px/.exec(el.style.transform || "");
  return m ? Number(m[1]) : Number.NaN;
}

function setupEnv({ reducedMedia = false, initialCursorIdle = false, dpr = 1 } = {}) {
  let rafSeq = 0;
  const rafCallbacks = new Map();
  let mqListener = null;
  const mq = {
    matches: reducedMedia,
    addEventListener(type, fn) { if (type === "change") mqListener = fn; },
    removeEventListener(type, fn) { if (type === "change" && mqListener === fn) mqListener = null; },
    setMatches(v) { mq.matches = v; mqListener?.(); },
  };

  const winEmitter = makeEmitter();
  const docEmitter = makeEmitter();
  const styles = [];
  const doc = {
    ...docEmitter,
    createElement: (tag) => makeElement(tag, doc),
    getElementById: (id) => styles.find((s) => s.id === id) || null,
    head: { appendChild: (s) => { styles.push(s); return s; } },
    documentElement: null,
    body: null,
    defaultView: null,
  };
  doc.documentElement = makeElement("html", doc);
  if (initialCursorIdle) doc.documentElement.classList.add("cursor-idle");
  doc.body = makeElement("body", doc);
  doc.defaultView = winEmitter;

  Object.assign(winEmitter, {
    document: doc,
    location: { search: "" },
    devicePixelRatio: dpr,
    matchMedia: () => mq,
    requestAnimationFrame: (fn) => { const id = ++rafSeq; rafCallbacks.set(id, fn); return id; },
    cancelAnimationFrame: (id) => { rafCallbacks.delete(id); },
  });

  // Minimal fake AfterglowClient
  const agListeners = {};
  const controlsSent = [];
  let livePos = 15000;
  let liveCalls = 0;
  const ag = {
    track: null,
    playback: null,
    settings: { lyrics_offset_ms: 0, reduced_motion: false, accent_color: "album" },
    on(ev, fn) { (agListeners[ev] ||= new Set()).add(fn); return () => agListeners[ev].delete(fn); },
    emit(ev, msg) {
      if (ev === "track") ag.track = msg.track || null;
      else if (ev === "playback") ag.playback = msg;
      else if (ev === "settings") ag.settings = { ...ag.settings, ...msg };
      for (const fn of [...(agListeners[ev] || [])]) fn(msg, ag);
    },
    control(action, positionMs) { controlsSent.push({ action, positionMs }); return true; },
    positionMs() { liveCalls++; return livePos; },
    livePositionMs() { return livePos; },
    setLivePos(v) { livePos = v; },
    get liveCalls() { return liveCalls; },
    controlsSent,
  };

  // One animation frame: the callbacks get a timestamp, 60 a second unless given (the bar's frame
  // gate reads it, so a frame needs a time just like in a browser).
  let clock = 0;
  const stepRaf = (now = (clock += 1000 / 60)) => {
    const entries = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    for (const [, fn] of entries) fn(now);
    return now;
  };

  return { win: winEmitter, doc, styles, ag, mq, rafCallbacks, stepRaf };
}

test("mountControlBar injects style once, hides without track/controls, and reacts to playback", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  assert.equal(s.styles.length, 2);
  const [tokens, style] = s.styles;
  assert.equal(tokens.rel, "stylesheet");
  assert.match(tokens.href, /\/shared\/tokens\.css$/);
  assert.equal(style.id, "afterglow-controlbar-style");

  const root = s.doc.body.children[0];
  assert.ok(root.classList.contains("ag-cb"));
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.rafCallbacks.size, 0, "no rAF loop while hidden");

  // Track arrives without playback.controls -> still hidden
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000, color: "#ff55aa" } });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.rafCallbacks.size, 0);

  // Playback with controls arrives -> bar shows and runs rAF loop
  s.ag.emit("playback", {
    track_id: "t1",
    playing: true,
    controls: { previous: true, play_pause: true, next: false, seek: false },
  });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  assert.equal(root.style.getPropertyValue("--ag-cb-accent"), "#ff55aa");
  assert.equal(s.rafCallbacks.size, 1);

  const prevBtn = findByClass(root, "ag-cb-prev");
  const playBtn = findByClass(root, "ag-cb-play");
  const nextBtn = findByClass(root, "ag-cb-next");
  assert.equal(prevBtn.hidden, false);
  assert.equal(playBtn.hidden, false);
  assert.equal(nextBtn.hidden, true);
  assert.equal(playBtn.title, "Pause");
  assert.equal(playBtn.getAttribute("aria-label"), "Pause");

  // Button click sends control
  const btnGroup = findByClass(root, "ag-cb-buttons");
  btnGroup.dispatchEvent({ type: "click", target: prevBtn, detail: 1 });
  btnGroup.dispatchEvent({ type: "click", target: playBtn, detail: 1 });
  btnGroup.dispatchEvent({ type: "click", target: nextBtn, detail: 1 }); // hidden: ignored
  assert.deepEqual(s.ag.controlsSent, [
    { action: "previous", positionMs: undefined },
    { action: "play_pause", positionMs: undefined },
  ]);
  assert.equal(prevBtn.blurCalled, 1);

  // Playback paused updates play button title/aria-label
  s.ag.emit("playback", {
    track_id: "t1",
    playing: false,
    controls: { previous: true, play_pause: true, next: true, seek: true },
  });
  assert.equal(playBtn.title, "Play");
  assert.equal(playBtn.getAttribute("aria-label"), "Play");

  // Track becomes null -> bar hides and stops rAF
  s.ag.emit("track", { track: null });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.rafCallbacks.size, 0);

  barApi.destroy();
});

test("afterglow:idle hides/shows, stops/starts rAF, and hover/drag keep bar visible", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  s.ag.emit("track", { track: { id: "t1", duration_ms: 100000, color: "#44ccff" } });
  s.ag.emit("playback", {
    track_id: "t1",
    playing: true,
    controls: { previous: true, play_pause: true, next: true, seek: true },
  });
  const root = s.doc.body.children[0];
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  const callsAtStart = s.ag.liveCalls;

  // One rAF tick while visible calls positionMs once
  s.stepRaf();
  assert.equal(s.ag.liveCalls, callsAtStart + 1);
  assert.equal(s.rafCallbacks.size, 1);

  // Idle true -> hides and cancels rAF
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.rafCallbacks.size, 0);

  // Idle false -> shows and restarts rAF
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  assert.equal(s.rafCallbacks.size, 1);

  // Hovering keeps bar visible even when cursor goes idle
  root.dispatchEvent({ type: "mouseenter" });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);

  // Leaving while cursor is idle hides it
  root.dispatchEvent({ type: "mouseleave" });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.rafCallbacks.size, 0);

  barApi.destroy();
});

test("the pointer leaving the window from over the bar does not leave the bar stuck on", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  s.ag.emit("track", { track: { id: "t1", duration_ms: 100000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { previous: true, play_pause: true, next: true, seek: true } });
  const root = s.doc.body.children[0];
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  root.dispatchEvent({ type: "mouseenter" });
  // no mouseleave on the bar itself; the window reports the pointer gone, then cursor.js goes idle
  s.doc.dispatchEvent({ type: "mouseleave" });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  // a mouseout into another element is not leaving
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  root.dispatchEvent({ type: "mouseenter" });
  s.doc.dispatchEvent({ type: "mouseout", relatedTarget: {} });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  barApi.destroy();
});

test("seek drag previews during move, sends seek once on release, and cancels on track change", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  s.ag.emit("track", { track: { id: "t1", duration_ms: 100000, color: "#00ff88" } });
  s.ag.emit("playback", {
    track_id: "t1",
    playing: true,
    controls: { previous: true, play_pause: true, next: true, seek: true },
  });

  const root = s.doc.body.children[0];
  const hitEl = findByClass(root, "ag-cb-hit");
  const elapsedEl = findByClass(root, "ag-cb-elapsed");
  const fillEl = findByClass(root, "ag-cb-fill");

  let prevented = false;
  hitEl.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 1, clientX: 50, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(elapsedEl.textContent, "0:25"); // 50 / 200 * 100s = 25s
  assert.equal(s.ag.controlsSent.length, 0, "no seek sent on pointerdown");

  // Move to 75% (150 / 200) -> updates preview, still no seek sent
  hitEl.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: 150 });
  assert.equal(elapsedEl.textContent, "1:15");
  assert.equal(fillEl.style.transform, "scaleX(0.7500)");
  assert.equal(s.ag.controlsSent.length, 0, "no seek sent on pointermove");

  // Cursor idle while dragging keeps bar visible
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);

  // Release -> sends seek once for 75000 ms, then hides since cursor was idle
  hitEl.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: 150 });
  assert.deepEqual(s.ag.controlsSent, [{ action: "seek", positionMs: 75000 }]);
  assert.equal(root.classList.contains("ag-cb-visible"), false);

  // Wake bar, start drag, change track mid-drag -> release must NOT seek new track
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  hitEl.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 2, clientX: 100, preventDefault: () => {} });
  s.ag.emit("track", { track: { id: "t2", duration_ms: 80000 } });
  hitEl.dispatchEvent({ type: "pointerup", pointerId: 2, clientX: 100 });
  assert.equal(s.ag.controlsSent.length, 1, "track change canceled drag without seeking new track");

  // Seek disallowed when controls.seek is false
  s.ag.emit("playback", {
    track_id: "t2",
    playing: true,
    controls: { previous: true, play_pause: true, next: true, seek: false },
  });
  let seekDownPrevented = false;
  hitEl.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 3, clientX: 100, preventDefault: () => { seekDownPrevented = true; } });
  assert.equal(seekDownPrevented, false);

  barApi.destroy();
});

test("keyboard Space toggles play_pause and prevents scrolling while leaving [ and ] alone", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  s.ag.emit("track", { track: { id: "t1", duration_ms: 100000 } });
  s.ag.emit("playback", {
    track_id: "t1",
    playing: false,
    controls: { previous: true, play_pause: true, next: true, seek: false },
  });

  let prevented = 0;
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", target: s.doc.body, preventDefault: () => prevented++ });
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", repeat: true, target: s.doc.body, preventDefault: () => prevented++ });
  s.win.dispatchEvent({ type: "keyup", key: " ", code: "Space", target: s.doc.body, preventDefault: () => prevented++ });
  assert.equal(prevented, 3);
  assert.deepEqual(s.ag.controlsSent, [{ action: "play_pause", positionMs: undefined }]);

  // Button or input target is left alone so focused controls don't double-trigger
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", target: { tagName: "BUTTON" }, preventDefault: () => prevented++ });
  s.win.dispatchEvent({ type: "keydown", key: "[", code: "BracketLeft", target: s.doc.body, preventDefault: () => prevented++ });
  assert.equal(prevented, 3);
  assert.equal(s.ag.controlsSent.length, 1);

  barApi.destroy();
});

test("reduced motion, addButton, and destroy behave cleanly", () => {
  const s = setupEnv({ reducedMedia: false });
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  assert.equal(root.classList.contains("ag-cb-reduced"), false);

  s.ag.emit("settings", { reduced_motion: true, accent_color: "#22aaff" });
  assert.equal(root.classList.contains("ag-cb-reduced"), true);
  assert.equal(root.style.getPropertyValue("--ag-cb-accent"), "#22aaff");

  s.ag.emit("settings", { reduced_motion: false });
  assert.equal(root.classList.contains("ag-cb-reduced"), false);
  s.mq.setMatches(true);
  assert.equal(root.classList.contains("ag-cb-reduced"), true);

  let clicks = 0;
  const sep = findByClass(root, "ag-cb-sep");
  const extras = findByClass(root, "ag-cb-extras");
  assert.equal(sep.hidden, true);
  assert.equal(extras.hidden, true);

  const btn = barApi.addButton({
    id: "settings",
    label: "Quick settings",
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/></svg>',
    onClick: () => { clicks++; },
  });
  assert.equal(sep.hidden, true, "nothing playing: no progress, so nothing to separate");
  assert.equal(extras.hidden, false);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  assert.equal(sep.hidden, false);
  assert.equal(btn.dataset.cbId, "settings");
  assert.equal(btn.title, "Quick settings");
  assert.equal(btn.getAttribute("aria-label"), "Quick settings");
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.equal(clicks, 1);
  assert.equal(btn.getAttribute("aria-pressed"), null, "a plain button is no toggle");

  // a toggle (the Album screen's lyrics button): aria-pressed from the start
  const toggle = barApi.addButton({ id: "lyrics", label: "Show lyrics", icon: "L", pressed: false });
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.equal(barApi.addButton({ id: "x", pressed: true }).getAttribute("aria-pressed"), "true");

  barApi.destroy();
  assert.equal(s.doc.body.children.length, 0);
  assert.equal(s.win.totalListeners(), 0);
});

test("nothing playing: the bar still shows its settings and view buttons, without the transport", () => {
  assert.equal(isBarShown({ idle: false, hovering: false, dragging: false, hasControls: false, hasTrack: false }), false);
  assert.equal(isBarShown({ idle: false, hovering: false, dragging: false, hasControls: false, hasTrack: false, hasExtras: true }), true);
  assert.equal(isBarShown({ idle: true, hovering: false, dragging: false, hasControls: false, hasTrack: false, hasExtras: true }), false, "it still hides when idle");
  assert.equal(isBarShown({ idle: true, hasControls: false, hasTrack: false, hasExtras: true, hide: "never" }), true);

  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  assert.equal(root.classList.contains("ag-cb-visible"), false, "nothing to show yet");
  barApi.addButton({ id: "settings", label: "Settings", icon: "S" });
  assert.equal(root.classList.contains("ag-cb-visible"), true, "the gear is reachable with nothing playing");
  assert.equal(findByClass(root, "ag-cb-buttons").hidden, true);
  assert.equal(findByClass(root, "ag-cb-progress").hidden, true);
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), false, "hides with the cursor as usual");
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  assert.equal(findByClass(root, "ag-cb-progress").hidden, false);
  assert.equal(findByClass(root, "ag-cb-buttons").hidden, false);
  barApi.destroy();
});

test("the view's own seeks and the bar's share one pending position", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  assert.equal(barApi.seek(1000), false, "nothing playing: no seek");
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 200000 } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: true } });
  s.ag.setLivePos(20000);
  assert.equal(barApi.positionMs(), 20000);
  assert.equal(barApi.seek(30000), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 30000 });
  assert.equal(barApi.positionMs(), 30000, "a key press counts on from the seek just asked for");
  // the bar's drag to 2:00 replaces it: a key press then counts from there, not from 0:30
  const hit = findByClass(s.doc.body.children[0], "ag-cb-hit");
  hit.setRect({ left: 0, width: 200, top: 0, height: 10 });
  hit.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0, clientX: 120, preventDefault() {} });
  hit.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: 120 });
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 120000 });
  assert.equal(barApi.positionMs(), 120000);
  assert.equal(barApi.seek(barApi.positionMs() + 5000), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 125000 });
  // the drag's report arrives late, after the key press: it does not clear the newer seek, so the
  // next press counts on from 2:05 (not 2:05 again)
  const ctl = { play_pause: true, seek: true };
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 120000, controls: ctl });
  assert.equal(barApi.positionMs(), 125000);
  assert.equal(barApi.seek(barApi.positionMs() + 5000), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 130000 });
  assert.equal(barApi.seek(999999), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 200000 }, "clamped to the song");
  // a report with no position confirms nothing
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", controls: ctl });
  assert.equal(barApi.positionMs(), 200000);
  // the player reports the newest seek: the live position again
  s.ag.setLivePos(199000);
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 199500, controls: ctl });
  assert.equal(barApi.positionMs(), 199000);
  barApi.destroy();
});

test("confirmsSeek: only a report near the newest target counts", () => {
  const paused = { ms: 125000, at: 1000, playing: false };
  assert.equal(confirmsSeek(paused, { position_ms: 125000 }, 2000), true);
  assert.equal(confirmsSeek(paused, { position_ms: 126400 }, 2000), true, "within the tolerance");
  assert.equal(confirmsSeek(paused, { position_ms: 120000 }, 2000), false, "an older seek's report");
  assert.equal(confirmsSeek(paused, {}, 2000), false, "no position: nothing confirmed");
  assert.equal(confirmsSeek(null, { position_ms: 125000 }, 2000), false);
  // playing: the target moves on with the time since it was asked for (to when it was sampled)
  const playing = { ms: 125000, at: 1000, playing: true };
  assert.equal(confirmsSeek(playing, { position_ms: 129000, sampled_at_ms: 5000 }, 6000), true);
  assert.equal(confirmsSeek(playing, { position_ms: 125000, sampled_at_ms: 9000 }, 9000), false);
  assert.equal(confirmsSeek(playing, { position_ms: 130000 }, 6000), true, "no sample time: now");
});

test("confirmsSeek: a report nearer to an older unreported seek is that seek's", () => {
  // Codex's case: a drag to 0:01, then a seek to 0:00; the drag's late report (1000) is within the
  // tolerance of 0 but is the drag's
  const drag = { ms: 1000, at: 1000, playing: false };
  const key = { ms: 0, at: 1100, playing: false };
  assert.equal(confirmsSeek(key, { position_ms: 1000 }, 1200, 1500, [drag]), false);
  assert.equal(confirmsSeek(key, { position_ms: 0 }, 1200, 1500, [drag]), true);
  assert.equal(confirmsSeek(key, { position_ms: 400 }, 1200, 1500, [drag]), true, "nearer to the newest");
  // near the start with no older seek: confirmed as usual
  assert.equal(confirmsSeek(key, { position_ms: 300 }, 1200), true);
  // the same target asked for twice (clamped at the end): either report confirms it
  assert.equal(confirmsSeek({ ms: 200000, at: 5, playing: false }, { position_ms: 200000 }, 10, 1500, [{ ms: 200000, at: 1, playing: false }]), true);
});

test("a drag's late report near a newer seek to the start does not clear it", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const ctl = { play_pause: true, seek: true };
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 200000 } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl });
  s.ag.setLivePos(50000);
  const hit = findByClass(s.doc.body.children[0], "ag-cb-hit");
  hit.setRect({ left: 0, width: 200, top: 0, height: 10 });
  hit.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0, clientX: 1, preventDefault() {} });
  hit.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: 1 });
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 1000 });
  assert.equal(barApi.seek(barApi.positionMs() - 5000), true, "Left: to the start");
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 0 });
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 1000, controls: ctl });
  assert.equal(barApi.positionMs(), 0, "still the seek to the start");
  assert.equal(barApi.seek(barApi.positionMs() + 5000), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 5000 }, "Right counts from 0:00, not 0:01");
  // the reports of 0:00 and then 0:05 arrive: the last one clears it
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 0, controls: ctl });
  assert.equal(barApi.positionMs(), 5000);
  s.ag.setLivePos(5000);
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 5000, controls: ctl });
  s.ag.setLivePos(5200);
  assert.equal(barApi.positionMs(), 5200, "the live position again");
  barApi.destroy();
});

test("paused: the thumb moves when the track is resized", () => {
  const s = setupEnv();
  let roCallback = null;
  s.win.ResizeObserver = class { constructor(fn) { roCallback = fn; } observe() {} disconnect() {} };
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const ctl = { play_pause: true, seek: true };
  s.ag.setLivePos(60000);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl });
  const track = findByClass(root, "ag-cb-track");
  const thumb = findByClass(root, "ag-cb-thumb");
  track.setRect({ left: 0, width: 200, top: 0, height: 10 });
  roCallback([{ target: track }]);
  assert.equal(thumb.style.transform, "translate3d(100.0px,0,0)");
  track.setRect({ left: 0, width: 100, top: 0, height: 10 });
  roCallback([{ target: track }]);
  assert.equal(s.rafCallbacks.size, 0, "still no loop");
  assert.equal(thumb.style.transform, "translate3d(50.0px,0,0)");
  barApi.destroy();
});

test("paused: a seek the player never reports leaves the bar when it runs out", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const ctl = { play_pause: true, seek: true };
  s.ag.setLivePos(30000);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl });
  const elapsed = findByClass(root, "ag-cb-elapsed");
  assert.equal(elapsed.textContent, "0:30");
  assert.equal(barApi.seek(90000), true);
  assert.equal(elapsed.textContent, "1:30");
  t.mock.timers.tick(1000);
  assert.equal(elapsed.textContent, "1:30", "held a while");
  // replaced by a newer seek: its own full hold
  assert.equal(barApi.seek(100000), true);
  t.mock.timers.tick(1000);
  assert.equal(elapsed.textContent, "1:40");
  t.mock.timers.tick(700);
  assert.equal(s.rafCallbacks.size, 0, "no loop needed for it");
  assert.equal(elapsed.textContent, "0:30", "back to the live position, unreported");
  // a reported seek cancels its timer
  assert.equal(barApi.seek(60000), true);
  s.ag.setLivePos(60000);
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 60000, controls: ctl });
  barApi.destroy();
  t.mock.timers.tick(5000);
});

test("playing: a pause freezes a seek that is still waiting for the player", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 300000 });
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const ctl = { play_pause: true, seek: true };
  s.ag.setLivePos(30000);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: ctl });
  const elapsed = findByClass(root, "ag-cb-elapsed");
  assert.equal(barApi.seek(90000), true);
  assert.equal(barApi.positionMs(), 90000);
  t.mock.timers.tick(1000);
  assert.equal(barApi.positionMs(), 91000, "playing: the held seek counts on with the song");
  // the pause arrives with no reported position: the seek is still the player's to apply
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl });
  assert.equal(barApi.positionMs(), 91000, "frozen where the pause found it");
  assert.equal(elapsed.textContent, "1:31", "and the bar says so at once");
  t.mock.timers.tick(300);
  assert.equal(barApi.positionMs(), 91000, "a paused song does not move, held seek or not");
  assert.equal(elapsed.textContent, "1:31");
  // the player's report lands: the live position again
  s.ag.setLivePos(91100);
  s.ag.emit("playback", { track_id: "t1", playing: false, reason: "seek", position_ms: 91100, controls: ctl });
  assert.equal(barApi.positionMs(), 91100);
  barApi.destroy();
  t.mock.timers.tick(5000);
});

test("playing: a pause during a held seek restarts the wait, so the hold still leaves the bar", (t) => {
  // The pause moves the hold's clock (pendingSeek.at). A timer left from the original seek would
  // fire 550ms later, find the restarted hold still young, and never come back: with no frames drawn
  // while paused, the bar would show the unconfirmed position for good.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 300000 });
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const ctl = { play_pause: true, seek: true };
  s.ag.setLivePos(30000);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: ctl });
  const elapsed = findByClass(root, "ag-cb-elapsed");
  assert.equal(barApi.seek(90000), true);          // the seek's own wait runs out at +1550
  t.mock.timers.tick(1000);
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl }); // no report, just a pause
  assert.equal(barApi.positionMs(), 91000, "frozen where the pause found it");
  assert.equal(elapsed.textContent, "1:31");
  t.mock.timers.tick(600);                         // past the original wait, not past the new one
  assert.equal(barApi.positionMs(), 91000, "still held: the wait restarted with the pause");
  assert.equal(elapsed.textContent, "1:31");
  t.mock.timers.tick(1000);                        // past the pause's own wait (pause + 1550)
  assert.equal(barApi.positionMs(), 30000, "the hold ran out: the real position again");
  assert.equal(elapsed.textContent, "0:30", "and the bar redrew with no frames of its own");
  barApi.destroy();
  t.mock.timers.tick(5000);
});

test("playing: a resume lets a held seek count on again, and its wait still ends", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 400000 });
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const ctl = { play_pause: true, seek: true };
  s.ag.setLivePos(30000);
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: ctl });
  const elapsed = findByClass(root, "ag-cb-elapsed");
  assert.equal(barApi.seek(90000), true);
  t.mock.timers.tick(1000);
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: ctl });  // the pause: frozen at 1:31
  assert.equal(barApi.positionMs(), 91000);
  t.mock.timers.tick(300);
  assert.equal(barApi.positionMs(), 91000, "paused: it does not move");
  // resumed before the player confirmed the seek: the held position moves with the song again
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: ctl });
  assert.equal(barApi.positionMs(), 91000, "from where the pause froze it");
  t.mock.timers.tick(500);
  assert.equal(barApi.positionMs(), 91500, "resumed: the held seek advances again");
  assert.equal(elapsed.textContent, "1:31");
  t.mock.timers.tick(1700);                        // past the resume's own wait (resume + 1550)
  assert.equal(barApi.positionMs(), 30000, "unreported: the hold ran out at its end");
  barApi.destroy();
  t.mock.timers.tick(5000);
});

test("a player that can seek but reports no duration still takes key and lyric-line seeks", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  s.ag.emit("track", { track: { id: "t1", title: "A" } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: true } });
  assert.equal(barApi.seek(45000), true);
  assert.deepEqual(s.ag.controlsSent.at(-1), { action: "seek", positionMs: 45000 });
  // the drag still needs a duration (it is a fraction of the song)
  const hit = findByClass(s.doc.body.children[0], "ag-cb-hit");
  hit.setRect({ left: 0, width: 200, top: 0, height: 10 });
  let prevented = false;
  hit.dispatchEvent({ type: "pointerdown", pointerId: 1, button: 0, clientX: 120, preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  // without seek support, nothing
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: false } });
  assert.equal(barApi.seek(50000), false);
  barApi.destroy();
});

test("the bar publishes the room it takes, at the bottom or the top", () => {
  const s = setupEnv();
  s.win.innerWidth = 1000;
  s.win.innerHeight = 1000;
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  root.setRect({ left: 300, width: 400, top: 900, height: 60 });
  barApi.addButton({ id: "settings", label: "Settings", icon: "S" });
  const v = (k) => s.doc.documentElement.style.getPropertyValue(k);
  assert.equal(v("--ag-cb-h"), "60px");
  assert.equal(v("--ag-cb-space-bottom"), "112px", "4% of the window + the bar + a gap");
  assert.equal(v("--ag-cb-space-top"), "0px");
  s.ag.emit("settings", { controlbar_position: "top" });
  assert.equal(v("--ag-cb-space-bottom"), "0px");
  assert.equal(v("--ag-cb-space-top"), "112px");
  barApi.destroy();
});

test("keys on a control belong to it, not to the view's shortcuts", () => {
  const t = (tag, { role = null, inBar = false } = {}) => ({
    tagName: tag, getAttribute: (k) => (k === "role" ? role : null), closest: () => (inBar ? {} : null),
  });
  assert.equal(isEditableOrControlTarget(t("input")), true, "the volume slider");
  assert.equal(isEditableOrControlTarget(t("button")), true);
  assert.equal(isEditableOrControlTarget(t("div", { role: "slider" })), true, "the seek bar");
  assert.equal(isEditableOrControlTarget(t("div", { role: "menuitemradio" })), true);
  assert.equal(isEditableOrControlTarget(t("div", { inBar: true })), true, "anything in the bar or a pop-up");
  assert.equal(isEditableOrControlTarget(t("body")), false);
  assert.equal(isEditableOrControlTarget(null), false);
});

test("glass look: blurred translucent container, white play disc with accent glow", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../web/shared/controlbar.js", import.meta.url), "utf8");
  const tokens = await readFile(new URL("../web/shared/tokens.css", import.meta.url), "utf8");
  const values = new Map([...tokens.matchAll(/^\s*(--ag-[\w-]+):\s*([^;]+);/gm)]
    .map(([, name, value]) => [name, value]));
  const resolveTokens = (text) => text.replace(/var\((--ag-[\w-]+)\)/g, (ref, name) =>
    values.has(name) ? resolveTokens(values.get(name)) : ref);
  const rule = (sel) => {
    const m = src.match(new RegExp("(?:^|\n)" + sel.replace(/[.]/g, "\.") + " \{([^}]*)\}"));
    assert.ok(m, "rule " + sel);
    return resolveTokens(m[1]);
  };
  const bar = rule(".ag-cb");
  assert.match(bar, /backdrop-filter:\s*blur\(/);
  assert.match(bar, /background:\s*rgba\(/);
  const play = rule(".ag-cb-btn.ag-cb-play");
  assert.match(play, /background:\s*#fff(?:fff)?;/);
  assert.match(play, /--ag-cb-accent/);
  assert.match(rule(".ag-cb-btn.ag-cb-extra"), /background:\s*rgba\(255, 255, 255/);
  assert.match(rule(".ag-cb-fill"), /background:\s*#fff(?:fff)?;/);
});


// ---- shuffle, repeat, view switcher, volume and the bar's options ----

test("the view cycle is the backend's VIEWS order without off, with names from the shared list", async () => {
  const { readFile } = await import("node:fs/promises");
  const { VIEW_CYCLE, nextViewName, viewLabel } = await import("../web/shared/controlbar.js");
  const py = await readFile(new URL("../afterglow/protocol.py", import.meta.url), "utf8");
  const views = py.match(/^VIEWS = \(([^)]*)\)/m)[1].match(/"([a-z_]+)"/g).map((v) => v.slice(1, -1));
  assert.deepEqual(VIEW_CYCLE, views.filter((v) => v !== "off"));
  assert.equal(nextViewName("kinetic"), "bubbles");
  assert.equal(nextViewName("glass"), "notifications");
  assert.equal(nextViewName("notifications"), "liquid");
  assert.equal(nextViewName("liquid"), "map");
  assert.equal(nextViewName("map"), "eclipse");
  assert.equal(nextViewName("eclipse"), "vinyl");
  assert.equal(nextViewName("album_art"), "kinetic", "wraps around, skipping off");
  assert.equal(nextViewName("off"), "kinetic");
  assert.equal(nextViewName("nope"), "kinetic");
  assert.equal(nextViewName(null), "kinetic");
  assert.equal(viewLabel("bubbles"), "Bubbles");
  assert.equal(viewLabel("album_art"), "Album");
  assert.equal(viewLabel("mystery"), "mystery");
  for (const v of VIEW_CYCLE) assert.notEqual(viewLabel(v), v, `${v} has a display name`);
});

test("monitorIdFromSearch and monitorEntry", async () => {
  const { monitorIdFromSearch, monitorEntry } = await import("../web/shared/controlbar.js");
  assert.equal(monitorIdFromSearch("?monitor=AUS2489-401af5"), "AUS2489-401af5");
  assert.equal(monitorIdFromSearch("?demo=1&monitor=a%20b"), "a b");
  assert.equal(monitorIdFromSearch(""), null);
  assert.equal(monitorIdFromSearch("?monitor="), null);
  assert.equal(monitorIdFromSearch("?x=1"), null);
  assert.equal(monitorIdFromSearch(undefined), null);
  const monitors = { monitors: [{ id: "A", view: "neon" }, { id: "B", view: "glass" }] };
  assert.equal(monitorEntry(monitors, "B").view, "glass");
  assert.equal(monitorEntry(monitors, "C"), null);
  assert.equal(monitorEntry(monitors, null), null);
  assert.equal(monitorEntry(null, "A"), null);
});

test("shuffle, repeat and volume helpers", async () => {
  const { shuffleMeta, repeatMeta, volumeIcon, stepVolume } = await import("../web/shared/controlbar.js");
  assert.deepEqual(shuffleMeta(true), { on: true, label: "Shuffle on" });
  for (const off of [false, null, undefined, "yes"]) assert.equal(shuffleMeta(off).on, false);
  assert.deepEqual(repeatMeta("none"), { on: false, badge: "", label: "Repeat off" });
  assert.deepEqual(repeatMeta("list"), { on: true, badge: "", label: "Repeat all" });
  assert.deepEqual(repeatMeta("track"), { on: true, badge: "1", label: "Repeat one" });
  assert.equal(repeatMeta(null).on, false);
  assert.equal(volumeIcon(0), "volumeMute");
  assert.equal(volumeIcon(0.2), "volumeLow");
  assert.equal(volumeIcon(0.8), "volumeHigh");
  assert.equal(volumeIcon(null), "volumeHigh");
  assert.equal(stepVolume(0.5, 1), 0.55);
  assert.equal(stepVolume(0.52, -1), 0.5);
  assert.equal(stepVolume(1, 1), 1);
  assert.equal(stepVolume(0, -1), 0);
  assert.equal(stepVolume(null, 1), 0.55);
});

test("createVolumeSender sends about ten a second: the first at once, then the latest", async () => {
  const { createVolumeSender } = await import("../web/shared/controlbar.js");
  let t = 1000;
  const sent = [];
  const timers = [];
  const sender = createVolumeSender((v) => sent.push(v), {
    intervalMs: 100, now: () => t,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: (id) => { timers[id - 1] = null; },
  });
  sender.push(0.1);
  assert.deepEqual(sent, [0.1]);
  t += 20; sender.push(0.2);
  t += 20; sender.push(0.3);
  assert.deepEqual(sent, [0.1], "held back inside the interval");
  assert.equal(timers.length, 1, "one timer, not one per move");
  assert.equal(timers[0].ms, 80);
  t += 80; timers[0].fn();
  assert.deepEqual(sent, [0.1, 0.3], "the latest value goes out as the interval ends");
  t += 500; sender.push(0.4);
  assert.deepEqual(sent, [0.1, 0.3, 0.4]);
  t += 10; sender.push(0.5);
  sender.flush(0.6);
  assert.deepEqual(sent, [0.1, 0.3, 0.4, 0.6], "flush sends the final value now and drops the held one");
  assert.equal(timers.at(-1), null, "and cancels the timer");
  t += 10; sender.push(0.7); sender.cancel();
  assert.deepEqual(sent.length, 4);
});

test("isBarShown: hide modes", () => {
  const base = { hovering: false, dragging: false, hasControls: true, hasTrack: true };
  assert.equal(isBarShown({ ...base, idle: true, hide: "never" }), true);
  assert.equal(isBarShown({ ...base, idle: true, hide: "never", hasTrack: false }), false);
  assert.equal(isBarShown({ ...base, idle: true, hide: "normal" }), false);
  assert.equal(isBarShown({ ...base, idle: false }), true, "no hide given: normal");
  // fast and slow follow their own timer, not the cursor's
  assert.equal(isBarShown({ ...base, idle: true, hide: "slow", awake: true }), true);
  assert.equal(isBarShown({ ...base, idle: false, hide: "fast", awake: false }), false);
  assert.equal(isBarShown({ ...base, idle: true, hide: "fast", awake: null }), false);
  // a panel or pop-up open keeps it up
  assert.equal(isBarShown({ ...base, idle: true, hide: "fast", awake: false, holding: true }), true);
  assert.equal(isBarShown({ ...base, idle: true, hide: "fast", awake: false, hovering: true }), true);
});

function playingEnv(extraControls = {}, opts = {}) {
  const s = setupEnv();
  const timers = [];
  s.timers = timers;
  s.runTimers = () => { for (const t of timers.splice(0)) if (t.fn) t.fn(); };
  s.settingsSent = [];
  s.ag.setSettings = (patch) => { s.settingsSent.push(patch); return true; };
  s.ag.monitors = { all_enabled: true, monitors: [{ id: "MON-A", view: "neon", enabled: true }, { id: "MON-B", view: "album_art", enabled: true }] };
  const bar = mountControlBar(s.ag, {
    document: s.doc, window: s.win, monitorId: "MON-A",
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    ...opts,
  });
  s.bar = bar;
  s.root = s.doc.body.children[0];
  s.ag.emit("track", { track: { id: "t1", duration_ms: 100000, color: "#44ccff" } });
  s.ag.emit("playback", {
    track_id: "t1", playing: true, shuffle: false, repeat: "none", volume: 0.3,
    controls: { previous: true, play_pause: true, next: true, seek: true, shuffle: true, repeat: true, volume: true, ...extraControls },
  });
  return s;
}

test("shuffle and repeat buttons show the player's state and send their action", () => {
  const s = playingEnv();
  const shuffle = findByClass(s.root, "ag-cb-shuffle");
  const repeat = findByClass(s.root, "ag-cb-repeat");
  const badge = findByClass(repeat, "ag-cb-badge");
  assert.equal(shuffle.hidden, false);
  assert.equal(repeat.hidden, false);
  assert.equal(shuffle.classList.contains("ag-cb-on"), false);
  assert.equal(shuffle.getAttribute("aria-pressed"), "false");
  assert.equal(repeat.title, "Repeat off");
  assert.equal(badge.hidden, true);

  s.ag.emit("playback", { ...s.ag.playback, shuffle: true, repeat: "list" });
  assert.equal(shuffle.classList.contains("ag-cb-on"), true);
  assert.equal(shuffle.getAttribute("aria-pressed"), "true");
  assert.equal(repeat.classList.contains("ag-cb-on"), true);
  assert.equal(repeat.title, "Repeat all");
  assert.equal(badge.hidden, true);

  s.ag.emit("playback", { ...s.ag.playback, repeat: "track" });
  assert.equal(repeat.title, "Repeat one");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "1");

  shuffle.parentNode.dispatchEvent({ type: "click", detail: 1, target: shuffle });
  repeat.parentNode.dispatchEvent({ type: "click", detail: 0, target: repeat });
  assert.deepEqual(s.ag.controlsSent.map((c) => c.action), ["shuffle", "repeat"]);
  s.bar.destroy();
});

test("shuffle and repeat are hidden when the player reports them unsupported", () => {
  const s = playingEnv({ shuffle: false, repeat: false });
  assert.equal(findByClass(s.root, "ag-cb-shuffle").hidden, true);
  assert.equal(findByClass(s.root, "ag-cb-repeat").hidden, true);
  assert.equal(findByClass(s.root, "ag-cb-play").hidden, false);
  // a click that gets through anyway sends nothing
  findByClass(s.root, "ag-cb-shuffle").parentNode.dispatchEvent({ type: "click", detail: 1, target: findByClass(s.root, "ag-cb-shuffle") });
  assert.deepEqual(s.ag.controlsSent, []);
  // an older backend with no such fields at all
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true } });
  assert.equal(findByClass(s.root, "ag-cb-shuffle").hidden, true);
  assert.equal(findByClass(s.root, "ag-cb-vol").parentNode.hidden, true);
  s.bar.destroy();
});

test("the view button goes to the next view on its own monitor only", () => {
  const s = playingEnv();
  const btn = findByClass(s.root, "ag-cb-view");
  assert.equal(btn.parentNode.hidden, false);
  assert.equal(btn.title, "Next look: Cascade (right-click for all looks)");
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.deepEqual(s.settingsSent, [{ monitors: { "MON-A": { view: "cascade" } } }]);
  // the other monitor is on the last view: the cycle wraps to the first, off is skipped
  s.bar.destroy();
  const t = playingEnv({}, { monitorId: "MON-B" });
  findByClass(t.root, "ag-cb-view").dispatchEvent({ type: "click", detail: 1 });
  assert.deepEqual(t.settingsSent, [{ monitors: { "MON-B": { view: "kinetic" } } }]);
  t.bar.destroy();
});

test("the view button is hidden when the window cannot tell its monitor", () => {
  const none = playingEnv({}, { monitorId: null });
  assert.equal(findByClass(none.root, "ag-cb-view").parentNode.hidden, true);
  none.bar.destroy();
  const unknown = playingEnv({}, { monitorId: "NOT-THERE" });
  assert.equal(findByClass(unknown.root, "ag-cb-view").parentNode.hidden, true);
  unknown.bar.destroy();
  // the address says which monitor, as the desktop app does
  const s = setupEnv();
  s.win.location.search = "?monitor=MON-B";
  s.ag.setSettings = () => true;
  s.ag.monitors = { monitors: [{ id: "MON-B", view: "lens" }] };
  const bar = mountControlBar(s.ag, { document: s.doc, window: s.win });
  assert.equal(findByClass(s.doc.body.children[0], "ag-cb-view").parentNode.hidden, false);
  bar.destroy();
});

test("the view menu: right-click or long press lists every view, the current one ticked", () => {
  const s = playingEnv();
  const btn = findByClass(s.root, "ag-cb-view");
  const menu = findByClass(s.root, "ag-cb-menu");
  assert.equal(menu.hidden, true);
  let prevented = 0;
  btn.dispatchEvent({ type: "contextmenu", preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(menu.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  assert.equal(menu.dataset.afterglowEsc, "open", "Esc closes the menu, not full screen");
  const items = menu.children;
  assert.deepEqual(items.map((i) => i.dataset.view), ["kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass", "notifications", "liquid", "map", "eclipse", "vinyl", "album_art"]);
  assert.deepEqual(items.map((i) => i.getAttribute("aria-checked")), items.map((i) => String(i.dataset.view === "neon")));
  assert.equal(items.find((i) => i.dataset.view === "neon").children[0].textContent, "✓");
  assert.equal(items.find((i) => i.dataset.view === "aura").children[1].textContent, "Aura");
  // Esc closes it
  let stopped = 0;
  s.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() { stopped++; }, target: items[0] });
  assert.equal(menu.hidden, true);
  assert.equal(stopped, 1);
  assert.equal(menu.dataset.afterglowEsc, undefined);
  // open again and jump to a view
  btn.dispatchEvent({ type: "contextmenu", preventDefault() {} });
  menu.children.find((i) => i.dataset.view === "glass").dispatchEvent({ type: "click" });
  assert.deepEqual(s.settingsSent, [{ monitors: { "MON-A": { view: "glass" } } }]);
  assert.equal(menu.hidden, true);
  // choosing the view already on screen changes nothing
  btn.dispatchEvent({ type: "contextmenu", preventDefault() {} });
  menu.children.find((i) => i.dataset.view === "neon").dispatchEvent({ type: "click" });
  assert.equal(s.settingsSent.length, 1);
  s.bar.destroy();
});

test("a long press on the view button opens the menu and does not also switch", () => {
  const s = playingEnv();
  const btn = findByClass(s.root, "ag-cb-view");
  const menu = findByClass(s.root, "ag-cb-menu");
  btn.dispatchEvent({ type: "pointerdown", button: 0 });
  const press = s.timers.find((t) => t.fn && t.ms === 500);
  assert.ok(press, "a 500 ms timer");
  press.fn();
  assert.equal(menu.hidden, false);
  btn.dispatchEvent({ type: "pointerup" });
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.deepEqual(s.settingsSent, []);
  // a short press is an ordinary click
  s.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {}, target: menu });
  btn.dispatchEvent({ type: "pointerdown", button: 0 });
  btn.dispatchEvent({ type: "pointerup" });
  assert.ok(!s.timers.some((t) => t.fn && t.ms === 500 && t !== press), "the press timer is cancelled");
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.equal(s.settingsSent.length, 1);
  s.bar.destroy();
});

test("the volume speaker shows only when the player supports it, and follows playback.volume", () => {
  const s = playingEnv();
  const btn = findByClass(s.root, "ag-cb-vol");
  const input = findByClass(s.root, "ag-cb-volrange");
  assert.equal(btn.parentNode.hidden, false);
  assert.equal(input.value, "30");
  assert.equal(btn.title, "Volume 30%");
  assert.match(btn.innerHTML, /M15\.5 9\.5a3\.5/, "low speaker");
  s.ag.emit("playback", { ...s.ag.playback, volume: 0 });
  assert.equal(input.value, "0");
  assert.match(btn.innerHTML, /m16 9\.5 5 5/, "muted speaker");
  s.ag.emit("playback", { ...s.ag.playback, volume: 0.9 });
  assert.equal(input.value, "90");
  // not supported, or an older backend: no speaker
  s.ag.emit("playback", { ...s.ag.playback, controls: { ...s.ag.playback.controls, volume: false } });
  assert.equal(btn.parentNode.hidden, true);
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, volume: true } });
  assert.equal(btn.parentNode.hidden, false, "supported but unknown (no volume yet): still usable");
  s.bar.destroy();
});

test("the volume slider sends throttled levels, the wheel steps it, and the echo does not fight a drag", () => {
  const s = playingEnv();
  const btn = findByClass(s.root, "ag-cb-vol");
  const pop = findByClass(s.root, "ag-cb-volpop");
  const input = findByClass(s.root, "ag-cb-volrange");
  assert.equal(pop.hidden, true);
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.equal(pop.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  const volumes = () => s.ag.controlsSent.filter((c) => c.action === "volume").map((c) => c.positionMs);

  input.dispatchEvent({ type: "pointerdown" });
  input.value = "40"; input.dispatchEvent({ type: "input" });
  input.value = "45"; input.dispatchEvent({ type: "input" });
  input.value = "50"; input.dispatchEvent({ type: "input" });
  assert.deepEqual(volumes(), [0.4], "the first goes out at once, the rest wait for the interval");
  // while dragging, the player's old value does not move the slider
  s.ag.emit("playback", { ...s.ag.playback, volume: 0.3 });
  assert.equal(input.value, "50");
  s.runTimers();
  assert.deepEqual(volumes(), [0.4, 0.5]);
  // release: the final value is sent
  input.value = "55"; input.dispatchEvent({ type: "input" });
  s.win.dispatchEvent({ type: "pointerup" });
  assert.equal(volumes().at(-1), 0.55);
  // soon after the release the echo is still ignored; later it is taken
  s.ag.emit("playback", { ...s.ag.playback, volume: 0.3 });
  assert.equal(input.value, "55");

  // the wheel over the speaker: a step per notch, never past the ends
  const before = volumes().length;
  let prevented = 0;
  const wheel = (deltaY) => btn.parentNode.dispatchEvent({ type: "wheel", deltaY, preventDefault() { prevented++; }, stopPropagation() {} });
  wheel(-120);
  assert.equal(input.value, "60");
  wheel(120); wheel(120);
  assert.equal(input.value, "50");
  assert.equal(prevented, 3);
  s.runTimers();
  assert.ok(volumes().length > before);
  assert.equal(volumes().at(-1), 0.5, "the latest level is what the player ends up with");
  for (let i = 0; i < 30; i++) wheel(120);
  assert.equal(input.value, "0");
  s.bar.destroy();
  assert.equal(s.win.totalListeners(), 0);
});

test("the volume slider closes on Escape and keeps the bar up while open", () => {
  const s = playingEnv();
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), false);
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  const btn = findByClass(s.root, "ag-cb-vol");
  const pop = findByClass(s.root, "ag-cb-volpop");
  btn.dispatchEvent({ type: "click", detail: 1 });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "an open pop-up holds the bar");
  s.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {}, target: pop });
  assert.equal(pop.hidden, true);
  assert.equal(s.root.classList.contains("ag-cb-visible"), false);
  s.bar.destroy();
});

test("bar options: position, size and how long it stays", () => {
  const s = playingEnv();
  const { root } = s;
  assert.equal(root.classList.contains("ag-cb-top"), false);
  assert.equal(root.classList.contains("ag-cb-compact"), false);
  s.ag.emit("settings", { controlbar_position: "top", controlbar_size: "compact" });
  assert.equal(root.classList.contains("ag-cb-top"), true);
  assert.equal(root.classList.contains("ag-cb-compact"), true);
  s.ag.emit("settings", { controlbar_position: "sideways", controlbar_size: "big" });
  assert.equal(root.classList.contains("ag-cb-top"), false, "an unknown value is the default");
  assert.equal(root.classList.contains("ag-cb-compact"), false);

  // never: always up, even when the cursor is idle
  s.ag.emit("settings", { controlbar_hide: "never" });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);

  // fast: its own 1.5 s timer; the cursor's idle does not hide it first
  s.ag.emit("settings", { controlbar_hide: "fast" });
  assert.ok(s.timers.some((t) => t.fn && t.ms === 1500));
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  s.timers.find((t) => t.fn && t.ms === 1500).fn();
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  // moving the mouse brings it back for another 1.5 s
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), true, "fast ignores the cursor's idle");

  // slow: 6 s
  s.ag.emit("settings", { controlbar_hide: "slow" });
  const slow = s.timers.filter((t) => t.fn && t.ms === 6000);
  assert.equal(slow.length, 1, "the old timer was cancelled");
  slow[0].fn();
  assert.equal(root.classList.contains("ag-cb-visible"), false);

  // back to normal: the cursor decides again
  s.ag.emit("settings", { controlbar_hide: "normal" });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(root.classList.contains("ag-cb-visible"), false);
  s.bar.destroy();
  assert.equal(s.win.totalListeners(), 0);
});

test("barTopPx puts the top bar under the view's own top elements, never over the lyrics", async () => {
  const { barTopPx } = await import("../web/shared/controlbar.js");
  const bar = { left: 455, right: 1145 };
  assert.equal(barTopPx(900, bar, []), 36, "4% down with nothing in the way");
  assert.equal(barTopPx(900, bar, undefined), 36);
  const header = { left: 640, right: 960, top: 60, bottom: 142 };
  assert.equal(barTopPx(900, bar, [header], 8), 150, "just under a header the bar would cover");
  assert.equal(barTopPx(900, bar, [{ ...header, left: 40, right: 300 }]), 36, "a card at the side is no obstacle");
  assert.equal(barTopPx(900, bar, [{ left: 600, right: 900, top: 700, bottom: 800 }]), 36, "nor is something low on the screen");
  assert.equal(barTopPx(900, bar, [{ left: 600, right: 900, top: 0, bottom: 0 }]), 36, "nor a hidden one");
  assert.equal(barTopPx(900, bar, [header, { left: 600, right: 900, top: 100, bottom: 190 }], 8), 198, "the lowest one counts");
  assert.equal(barTopPx(900, bar, [{ left: 600, right: 900, top: 100, bottom: 700 }]), 300, "at most a third of the way down");
  // a view that lifts the cap (the Album screen's song card, 990x1000): just under the card
  const card = { left: 300, right: 700, top: 40, bottom: 350 };
  const wide = { left: 255, right: 735, height: 64 };
  assert.equal(barTopPx(1000, wide, [card], 8), 333, "capped: a third of the screen, over the card");
  assert.equal(barTopPx(1000, wide, [card], 8, false), 358, "uncapped: under the card");
  assert.equal(barTopPx(1000, wide, [{ ...card, bottom: 990 }], 8, false), 896, "still all on screen");
});

test("refresh: a view that hides its own button lets the bar look again", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const btn = barApi.addButton({ id: "lyrics", label: "Lyrics", icon: "L" });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  btn.hidden = true;
  barApi.refresh();
  assert.equal(root.classList.contains("ag-cb-visible"), false, "nothing left to show");
  assert.equal(findByClass(root, "ag-cb-extras").hidden, true);
  btn.hidden = false;
  barApi.refresh();
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  barApi.destroy();
});

test("the progress loop runs only while the progress shows and the song plays", () => {
  const s = setupEnv();
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  // nothing playing, the bar up for its settings button alone: no per-frame work
  barApi.addButton({ id: "settings", label: "Settings", icon: "S" });
  assert.equal(root.classList.contains("ag-cb-visible"), true);
  assert.equal(s.rafCallbacks.size, 0, "idle bar: no loop");
  // a paused song: drawn once, no loop
  s.ag.emit("track", { track: { id: "t1", title: "A", duration_ms: 120000 } });
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: true } });
  assert.equal(s.rafCallbacks.size, 0, "paused: no loop");
  // playing: the loop runs
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  assert.equal(s.rafCallbacks.size, 1);
  s.stepRaf();
  assert.equal(s.rafCallbacks.size, 1);
  // paused again: the next frame ends it
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: true } });
  s.stepRaf();
  assert.equal(s.rafCallbacks.size, 0);
  // the song ends while playing: the progress hides and the loop stops
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  s.stepRaf();
  s.ag.emit("track", { track: null });
  s.stepRaf();
  assert.equal(s.rafCallbacks.size, 0, "song gone, settings button still up: no loop");
  barApi.destroy();
});

test("the progress line is redrawn only when it moves half a device pixel", () => {
  const s = setupEnv({ dpr: 2 });
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const trackEl = findByClass(root, "ag-cb-track");
  const fillEl = findByClass(root, "ag-cb-fill");
  const thumbEl = findByClass(root, "ag-cb-thumb");
  // a 400 CSS px bar on a 2x screen: half a device pixel is 0.25 px
  trackEl.setRect({ left: 0, width: 400, top: 0, height: 4 });
  s.win.dispatchEvent({ type: "resize" });
  s.ag.setLivePos(0);
  s.ag.emit("track", { track: { id: "t1", duration_ms: 180000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  assert.equal(thumbEl.style.transform, "translate3d(0.0px,0,0)", "a 3 minute song starts at the left");

  const fillWrites = countStyleWrites(fillEl);
  const thumbWrites = countStyleWrites(thumbEl);
  // 2 s of a 3 minute song: 0.037 px a frame, so about one write every 7 frames, not one a frame
  for (let i = 0; i < 120; i++) {
    s.ag.setLivePos(i * (1000 / 60));
    s.stepRaf(1000 + i * (1000 / 60));
    const want = (i * (1000 / 60) / 180000) * 400;
    const drawn = thumbOffset(thumbEl);
    assert.ok(Number.isFinite(drawn), "the thumb has been drawn");
    // half a device pixel of allowed lag, plus the 0.1 px the transform string itself rounds to
    assert.ok(Math.abs(drawn - want) < 0.3, `draws ${drawn} for ${want}: within half a device pixel`);
  }
  assert.ok(fillWrites.count >= 4, `the fill still follows the song (${fillWrites.count} writes)`);
  assert.ok(fillWrites.count <= 24, `the fill is not rewritten every frame (${fillWrites.count} writes in 2 s)`);
  assert.ok(thumbWrites.count <= 24, `the thumb is not rewritten every frame (${thumbWrites.count} writes in 2 s)`);
  barApi.destroy();
});

test("the progress loop follows the page's frame cap: 30 redraws a second at Balanced", () => {
  // a 20 s song on a 400 px bar: 0.33 px a frame, so every frame would move the line far enough
  const run = () => {
    const s = setupEnv({ dpr: 2 });
    const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
    const root = s.doc.body.children[0];
    findByClass(root, "ag-cb-track").setRect({ left: 0, width: 400, top: 0, height: 4 });
    s.win.dispatchEvent({ type: "resize" });
    s.ag.emit("track", { track: { id: "t1", duration_ms: 20000 } });
    s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
    const thumbWrites = countStyleWrites(findByClass(root, "ag-cb-thumb"));
    for (let i = 0; i < 120; i++) {
      s.ag.setLivePos(i * (1000 / 60));
      s.stepRaf(1000 + i * (1000 / 60));
    }
    const count = thumbWrites.count;
    barApi.destroy();
    return count;
  };
  try {
    setRenderQuality("full");     // what a view's followQuality() sets from the Quality setting
    const full = run();
    setRenderQuality("balanced"); // 30 fps for the whole page (shared/framecap.js)
    const balanced = run();
    assert.ok(full >= 110, `Full redraws nearly every frame (${full} in 2 s)`);
    assert.ok(balanced <= 62, `Balanced stays at 30 a second (${balanced} in 2 s)`);
    assert.ok(balanced >= 55, `Balanced still follows the song (${balanced} in 2 s)`);
  } finally {
    setRenderQuality("full");
  }
});

test("dragging the thumb writes every pointer move, however small the step", () => {
  const s = setupEnv({ dpr: 2 });
  const barApi = mountControlBar(s.ag, { document: s.doc, window: s.win });
  const root = s.doc.body.children[0];
  const trackEl = findByClass(root, "ag-cb-track");
  const hitEl = findByClass(root, "ag-cb-hit");
  const elapsedEl = findByClass(root, "ag-cb-elapsed");
  const thumbEl = findByClass(root, "ag-cb-thumb");
  trackEl.setRect({ left: 0, width: 400, top: 0, height: 4 });
  s.win.dispatchEvent({ type: "resize" });
  s.ag.emit("track", { track: { id: "t1", duration_ms: 180000 } });
  s.ag.emit("playback", { track_id: "t1", playing: true, controls: { play_pause: true, seek: true } });
  s.stepRaf();

  const thumbWrites = countStyleWrites(thumbEl);
  hitEl.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 1, clientX: 100, preventDefault: () => {} });
  assert.equal(thumbEl.style.transform, "translate3d(100.0px,0,0)");
  assert.equal(elapsedEl.textContent, "0:45");
  // 0.1 CSS px is a fifth of a device pixel: a drag still lands it at once
  hitEl.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: 100.1 });
  assert.equal(thumbEl.style.transform, "translate3d(100.1px,0,0)");
  assert.equal(thumbWrites.count, 2, "the drag wrote both moves");

  // the loop keeps running while the drag holds, even with the song paused
  s.ag.emit("playback", { track_id: "t1", playing: false, controls: { play_pause: true, seek: true } });
  s.stepRaf();
  assert.equal(s.rafCallbacks.size, 1, "still drawing while the thumb is held");
  hitEl.dispatchEvent({ type: "pointerup", pointerId: 1, clientX: 100.1 });
  assert.deepEqual(s.ag.controlsSent, [{ action: "seek", positionMs: 45045 }]);
  s.stepRaf();
  assert.equal(s.rafCallbacks.size, 0, "released and paused: the loop stops");
  barApi.destroy();
});

test("every view with a top card tells the bar where it is", async () => {
  const { readFile } = await import("node:fs/promises");
  const want = { aura: "#card", bubbles: "#head", cascade: "#title-card", constellation: ".cs-plate", kinetic: ".kc", lens: "#song", neon: ".nc", ribbon: ".rc" };
  for (const [view, sel] of Object.entries(want)) {
    const src = await readFile(new URL(`../web/views/${view}/${view}.js`, import.meta.url), "utf8");
    assert.ok(src.includes(`avoidTop: ["${sel}"]`), `${view} passes ${sel}`);
  }
});

test("compact drops the time text, top flips the pop-ups, and the defaults stay as before", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = (await readFile(new URL("../web/shared/controlbar.js", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(src, /\.ag-cb\.ag-cb-compact \.ag-cb-time \{ display: none; \}/);
  assert.match(src, /\.ag-cb\.ag-cb-top \.ag-cb-pop \{ bottom: auto;/);
  assert.match(src, /\.ag-cb\.ag-cb-top \{\n  bottom: auto;\n  top: var\(--ag-cb-top, 4vh\);/);
  // the bar's own rule is unchanged: bottom 4vh, centred
  assert.match(src, /\.ag-cb \{[^}]*left: 50%;\n  bottom: 4vh;/);
});

test("a hidden player bar is visibility: hidden, so its backdrop blur costs nothing", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../web/shared/controlbar.js", import.meta.url), "utf8");
  const css = src.match(/const CSS = `([\s\S]*?)`;/)[1];
  const base = css.match(/\n\.ag-cb \{[^}]*\}/)[0];
  assert.match(base, /visibility: hidden;/);
  assert.match(base, /transition:[^;]*visibility 200ms/);
  assert.match(css, /\.ag-cb\.ag-cb-visible \{[^}]*visibility: visible;/);
  // every fade of the bar carries visibility, so no fade is cut short — but the keyboard's reveal,
  // which must switch visibility in the same task as the key press (its own test follows)
  const fades = [...css.matchAll(/(?:^|\n)([^\n{}][^{}\n]*)\{([^}]*transition: opacity 200ms ease[^}]*)\}/g)];
  assert.ok(fades.length >= 3, `the bar's own fade rules (${fades.length})`);
  for (const [, selector, body] of fades) {
    const sel = selector.trim();
    if (sel.includes("ag-cb-keyboard")) continue;
    assert.match(body, /visibility 200ms/, `${sel} keeps visibility through the fade`);
  }
});

test("the keyboard's reveal reaches the bar at once: visibility does not fade for it", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../web/shared/controlbar.js", import.meta.url), "utf8");
  const css = src.match(/const CSS = `([\s\S]*?)`;/)[1];
  const rule = (sel) => {
    const m = css.match(new RegExp("(?:^|\\n)" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}"));
    assert.ok(m, "rule " + sel);
    return m[1];
  };
  // A visibility transition still reads hidden at its start, and the browser picks the next focus
  // target in the same task as the key: the keyboard's reveal leaves visibility out, and fades only
  // the opacity (the top bar keeps its slide).
  for (const sel of [".ag-cb.ag-cb-visible.ag-cb-keyboard", ".ag-cb.ag-cb-top.ag-cb-visible.ag-cb-keyboard"]) {
    const body = rule(sel);
    assert.doesNotMatch(body, /visibility/, sel + " switches visibility at once");
    assert.match(body, /transition: opacity 200ms ease/);
  }
  assert.match(rule(".ag-cb.ag-cb-top.ag-cb-visible.ag-cb-keyboard"), /top 200ms/);
});

// ---- keyboard access to the player bar (AG04, AG05) ----

test("a keyboard-only start reaches the hidden player bar with Tab and keeps it while focused", () => {
  const s = playingEnv();
  // the mouse has gone idle: the bar is away, and it is visibility: hidden, so Tab can't land in it
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.root.getAttribute("aria-hidden"), "true");

  // the first Tab brings it up, before the browser picks the next focus target
  let prevented = 0;
  s.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: s.doc.body, preventDefault() { prevented++; } });
  assert.equal(prevented, 0, "Tab still moves focus: the bar only makes itself reachable");
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "Tab shows the bar");
  assert.equal(s.root.getAttribute("aria-hidden"), null);

  // the cursor's idle timer does not take it away again: the keyboard is using it
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true);

  // focus arrives on the play button: the bar stays up while the keyboard is inside it
  const playBtn = findByClass(s.root, "ag-cb-play");
  s.root.dispatchEvent({ type: "focusin", target: playBtn });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true);

  // Space keeps working: one toggle from the page, and none on top of it from a focused bar button
  const sent = s.ag.controlsSent.length;
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", target: s.doc.body, preventDefault() {} });
  assert.deepEqual(s.ag.controlsSent.slice(sent), [{ action: "play_pause", positionMs: undefined }]);
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", target: playBtn, preventDefault() {} });
  assert.equal(s.ag.controlsSent.length, sent + 1, "the button's own Space is the button's");

  // Tab onwards, out of the bar: back to the mouse's rules, so the bar goes with the idle cursor
  s.root.dispatchEvent({ type: "focusout", target: playBtn, relatedTarget: null });
  assert.equal(s.root.classList.contains("ag-cb-visible"), false);

  // a Tab reveal ends as soon as the mouse moves again
  s.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: s.doc.body });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true);
  s.win.dispatchEvent({ type: "mousemove" });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "the mouse is driving now");
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), false, "it hides with the idle cursor again");

  // a focus that moves inside the bar is not a way out of it
  s.ag.emit("track", { track: { id: "t2", duration_ms: 100000 } });
  s.ag.emit("playback", { track_id: "t2", playing: true, controls: { previous: true, play_pause: true, next: true, seek: true } });
  const nextBtn = findByClass(s.root, "ag-cb-next");
  s.root.dispatchEvent({ type: "focusin", target: playBtn });
  s.root.dispatchEvent({ type: "focusout", target: playBtn, relatedTarget: nextBtn });
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "Tab between two bar buttons keeps the bar up");

  s.bar.destroy();
  assert.equal(s.win.totalListeners(), 0);
});

test("the progress control is a keyboard seek slider with its values announced", () => {
  const s = playingEnv();
  const hit = findByClass(s.root, "ag-cb-hit");
  assert.equal(hit.getAttribute("role"), "slider", "a seek control, not a plain progress bar");
  assert.equal(hit.getAttribute("tabindex"), "0", "reachable with Tab");
  assert.equal(hit.getAttribute("aria-valuemin"), "0");
  assert.equal(hit.getAttribute("aria-valuemax"), "100", "3:45 later: the song's whole length");

  s.ag.setLivePos(83000);
  s.ag.emit("playback", { ...s.ag.playback, playing: false });
  assert.equal(hit.getAttribute("aria-valuenow"), "83");
  assert.equal(hit.getAttribute("aria-valuetext"), "1:23 of 1:40");

  const seekTo = () => s.ag.controlsSent.filter((c) => c.action === "seek").at(-1)?.positionMs;
  const press = (key) => {
    let prevented = 0;
    hit.dispatchEvent({ type: "keydown", key, preventDefault() { prevented++; } });
    return prevented;
  };

  assert.equal(press("ArrowRight"), 1);
  assert.equal(seekTo(), 88000, "5 s on, the views' own step");
  assert.equal(hit.getAttribute("aria-valuetext"), "1:28 of 1:40", "the announcement follows at once");
  assert.equal(press("ArrowLeft"), 1);
  assert.equal(seekTo(), 83000);
  assert.equal(press("ArrowDown"), 1);
  assert.equal(seekTo(), 78000);
  assert.equal(press("ArrowUp"), 1);
  assert.equal(seekTo(), 83000);
  assert.equal(press("PageUp"), 1);
  assert.equal(seekTo(), 100000, "30 s on, clamped to the end");
  assert.equal(press("PageDown"), 1);
  assert.equal(seekTo(), 70000);
  assert.equal(press("Home"), 1);
  assert.equal(seekTo(), 0);
  assert.equal(press("End"), 1);
  assert.equal(seekTo(), 100000);

  // a key the slider does not use is left to the view
  assert.equal(press("ArrowUp"), 1, "still a seek key");
  assert.equal(press("b"), 0);
  assert.equal(press("Escape"), 0);
  let ctrl = 0;
  hit.dispatchEvent({ type: "keydown", key: "ArrowRight", ctrlKey: true, preventDefault() { ctrl++; } });
  assert.equal(ctrl, 0, "a modifier combination is not the slider's");

  // Space still plays and pauses from the slider itself
  const sentBefore = s.ag.controlsSent.length;
  assert.equal(press(" "), 1);
  assert.deepEqual(s.ag.controlsSent.slice(sentBefore), [{ action: "play_pause", positionMs: undefined }]);
  hit.dispatchEvent({ type: "keydown", key: " ", repeat: true, preventDefault() {} });
  assert.equal(s.ag.controlsSent.length, sentBefore + 1, "a held Space toggles once");

  // a player that cannot seek: a plain progress bar, no stop in the tab order, no keys
  s.ag.emit("playback", { ...s.ag.playback, controls: { ...s.ag.playback.controls, seek: false } });
  assert.equal(hit.getAttribute("role"), "progressbar");
  assert.equal(hit.getAttribute("tabindex"), null);
  const before = s.ag.controlsSent.length;
  assert.equal(press("ArrowRight"), 0);
  assert.equal(s.ag.controlsSent.length, before);

  s.bar.destroy();
});

test("the seek slider draws a keyboard focus ring and shows the thumb while focused", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../web/shared/controlbar.js", import.meta.url), "utf8");
  const rule = (sel) => {
    const m = src.match(new RegExp("(?:^|\\n)" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}"));
    assert.ok(m, "rule " + sel);
    return m[1];
  };
  const focus = rule(".ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible");
  assert.match(focus, /outline: 2px solid var\(--ag-cb-accent\)/, "a visible ring over the lyrics");
  assert.match(focus, /outline-offset: 2px/);
  assert.doesNotMatch(focus, /outline:\s*none/, "the ring is not suppressed");
  const thumb = rule(".ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible .ag-cb-thumb");
  assert.match(thumb, /opacity: 1/, "the thumb marks where the keyboard is");
});


// ---- the keyboard's way in, Space on the corner buttons, and the progress values (AG04, AG24, AG05) ----

test("Tab's reveal is marked as the keyboard's, and the mouse takes the mark off again", () => {
  const s = playingEnv();
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: true } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), false);
  assert.equal(s.root.classList.contains("ag-cb-keyboard"), false);

  s.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: s.doc.body });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "the Tab press brings the bar up");
  assert.equal(s.root.classList.contains("ag-cb-keyboard"), true, "and marks it as the keyboard's reveal");

  // the mouse takes over: the bar is the mouse's again, with the ordinary fade
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  s.win.dispatchEvent({ type: "mousemove" });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true);
  assert.equal(s.root.classList.contains("ag-cb-keyboard"), false);

  // nothing to show (no track, no buttons of its own): the mark does not stay on the bar
  const empty = setupEnv();
  const emptyBar = mountControlBar(empty.ag, { document: empty.doc, window: empty.win });
  const emptyRoot = empty.doc.body.children[0];
  empty.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: empty.doc.body });
  assert.equal(emptyRoot.classList.contains("ag-cb-visible"), false);
  assert.equal(emptyRoot.classList.contains("ag-cb-keyboard"), false);
  emptyBar.destroy();

  s.bar.destroy();
  assert.equal(s.win.totalListeners(), 0);
});

test("needsKeyboardReveal: Tab needs the bar fully on screen, not just shown", () => {
  assert.equal(needsKeyboardReveal({ visible: false }), true, "a hidden bar is the keyboard's to reveal");
  assert.equal(needsKeyboardReveal({ visible: true }), false, "a shown bar with nothing to read: no mark");
  assert.equal(needsKeyboardReveal({ visible: true, visibility: "hidden" }), true, "on its way in");
  assert.equal(needsKeyboardReveal({ visible: true, visibility: "visible" }), false, "settled");
  assert.equal(needsKeyboardReveal({ visible: true, visibility: "visible", transitioning: true }), true,
    "a visibility transition still running is not settled either");
  assert.equal(needsKeyboardReveal({ visible: false, visibility: "visible", transitioning: true }), true);
});

test("a bar the pointer has just woken still lets Tab in", () => {
  // The pointer wakes an idle bar and Tab goes down in the same frame: the bar's own class says it is
  // up, while the browser, its visibility still on its way in, would step over it when it picks the
  // next focus target before the next frame.
  const s = playingEnv();
  s.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  assert.equal(s.root.classList.contains("ag-cb-visible"), true);
  assert.equal(s.root.classList.contains("ag-cb-keyboard"), false);

  // the fade's first frame: the bar is shown, the browser still computes nothing of it
  s.win.getComputedStyle = () => ({ visibility: "hidden" });
  s.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: s.doc.body });
  assert.equal(s.root.classList.contains("ag-cb-keyboard"), true, "the Tab press takes the visibility transition off");
  assert.equal(s.root.classList.contains("ag-cb-visible"), true, "and leaves the bar up");

  // a visibility transition still running counts the same, whatever the computed style says
  const fading = playingEnv();
  fading.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  fading.win.getComputedStyle = () => ({ visibility: "visible" });
  fading.root.getAnimations = () => [{ transitionProperty: "visibility", playState: "running" }];
  fading.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: fading.doc.body });
  assert.equal(fading.root.classList.contains("ag-cb-keyboard"), true, "a transition in progress is not settled");

  // a bar really on screen needs no mark: Tab is an ordinary move, and the mouse keeps the bar
  const settled = playingEnv();
  settled.win.dispatchEvent({ type: "afterglow:idle", detail: { idle: false } });
  settled.win.getComputedStyle = () => ({ visibility: "visible" });
  settled.root.getAnimations = () => [{ transitionProperty: "visibility", playState: "finished" }];
  settled.win.dispatchEvent({ type: "keydown", key: "Tab", code: "Tab", target: settled.doc.body });
  assert.equal(settled.root.classList.contains("ag-cb-keyboard"), false, "a settled bar is reachable anyway");

  for (const env of [s, fading, settled]) {
    env.bar.destroy();
    assert.equal(env.win.totalListeners(), 0);
  }
});

test("a key from the app's corner buttons is the buttons': their shadow host is a control", () => {
  // electron/viewpreload.js: a host div, a closed shadow root, the pills inside. A closed root hides
  // its nodes from an event's path, so the page is left with the host, which carries the marker.
  const host = { tagName: "DIV", getAttribute: (k) => (k === "data-afterglow-chrome" ? "corner-controls" : null), closest: () => null };
  const lyrics = { tagName: "DIV", getAttribute: () => null, closest: () => null };
  const body = { tagName: "BODY", getAttribute: () => null, closest: () => null };
  const pill = { tagName: "BUTTON", getAttribute: () => null };
  const key = (target, path) => ({ type: "keydown", key: " ", code: "Space", target, composedPath: () => path });

  assert.equal(isEditableOrControlTarget(key(host, [host, {}, {}])), true, "Space belongs to the focused pill");
  // an open shadow root, or any other control in the path, names its button
  assert.equal(isEditableOrControlTarget(key(host, [pill, host, {}, {}])), true);
  assert.equal(isEditableOrControlTarget(key(lyrics, [lyrics, body, {}, {}])), false, "over the lyrics Space plays and pauses");
  const dialog = { tagName: "DIV", getAttribute: (k) => (k === "role" ? "dialog" : null) };
  assert.equal(isEditableOrControlTarget(key(lyrics, [lyrics, dialog, {}, {}])), true, "a panel above the key is a control");
  // no path on the event: the target's own ancestors are walked, as before
  assert.equal(isEditableOrControlTarget({ target: { tagName: "SPAN", parentNode: pill } }), true);
  assert.equal(isEditableOrControlTarget({ target: lyrics }), false);
  // the marked host alone is a control; a plain element is not
  assert.equal(isEditableOrControlTarget(host), true);
  assert.equal(isEditableOrControlTarget(lyrics), false);
});

test("Space on a focused corner button leaves the page's shortcut alone", () => {
  const s = playingEnv();
  const sent = s.ag.controlsSent.length;
  // the host the key comes out of, shaped as the app makes it
  const host = { tagName: "DIV", getAttribute: (k) => (k === "data-afterglow-chrome" ? "corner-controls" : null), closest: () => null };
  const path = () => [host, s.doc.documentElement, s.doc, s.win];
  let prevented = 0;
  s.win.dispatchEvent({ type: "keydown", key: " ", code: "Space", target: host, composedPath: path, preventDefault() { prevented++; } });
  s.win.dispatchEvent({ type: "keyup", key: " ", code: "Space", target: host, composedPath: path, preventDefault() { prevented++; } });
  assert.equal(prevented, 0, "the press is the button's: no preventDefault, so it activates");
  assert.equal(s.ag.controlsSent.length, sent, "and the song does not pause");
  s.bar.destroy();
});

test("the progress values a screen reader hears agree with the times on screen", async () => {
  const { sliderAriaValues } = await import("../web/shared/controlbar.js");
  assert.deepEqual(sliderAriaValues(83000, 100000), { now: 83, max: 100, text: "1:23 of 1:40" });
  assert.deepEqual(sliderAriaValues(83500, 100000), { now: 83, max: 100, text: "1:23 of 1:40" }, "floored in both");
  assert.deepEqual(sliderAriaValues(0, 100000), { now: 0, max: 100, text: "0:00 of 1:40" });
  assert.deepEqual(sliderAriaValues(100000, 100000), { now: 100, max: 100, text: "1:40 of 1:40" });
  // a length that is not a whole second floors the same way
  assert.deepEqual(sliderAriaValues(83500, 100500), { now: 83, max: 100, text: "1:23 of 1:40" });
  assert.deepEqual(sliderAriaValues(-500, 100000), { now: 0, max: 100, text: "0:00 of 1:40" });
  assert.deepEqual(sliderAriaValues(Number.NaN, 100000), { now: 0, max: 100, text: "0:00 of 1:40" });
  // a position past the end never passes the maximum
  assert.deepEqual(sliderAriaValues(105000, 100000), { now: 100, max: 100, text: "1:40 of 1:40" });
  // no length: indeterminate, never a positive value under a maximum of 0
  for (const unknown of [0, null, undefined, Number.NaN, -1000, "100"]) {
    assert.deepEqual(sliderAriaValues(25000, unknown), { now: null, max: null, text: "0:25" }, String(unknown));
  }
  // a song keeps whole seconds; a clip shorter than one gets a finer scale, so it still has a
  // maximum to be a fraction of (a maximum of 0 says nothing, and a clip can be 0:00 long)
  assert.equal(sliderAriaUnit(100000), 1000);
  assert.equal(sliderAriaUnit(1000), 1000, "exactly a second is still whole seconds");
  assert.equal(sliderAriaUnit(900), 100, "under a second: tenths");
  assert.equal(sliderAriaUnit(90), 10, "under a tenth: hundredths");
  assert.equal(sliderAriaUnit(9), 1, "and a clip under a hundredth: milliseconds");
  for (const dur of [100000, 2500, 1000, 999, 500, 99, 40, 9, 5, 1]) {
    const v = sliderAriaValues(0, dur);
    assert.ok(v.max >= 1, `a maximum of at least 1 (${dur} ms gave ${v.max})`);
    assert.ok(sliderAriaValues(dur, dur).now === v.max, `the end is the maximum (${dur} ms)`);
    assert.ok(sliderAriaValues(dur / 2, dur).now <= v.max, `never past the maximum (${dur} ms)`);
  }
  assert.deepEqual(sliderAriaValues(450, 900), { now: 4, max: 9, text: "0:00 of 0:00" });
  assert.deepEqual(sliderAriaValues(900, 900), { now: 9, max: 9, text: "0:00 of 0:00" }, "the end of the clip");
  assert.deepEqual(sliderAriaValues(40, 40), { now: 4, max: 4, text: "0:00 of 0:00" });
});

test("the seek slider's value and its text agree, and an unknown length has no value at all", () => {
  const s = playingEnv();
  const hit = findByClass(s.root, "ag-cb-hit");
  s.ag.setLivePos(83500);
  s.ag.emit("playback", { ...s.ag.playback, playing: false });
  assert.equal(hit.getAttribute("aria-valuenow"), "83", "the value the text says: 1:23");
  assert.equal(hit.getAttribute("aria-valuetext"), "1:23 of 1:40");
  assert.equal(hit.getAttribute("aria-valuemax"), "100");

  // a stream, or a player that reports no length: an indeterminate progress bar
  s.ag.setLivePos(25000);
  s.ag.emit("track", { track: { id: "t2", title: "B" } });
  assert.equal(hit.getAttribute("role"), "progressbar");
  assert.equal(hit.getAttribute("aria-valuenow"), null, "no value...");
  assert.equal(hit.getAttribute("aria-valuemax"), null, "...and no maximum of 0 under it");
  assert.equal(hit.getAttribute("aria-valuetext"), "0:25", "only the position the bar shows");

  // the length comes back: the values do too, on the same scale
  s.ag.emit("track", { track: { id: "t3", title: "C", duration_ms: 200500 } });
  assert.equal(hit.getAttribute("aria-valuemax"), "200");
  assert.equal(hit.getAttribute("aria-valuenow"), "25");
  assert.equal(hit.getAttribute("aria-valuetext"), "0:25 of 3:20");

  // a clip under a second: the times can only say 0:00, but the slider still has a scale to be a
  // fraction of, and its value is on that same scale
  s.ag.emit("track", { track: { id: "t4", title: "D", duration_ms: 900 } });
  s.ag.setLivePos(450);
  s.ag.emit("playback", { ...s.ag.playback, playing: false });
  assert.equal(hit.getAttribute("aria-valuemax"), "9", "tenths of a second, not a maximum of 0");
  assert.equal(hit.getAttribute("aria-valuenow"), "4");
  assert.equal(hit.getAttribute("aria-valuetext"), "0:00 of 0:00");
  s.bar.destroy();
});
