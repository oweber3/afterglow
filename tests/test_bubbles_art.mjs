import test from "node:test";
import assert from "node:assert/strict";
import { createArtGate } from "../web/views/bubbles/artgate.js";

// a fake loader: finish(url) completes that load later, in any order
function rig() {
  const pending = new Map();
  const load = (url, done) => pending.set(url, done);
  const shown = [];
  const gate = createArtGate(load);
  const ask = (key, url) => gate.request(key, url, (u) => shown.push(u));
  return { gate, ask, shown, finish: (url, ok = true) => pending.get(url)(ok, {}) };
}

test("rapid skips: art for earlier tracks arriving late is ignored", () => {
  const r = rig();
  r.ask("a", "art/a"); r.ask("b", "art/b"); r.ask("c", "art/c");
  r.finish("art/b"); r.finish("art/a");
  assert.deepEqual(r.shown, []);
  r.finish("art/c");
  assert.deepEqual(r.shown, ["art/c"]);
});

test("art arriving late for the current track still shows", () => {
  const r = rig();
  r.ask("a", "art/a");
  r.finish("art/a");
  assert.deepEqual(r.shown, ["art/a"]);
});

test("a failed load shows nothing", () => {
  const r = rig();
  r.ask("a", "art/a");
  r.finish("art/a", false);
  assert.deepEqual(r.shown, []);
});

test("same key again does nothing; a track without art drops the earlier load", () => {
  const r = rig();
  assert.equal(r.ask("a", "art/a"), true);
  assert.equal(r.ask("a", "art/a"), false);
  r.ask("b", null);
  r.finish("art/a");
  assert.deepEqual(r.shown, []);
});

test("back to the same song with the same url after a skip: only the newest load counts", () => {
  const r = rig();
  r.ask("a", "art/a"); r.ask("b", "art/b"); r.ask("a2", "art/a");
  r.finish("art/a");
  assert.deepEqual(r.shown, ["art/a"]);
  r.finish("art/b");
  assert.deepEqual(r.shown, ["art/a"]);
});

test("clear() drops the pending load", () => {
  const r = rig();
  r.ask("a", "art/a"); r.gate.clear();
  r.finish("art/a");
  assert.deepEqual(r.shown, []);
});
