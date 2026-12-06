import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { runInNewContext } from "node:vm";

test("launch mode skips other presentations and respects reduced motion on first show", async () => {
  const { launchMode } = await import("../home/renderer/launch.mjs");
  assert.equal(launchMode({ firstShow: true }), "eclipse");
  assert.equal(launchMode({ firstShow: true, reduced: true }), "fade");
  assert.equal(launchMode({ firstShow: false }), "skip");
  assert.equal(launchMode({ reduced: true }), "skip");
  assert.equal(launchMode({ firstShow: true, setup: true, reduced: true }), "skip");
  assert.equal(launchMode({ firstShow: true, fullScreen: true }), "skip");
});

test("only the opening stretches on the approved launch timeline", async () => {
  const { launchTime, launchTimeline } = await import("../home/renderer/launch.mjs");
  assert.equal(launchTime(30), 75);
  assert.equal(launchTime(195), 487.5);
  const { flightStart, flightEnd, revealStart, revealEnd, end, fadeEnd } = launchTimeline;
  assert.equal(flightStart, 500);
  assert.equal(flightEnd - flightStart, 380);
  assert.equal(revealStart - flightStart, 120);
  assert.equal(revealEnd - revealStart, 330);
  assert.equal(end - flightStart, 700);
  assert.equal(end, 1200);
  assert.equal(fadeEnd, 200);
});

test("launch colours use the playing track's accent and skip the feed's placeholder palette", async () => {
  const { launchColours } = await import("../home/renderer/launch.mjs");
  const { uiAccent } = await import("../home/renderer/model.mjs");
  const placeholder = { color: "#8a8aff", palette: ["#8a8aff", "#8a8aff", "#8a8aff"] };
  const track = { color: "#a24885", palette: ["#a24885", "#4c7680"] };
  assert.equal(launchColours(placeholder, true), null);
  assert.equal(launchColours(track, false), null);
  assert.deepEqual(launchColours(track, true), {
    accent: uiAccent(track).accent,
    secondary: uiAccent({ color: "#4c7680" }).accent,
  });
});

function homeFixture() {
  const ipcMain = new EventEmitter();
  const feed = new EventEmitter();
  const messages = [];
  const timers = new Set();
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      send(_channel, message) { messages.push(message); },
    });
    isDestroyed() { return false; }
    isMinimized() { return false; }
    show() { this.shown = true; }
    hide() { this.shown = false; }
    focus() { this.focused = true; }
    setMenu() {}
    setBounds() {}
    loadFile() {
      this.loads = (this.loads ?? 0) + 1;
      return Promise.resolve();
    }
  }
  const screen = {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 800, height: 660 } }),
  };
  const require = createRequire(import.meta.url);
  const homePath = require.resolve("../home");
  const localRequire = createRequire(homePath);
  const unit = { exports: {} };
  runInNewContext(readFileSync(homePath, "utf8"), {
    require: (name) => name === "electron" ? { ipcMain, BrowserWindow, screen } : localRequire(name),
    module: unit,
    __dirname: path.dirname(homePath),
    process,
    setTimeout(fn, delay) {
      const timer = { fn, delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  const home = new unit.exports.HomeWindow({ feed });
  home.start();
  const ready = () => ipcMain.emit("home:ready", { sender: home.win.webContents });
  const runTimer = (delay) => {
    const timer = [...timers].find((pending) => pending.delay === delay);
    assert.ok(timer, `expected a ${delay} ms timer`);
    timers.delete(timer);
    timer.fn();
  };
  return { home, feed, ready, timers, runTimer, messages };
}

test("the startup Home snapshot is flagged once and can include the initial feed state", () => {
  const { home, feed, ready, timers, messages } = homeFixture();
  home.setApp({ setup: false, fullScreen: false, mock: true });
  const win = home.show();
  ready();
  win.emit("ready-to-show");
  assert.equal(win.shown, undefined);
  feed.emit("message", { type: "track", track: { color: "#a24885" } });
  feed.emit("message", { type: "settings", reduced_motion: true });
  assert.equal(win.shown, undefined);
  feed.emit("message", { type: "status", playing: true });
  assert.equal(win.shown, true);
  assert.equal(timers.size, 0);
  assert.equal(messages[0].firstShow, true);
  assert.equal(messages[0].settings.reduced_motion, true);
  assert.equal(messages[0].track.color, "#a24885");

  home.hide();
  assert.equal(home.show(), win);
  assert.equal(messages.length, 1);
  win.webContents.emit("did-start-loading");
  ready();
  assert.equal(messages.at(-1).firstShow, false);
});

test("setup and a deferred Home opening skip the startup animation", async () => {
  const setup = homeFixture();
  setup.home.setApp({ setup: true, fullScreen: false });
  setup.home.show().emit("ready-to-show");
  setup.ready();
  assert.equal(setup.messages[0].firstShow, false);

  const fullScreen = homeFixture();
  fullScreen.home.setApp({ setup: false, fullScreen: true });
  await Promise.resolve();
  fullScreen.home.setApp({ fullScreen: false });
  fullScreen.home.show().emit("ready-to-show");
  fullScreen.ready();
  assert.equal(fullScreen.messages[0].firstShow, false);
});

test("a ready page launches after the 650 ms feed timeout", () => {
  const { home, ready, timers, runTimer, messages } = homeFixture();
  home.setApp({ setup: false, fullScreen: false, mock: true });
  const win = home.show();
  win.emit("ready-to-show");
  ready();
  assert.equal(win.shown, undefined);
  runTimer(650);
  assert.equal(win.shown, true);
  assert.equal(messages[0].firstShow, true);
  assert.equal(timers.size, 0);
});

test("the hard timeout shows Home even if the page never reports ready", () => {
  const { home, ready, timers, runTimer, messages } = homeFixture();
  const win = home.show();
  win.emit("ready-to-show");
  runTimer(650);
  assert.equal(win.shown, undefined);
  runTimer(2500);
  assert.equal(win.shown, true);
  assert.equal(win.focused, true);
  assert.equal(messages.length, 0);
  assert.equal(timers.size, 0);

  ready();
  assert.equal(messages[0].firstShow, false);
});

test("a main-frame load failure immediately shows Home without a launch animation", () => {
  const { home, ready, timers, messages } = homeFixture();
  const win = home.show();
  win.webContents.emit("did-fail-load", {}, -2, "ERR_FAILED", "file:///home.html", false);
  assert.equal(win.shown, undefined, "a subframe failure cannot abort launch");
  win.webContents.emit("did-fail-load", {}, -2, "ERR_FAILED", "file:///home.html", true);
  assert.equal(win.shown, true);
  assert.equal(win.focused, true);
  assert.equal(timers.size, 0);

  win.emit("ready-to-show");
  ready();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].firstShow, false);
});

test("a renderer crash shows Home and reloads the page without a launch animation", () => {
  const { home, ready, timers, messages } = homeFixture();
  const win = home.show();
  ready();
  win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal(win.shown, true);
  assert.equal(win.focused, true);
  assert.equal(win.loads, 2);
  assert.equal(messages.length, 0);
  assert.equal(timers.size, 0);

  ready();
  assert.equal(messages[0].firstShow, false);
});

test("a second show request brings a pending window forward immediately", () => {
  const { home, ready, timers, messages } = homeFixture();
  const win = home.show();
  ready();
  win.emit("ready-to-show");
  assert.equal(win.shown, undefined);

  assert.equal(home.show(), win);
  assert.equal(win.shown, true);
  assert.equal(win.focused, true);
  assert.equal(timers.size, 0);
  assert.equal(messages[0].firstShow, false);
});
