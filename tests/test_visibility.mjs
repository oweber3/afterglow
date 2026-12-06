import { test } from "node:test";
import assert from "node:assert/strict";
import { startVisibleLoop } from "../web/shared/visibility.js";

function fakePage(initialState) {
  const doc = new EventTarget();
  const frames = new Map();
  let next = 0;
  const win = {
    requestAnimationFrame(fn) { const id = ++next; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const setVisibility = (state) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  setVisibility(initialState);
  return {
    doc, win, setVisibility, frames,
    frame(now) {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const fn of callbacks) fn(now);
    },
  };
}

test("a hidden view cancels queued frames and resumes once at the current timestamp", () => {
  const page = fakePage("hidden");
  const drawn = [];
  startVisibleLoop((now) => drawn.push(now), page);
  assert.equal(page.frames.size, 0);
  page.setVisibility("visible");
  page.setVisibility("visible");
  assert.equal(page.frames.size, 1);
  page.frame(16);
  assert.equal(page.frames.size, 1);
  page.setVisibility("hidden");
  assert.equal(page.frames.size, 0);
  page.frame(6000);
  page.setVisibility("visible");
  page.frame(12000);
  assert.deepEqual(drawn, [16, 12000]);
});

test("a loop can also sleep while idle and stays stopped after disposal", () => {
  const page = fakePage("visible");
  let playing = false;
  const loop = startVisibleLoop(() => {}, { ...page, wanted: () => playing });
  assert.equal(page.frames.size, 0);
  playing = true;
  loop.sync();
  assert.equal(page.frames.size, 1);
  playing = false;
  loop.sync();
  assert.equal(page.frames.size, 0);
  playing = true;
  loop.sync();
  loop.stop();
  page.setVisibility("hidden");
  page.setVisibility("visible");
  loop.sync();
  assert.equal(page.frames.size, 0);
});
