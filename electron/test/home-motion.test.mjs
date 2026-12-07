import { test } from "node:test";
import assert from "node:assert/strict";
import { createHomeMotion } from "../home/renderer/motion.mjs";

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
