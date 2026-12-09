import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createSettingsMotion, SPRING, ROW_STAGGER_MS, ROW_STAGGER_MAX } from "../settings/renderer/motion.mjs";
import { menuPlacement, menuClip, createSelectController } from "../settings/renderer/select.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(HERE, "..", "settings", "renderer");

function fakeAnimEl(records = []) {
  const active = [];
  return {
    getAnimations() { return [...active]; },
    animate(keyframes, options) {
      const anim = Object.assign(new EventTarget(), {
        playState: "running",
        finished: false,
        cancelled: false,
        finish() {
          anim.finished = true;
          anim.playState = "finished";
          anim.onfinish?.();
        },
        cancel() {
          anim.cancelled = true;
          anim.playState = "idle";
        },
        pause() { anim.playState = "paused"; },
      });
      active.push(anim);
      records.push({ keyframes, options, anim });
      return anim;
    },
  };
}

test("settings motion: either reduced-motion preference applies live", () => {
  const system = Object.assign(new EventTarget(), { matches: true });
  let reduced;
  const motion = createSettingsMotion(system, (v) => { reduced = v; });
  assert.equal(reduced, true);
  motion.setSettings({ reduced_motion: false });
  assert.equal(reduced, true);
  system.matches = false;
  system.dispatchEvent(new Event("change"));
  assert.equal(reduced, false);
  motion.setSettings({ reduced_motion: true });
  motion.setSettings(null);
  assert.equal(reduced, true);
  motion.setSettings({ reduced_motion: false });
  assert.equal(reduced, false);
});

test("settings motion: finishes active reveals and strips movement to short fades when reduced", () => {
  const system = Object.assign(new EventTarget(), { matches: false });
  const motion = createSettingsMotion(system, () => {});
  const records = [];
  const el = fakeAnimEl(records);
  const frames = [{ opacity: 0, clipPath: "inset(20px)" }, { opacity: 1, clipPath: "inset(0)" }];
  motion.animate(el, frames, 520, { delay: 30 });
  assert.deepEqual(records[0].keyframes, frames);
  assert.equal(records[0].options.easing, SPRING);
  assert.equal(records[0].anim.finished, false);

  motion.setSettings({ reduced_motion: true });
  assert.equal(records[0].anim.finished, true);

  motion.animate(el, frames, 520, { delay: 30 });
  assert.deepEqual(records[1].keyframes, [{ opacity: 0 }, { opacity: 1 }]);
  assert.ok(records[1].options.duration <= 150);
  assert.equal(records[1].options.delay, 0);
  assert.equal(records[1].options.easing, "ease");
});

test("settings motion: stagger steps ~24ms apart, capped, and degrades to short fades when reduced", () => {
  const system = Object.assign(new EventTarget(), { matches: false });
  const motion = createSettingsMotion(system, () => {});
  const records = [];
  const els = Array.from({ length: ROW_STAGGER_MAX + 3 }, () => fakeAnimEl(records));
  motion.stagger(els, { offset: 20 });
  assert.equal(records.length, els.length);
  assert.equal(records[0].options.delay, 20);
  assert.equal(records[1].options.delay, 20 + ROW_STAGGER_MS);
  assert.equal(records[ROW_STAGGER_MAX].options.delay, 20 + ROW_STAGGER_MAX * ROW_STAGGER_MS);
  assert.equal(records.at(-1).options.delay, 20 + ROW_STAGGER_MAX * ROW_STAGGER_MS);
  assert.ok(ROW_STAGGER_MS >= 22 && ROW_STAGGER_MS <= 25);

  records.length = 0;
  motion.setSettings({ reduced_motion: true });
  motion.stagger(els.slice(0, 3), { offset: 20 });
  for (const r of records) {
    assert.deepEqual(r.keyframes, [{ opacity: 0 }, { opacity: 1 }]);
    assert.equal(r.options.delay, 0);
    assert.ok(r.options.duration <= 150);
  }
});

test("select menuPlacement: right-aligned below when room, flips above when tight, stays inside viewport", () => {
  const below = menuPlacement({
    button: { left: 400, top: 180, right: 564, bottom: 212 },
    menu: { width: 184, height: 220 },
    viewport: { width: 1120, height: 820 },
  });
  assert.deepEqual(below, { left: 380, top: 218, width: 184, maxHeight: 590, below: true });

  const above = menuPlacement({
    button: { left: 400, top: 680, right: 564, bottom: 712 },
    menu: { width: 184, height: 220 },
    viewport: { width: 1120, height: 820 },
  });
  assert.deepEqual(above, { left: 380, top: 454, width: 184, maxHeight: 662, below: false });

  const clamped = menuPlacement({
    button: { left: 4, top: 100, right: 80, bottom: 132 },
    menu: { width: 200, height: 150 },
    viewport: { width: 320, height: 400 },
  });
  assert.equal(clamped.left, 12);
  assert.equal(clamped.below, true);
});

