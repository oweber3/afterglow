import test from "node:test";
import assert from "node:assert/strict";

// A minimal DOM for createLivePreview: an iframe that fires "load" on demand.
function fakeDom() {
  const listeners = [];
  globalThis.window = { addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); } };
  globalThis.document = {
    createElement() {
      const classes = new Set();
      const handlers = {};
      return {
        contentWindow: {},
        classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
        setAttribute() {},
        addEventListener: (type, fn) => { handlers[type] = fn; },
        remove() {},
        fire: (type) => handlers[type]?.(),
      };
    },
  };
  const host = { frames: [], append(f) { this.frames.push(f); } };
  return { host, post: (data, source) => listeners.forEach((fn) => fn({ data, source, origin: "http://127.0.0.1:8873" })) };
}

test("a playing preview stays hidden until its view has the song's lyrics", async (t) => {
  const { createLivePreview } = await import("../home/renderer/live-preview.mjs");
  const { host, post } = fakeDom();
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const render = createLivePreview(host, () => {}, { settleWaitMs: 60_000 });
  render("kinetic", "http://127.0.0.1:8873", { visible: true, playing: true, reduced: false, settings: null });
  const [frame] = host.frames;
  frame.fire("load");
  assert.equal(frame.classList.contains("ready"), false, "no \"Loading lyrics…\" while the app starts");
  post({ type: "afterglow-preview-settled" }, {});
  assert.equal(frame.classList.contains("ready"), false, "only its own view is heard");
  post({ type: "afterglow-preview-settled" }, frame.contentWindow);
  assert.equal(frame.classList.contains("ready"), true);
});

test("a playing preview shows anyway when the lyrics take too long", async (t) => {
  const { createLivePreview } = await import("../home/renderer/live-preview.mjs");
  const { host } = fakeDom();
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const render = createLivePreview(host, () => {}, { settleWaitMs: 10 });
  render("kinetic", "http://127.0.0.1:8873", { visible: true, playing: true, reduced: false, settings: null });
  const [frame] = host.frames;
  frame.fire("load");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(frame.classList.contains("ready"), true);
});
