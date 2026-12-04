import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatTime,
  visibleButtons,
  seekMsFromFraction,
  progressFraction,
  playPauseMeta,
  isBarShown,
  barPositionMs,
  mountControlBar,
} from "../web/shared/controlbar.js";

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
  assert.deepEqual(visibleButtons({ play_pause: true, next: true, previous: true, seek: true }, false), {
    bar: false, previous: false, play_pause: false, next: false, seek: false,
  });
  assert.deepEqual(visibleButtons(null, true), {
    bar: false, previous: false, play_pause: false, next: false, seek: false,
  });
  assert.deepEqual(visibleButtons(undefined, true), {
    bar: false, previous: false, play_pause: false, next: false, seek: false,
  });
  assert.deepEqual(visibleButtons({ play_pause: true, next: false, previous: "yes", seek: false }, true), {
    bar: true, previous: false, play_pause: true, next: false, seek: false,
  });
  assert.deepEqual(visibleButtons({ play_pause: true, next: true, previous: true, seek: true }, true), {
    bar: true, previous: true, play_pause: true, next: true, seek: true,
  });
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

function setupEnv({ reducedMedia = false, initialCursorIdle = false } = {}) {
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

  const stepRaf = () => {
    const entries = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    for (const [, fn] of entries) fn();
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
  assert.equal(sep.hidden, false);
  assert.equal(extras.hidden, false);
  assert.equal(btn.dataset.cbId, "settings");
  assert.equal(btn.title, "Quick settings");
  assert.equal(btn.getAttribute("aria-label"), "Quick settings");
  btn.dispatchEvent({ type: "click", detail: 1 });
  assert.equal(clicks, 1);

  barApi.destroy();
  assert.equal(s.doc.body.children.length, 0);
  assert.equal(s.win.totalListeners(), 0);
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
