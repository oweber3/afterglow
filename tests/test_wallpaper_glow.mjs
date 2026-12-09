// Lock screen mode (?wallpaper=1): every look carries the glow itself (web/shared/wallpaper-glow.js),
// not only Bubbles, and none shows its player bar there.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { attachWallpaperGlow, isWallpaper } from "../web/shared/wallpaper-glow.js";

const root = new URL("../", import.meta.url);

test("isWallpaper: only ?wallpaper=1", () => {
  assert.equal(isWallpaper("?wallpaper=1"), true);
  assert.equal(isWallpaper("?monitor=a&wallpaper=1&fps=60"), true);
  assert.equal(isWallpaper("?wallpaper=0"), false);
  assert.equal(isWallpaper(""), false);
});

function fakeDoc() {
  const appended = [];
  const doc = {
    appended,
    body: { append: (el) => appended.push(el) },
    createElement: () => {
      const listeners = {};
      return {
        style: {}, attrs: {}, listeners,
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(type, fn) { listeners[type] = fn; },
      };
    },
  };
  return doc;
}

function fakeClient() {
  const handlers = {};
  return {
    handlers, connected: true, track: { title: "Made Up" }, playback: { playing: true }, settings: { glow: "on" }, audio: null,
    on(type, fn) { handlers[type] = fn; },
  };
}

test("the glow frame sits over the look, see-through, and gets the look's messages", () => {
  const doc = fakeDoc();
  const ag = fakeClient();
  const glow = attachWallpaperGlow(ag, { ownLoop: false, doc });
  const frame = doc.appended[0];
  assert.equal(glow.frame, frame);
  assert.match(frame.src, /\/web\/shared\/overlay\/\?wallpaper=1$/);
  assert.match(frame.style.cssText, /position: fixed; inset: 0; z-index: 10/);
  assert.match(frame.style.cssText, /pointer-events: none/);
  assert.match(frame.style.cssText, /color-scheme: normal/);
  assert.equal(frame.attrs["aria-hidden"], "true");

  const got = [];
  let draws = 0;
  frame.contentWindow = { afterglowWallpaperGlow: { handle: (m) => got.push(m), draw: () => draws++ } };
  frame.listeners.load();
  assert.equal(got[0].type, "snapshot");
  assert.equal(got[0].track.title, "Made Up");
  ag.handlers.track({ type: "track", title: "Next" });
  ag.handlers.status({ connected: false });
  assert.deepEqual(got.slice(1), [{ type: "track", title: "Next" }, { type: "status", connected: false }]);
  glow.draw();
  assert.equal(draws, 1);
});

test("createClient gives every look the glow and hides the player bar in lock screen mode", () => {
  const demo = readFileSync(new URL("web/shared/demo.js", root), "utf8");
  assert.match(demo, /if \(\(isEmbed\(\) \|\| isWallpaper\(\)\) && typeof document !== "undefined"\) hidePlayerChrome\(document\);/);
  assert.match(demo, /client\.wallpaperGlow = attachWallpaperGlow\(client, \{ ownLoop: wallpaperGlow !== "manual" \}\);/);
  // No look builds its own glow frame any more.
  for (const v of readdirSync(new URL("web/views/", root))) {
    const src = readFileSync(new URL(`web/views/${v}/${v}.js`, root), "utf8");
    assert.ok(!src.includes("shared/overlay/?wallpaper=1"), v);
  }
  // Bubbles still draws it inside its own frame loop.
  const bubbles = readFileSync(new URL("web/views/bubbles/bubbles.js", root), "utf8");
  assert.match(bubbles, /const wallpaperGlow = ag\.wallpaperGlow;/);
  assert.match(bubbles, /wallpaperGlow\?\.draw\(\);/);
});
