import { test } from "node:test";
import assert from "node:assert/strict";
import { createHomeMotion } from "../home/renderer/motion.mjs";
import { pickerPlacement } from "../home/renderer/picker.mjs";

test("either reduced-motion preference applies live, including while the feed reconnects", () => {
  const system = Object.assign(new EventTarget(), { matches: true });
  let reduced;
  const motion = createHomeMotion(system, (value) => { reduced = value; });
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

test("reduced motion finishes an in-flight reveal and strips movement from new reveals", () => {
  const system = Object.assign(new EventTarget(), { matches: false });
  const motion = createHomeMotion(system, () => {});
  const frames = [{ opacity: 0, clipPath: "inset(20px)" }, { opacity: 1, clipPath: "inset(0)" }];
  let finished = false;
  let applied;
  const el = { animate(keyframes, options) {
    applied = { keyframes, options };
    return Object.assign(new EventTarget(), { finish() { finished = true; } });
  } };
  motion.animate(el, frames, 520, { delay: 30 });
  assert.deepEqual(applied.keyframes, frames);
  motion.setSettings({ reduced_motion: true });
  assert.equal(finished, true);
  motion.animate(el, frames, 520, { delay: 30 });
  assert.deepEqual(applied.keyframes, [{ opacity: 0 }, { opacity: 1 }]);
  assert.ok(applied.options.duration <= 150);
  assert.equal(applied.options.delay, 0);
});

test("the picker grows from the trigger edge and stays inside a short or narrow window", () => {
  const availableOnBothSides = { left: 50, right: 150, top: 340, bottom: 370 };
  const preferred = pickerPlacement(availableOnBothSides, 232, 200, 760, 600);
  assert.deepEqual(preferred, { left: 50, top: 376, below: true, maxHeight: 216, clip: "inset(0px 132px 170px 0px round 15px)" });

  const button = { left: 610, right: 750, top: 490, bottom: 520 };
  const above = pickerPlacement(button, 232, 350, 760, 600);
  assert.deepEqual(above, { left: 520, top: 134, below: false, maxHeight: 476, clip: "inset(320px 2px 0px 90px round 15px)" });
  const below = pickerPlacement({ left: 3, right: 118, top: 50, bottom: 80 }, 232, 200, 260, 330);
  assert.deepEqual(below, { left: 8, top: 86, below: true, maxHeight: 236, clip: "inset(0px 122px 170px 0px round 15px)" });
});

test("a tall picker scrolls within the roomier side without covering its trigger", () => {
  const button = { left: 50, right: 150, top: 120, bottom: 150 };
  const menu = pickerPlacement(button, 232, 350, 400, 320);
  assert.equal(menu.below, true);
  assert.equal(menu.top, 156);
  assert.equal(menu.maxHeight, 156);
  assert.equal(menu.clip, "inset(0px 132px 126px 0px round 15px)");

  const above = pickerPlacement({ ...button, top: 170, bottom: 200 }, 232, 350, 400, 320);
  assert.deepEqual(above, { left: 50, top: 8, below: false, maxHeight: 156, clip: "inset(126px 132px 0px 0px round 15px)" });
});