test("select menuClip: grows from trigger edge below or above", () => {
  const below = menuClip(
    { left: 380, top: 218, right: 564, bottom: 438 },
    { left: 400, top: 180, right: 564, bottom: 212 },
    20,
  );
  assert.equal(below.below, true);
  assert.equal(below.from, "inset(0px 0px 188px 20px round 16px)");
  assert.equal(below.full, "inset(0px round 20px)");

  const above = menuClip(
    { left: 380, top: 454, right: 564, bottom: 674 },
    { left: 400, top: 680, right: 564, bottom: 712 },
    20,
  );
  assert.equal(above.below, false);
  assert.equal(above.from, "inset(188px 0px 0px 20px round 16px)");
});

function fakeDom() {
  const listeners = new Map();
  let activeElement = null;
  const makeNode = (tag) => {
    const attrs = new Map();
    const handlers = new Map();
    const children = [];
    const node = {
      tagName: tag.toUpperCase(),
      className: "",
      dataset: {},
      style: {
        setProperty(k, v) { node.style[k] = v; },
        removeProperty(k) { delete node.style[k]; },
      },
      hidden: false,
      inert: false,
      disabled: false,
      isConnected: true,
      offsetWidth: 184,
      scrollHeight: 160,
      textContent: "",
      _rect: { left: 380, top: 218, right: 564, bottom: 378 },
      get children() { return children; },
      get firstElementChild() { return children[0] || null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      append(...items) { children.push(...items); },
      replaceChildren(...items) { children.splice(0, children.length, ...items); },
      contains(target) { return target === node || children.some((c) => c.contains?.(target)); },
      querySelector(sel) {
        if (sel === '[aria-selected="true"]') return children.find((c) => c.getAttribute("aria-selected") === "true") || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === ".ag-menu-item") return children.filter((c) => c.className.includes("ag-menu-item"));
        return [];
      },
      focus() { activeElement = node; },
      getBoundingClientRect() { return node._rect; },
      addEventListener(type, fn) {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = { target: node, stopPropagation() {}, preventDefault() {}, ...ev };
        for (const fn of handlers.get(type) || []) fn(event);
      },
      click() { node.dispatch("click"); },
      animate(keyframes, options) {
        const anim = Object.assign(new EventTarget(), {
          playState: "running",
          cancel() { anim.playState = "idle"; },
          pause() { anim.playState = "paused"; },
          finish() { anim.playState = "finished"; anim.onfinish?.(); },
        });
        node._lastAnim = { keyframes, options, anim };
        return anim;
      },
    };
    return node;
  };
  const doc = {
    get activeElement() { return activeElement; },
    createElement: makeNode,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    fire(type, ev = {}) {
      const event = { preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of listeners.get(type) || []) fn(event);
      return event;
    },
  };
  const win = {
    innerWidth: 1120,
    innerHeight: 820,
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ opacity: "1", borderTopLeftRadius: "20px" }),
    addEventListener() {},
  };
  return { doc, win, makeNode };
}

test("select controller: opens, selects, closes with plain fade, and returns focus on Escape", () => {
  const { doc, win, makeNode } = fakeDom();
  const system = Object.assign(new EventTarget(), { matches: false });
  const motion = createSettingsMotion(system, () => {});
  const menuEl = makeNode("div");
  menuEl.hidden = true;
  const select = createSelectController({ doc, win, menuEl, motion });
  const btn = makeNode("button");
  btn._rect = { left: 400, top: 180, right: 564, bottom: 212 };

  const picked = [];
  select.bind(btn, {
    options: [["view", "Each look's own"], ["clean", "Clean"], ["serif", "Serif"]],
    value: "view",
    font: true,
    label: "Font",
    onChange: (v) => picked.push(v),
  });

  assert.equal(btn.textContent, "Each look's own");
  btn.click();
  assert.equal(menuEl.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  assert.equal(menuEl.children.length, 3);
  assert.equal(menuEl.children[1].dataset.font, "clean");
  assert.ok(menuEl._lastAnim.keyframes.some((f) => f.clipPath), "opening animates clipPath");

  // Picking a new item updates trigger, fires onChange, and closes with a plain opacity fade.
  menuEl.children[2].click();
  assert.deepEqual(picked, ["serif"]);
  assert.equal(btn.textContent, "Serif");
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(menuEl.inert, true);
  assert.deepEqual(menuEl._lastAnim.keyframes, [{ opacity: 1 }, { opacity: 0 }]);
  menuEl._lastAnim.anim.finish();
  assert.equal(menuEl.hidden, true);

  // Opening and pressing Escape closes and restores focus to trigger.
  btn.click();
  assert.equal(menuEl.hidden, false);
  doc.fire("keydown", { key: "Escape" });
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(doc.activeElement, btn);
});

test("settings stylesheet and markup match glass tokens and motion rules", () => {
  const css = fs.readFileSync(path.join(RENDERER, "settings.css"), "utf8");
  const html = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8");
  assert.match(css, /@import url\("\.\.\/\.\.\/\.\.\/web\/shared\/tokens\.css"\);/);
  assert.match(css, /--spring:\s*cubic-bezier\(\.16,\s*1,\s*\.3,\s*1\)/);
  assert.match(css, /body\.is-reduced/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /scale\(\.97\)/);
  assert.doesNotMatch(css, /will-change/, "no permanent compositor hint in CSS");
  assert.doesNotMatch(css, /transition:\s*all\b/, "explicit transition properties only");
  assert.match(html, /id="ag-menu"/);
  assert.match(html, /id="lyrics-font-select" class="ag-select"/);
});
