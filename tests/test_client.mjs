// Run: node --test tests/test_client.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { AfterglowClient, resolveUrl, FALLBACK_URL } from "../web/shared/client.js";

class FakeWS {
  static all = [];
  constructor(url) {
    this.url = url; this.readyState = 0; this.sent = [];
    FakeWS.all.push(this);
  }
  send(t) { this.sent.push(JSON.parse(t)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  recv(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}
const make = (opts = {}) => {
  FakeWS.all = [];
  const ag = new AfterglowClient({ WebSocketImpl: FakeWS, reconnectMinMs: 10, reconnectMaxMs: 40, ...opts });
  const ws = FakeWS.all[0];
  ws.open();
  return { ag, ws };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("imports in Node without a window", () => {
  assert.equal(typeof AfterglowClient, "function");
  assert.equal(resolveUrl(null), FALLBACK_URL);
});

test("resolveUrl: fallback, page host, ?ws= override", () => {
  assert.equal(resolveUrl({ protocol: "file:", host: "", search: "" }), "ws://127.0.0.1:8765/ws");
  assert.equal(resolveUrl({ protocol: "http:", host: "127.0.0.1:9000", search: "" }), "ws://127.0.0.1:9000/ws");
  assert.equal(resolveUrl({ protocol: "https:", host: "x.test", search: "?a=1" }), "wss://x.test/ws");
  assert.equal(resolveUrl({ protocol: "http:", host: "h:1", search: "?ws=ws://other:2/ws" }), "ws://other:2/ws");
});

test("keeps latest messages and fires events", () => {
  const { ag, ws } = make();
  const seen = [];
  ag.onTrack = (m) => seen.push("onTrack");
  ag.onMonitors = () => seen.push("onMonitors");
  ag.on("audio", (m) => seen.push("audio:" + m.level));
  ag.on("message", (m) => seen.push("msg:" + m.type));
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 1000 } });
  ws.recv({ v: 1, type: "lyrics", track_id: "a", status: "synced", lines: [], plain: null });
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: false, position_ms: 5, sampled_at_ms: 0 });
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: 120, future_field: 1 });
  ws.recv({ v: 1, type: "audio", level: 0.5, beat: true });
  ws.recv({ v: 1, type: "monitors", all_enabled: true, monitors: [] });
  assert.equal(ag.track.id, "a");
  assert.equal(ag.lyrics.status, "synced");
  assert.equal(ag.playback.position_ms, 5);
  assert.equal(ag.lyricsOffsetMs, 120);
  assert.equal(ag.audio.beat, true);
  assert.equal(ag.monitors.all_enabled, true);
  assert.deepEqual(seen.filter((s) => !s.startsWith("msg:")), ["onTrack", "audio:0.5", "onMonitors"]);
  assert.equal(seen.filter((s) => s.startsWith("msg:")).length, 6);
  ws.recv({ v: 1, type: "track", track: null });
  assert.equal(ag.track, null);
});

test("ignores unknown types, bad JSON and non-objects", () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "from_the_future", x: 1 });
  ws.onmessage({ data: "not json" });
  ws.onmessage({ data: "5" });
  ws.onmessage({ data: "null" });
  assert.equal(ag.track, null);
});

test("livePositionMs: interpolation, clamp, offset", () => {
  const { ag, ws } = make();
  assert.equal(ag.livePositionMs(), 0);
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 10000 } });
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 1000, sampled_at_ms: 5000 });
  assert.equal(ag.livePositionMs(5500), 1500);
  assert.equal(ag.livePositionMs(4000), 0); // before sample: 0 (clamped), not negative
  assert.equal(ag.livePositionMs(99000), 10000); // clamped to duration
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: 250 });
  assert.equal(ag.livePositionMs(5500), 1750);
  assert.equal(ag.livePositionMs(99000), 10250); // offset added after the clamp
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: false, position_ms: 2000, sampled_at_ms: 5000 });
  assert.equal(ag.livePositionMs(60000), 2250); // paused: no interpolation
});

test("no clamp to duration when unknown", () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: null } });
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 0, sampled_at_ms: 0 });
  assert.equal(ag.livePositionMs(999999), 999999);
});

test("setOffset sends set_offset, clamps, and applies locally", () => {
  const { ag, ws } = make();
  assert.equal(ag.setOffset(-250.4), -250);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "set_offset", lyrics_offset_ms: -250 });
  assert.equal(ag.lyricsOffsetMs, -250);
  ag.setOffset(99999);
  assert.equal(ws.sent.at(-1).lyrics_offset_ms, 10000);
  ag.setOffset(-99999);
  assert.equal(ws.sent.at(-1).lyrics_offset_ms, -10000);
});

test("setOffset while disconnected does not throw or change state", () => {
  FakeWS.all = [];
  const ag = new AfterglowClient({ WebSocketImpl: FakeWS });
  assert.doesNotThrow(() => ag.setOffset(100));
  assert.equal(ag.lyricsOffsetMs, 0);
  ag.close();
});

test("topics are subscribed on open", () => {
  const { ws } = make({ topics: ["debug"] });
  assert.deepEqual(ws.sent[0], { v: 1, type: "subscribe", topics: ["debug"] });
});

test("reconnects with backoff after a drop", async () => {
  const { ag, ws } = make();
  const status = [];
  ag.onStatus = (s) => status.push(s.connected);
  ws.drop();
  assert.equal(ag.connected, false);
  await sleep(30);
  assert.equal(FakeWS.all.length, 2);
  FakeWS.all[1].drop(); // never opened: no extra status event, retry delay grows
  await sleep(10);
  assert.equal(FakeWS.all.length, 2);
  await sleep(60);
  assert.equal(FakeWS.all.length, 3);
  FakeWS.all[2].open();
  assert.equal(ag.connected, true);
  assert.deepEqual(status, [false, true]);
  ag.close();
  await sleep(60);
  assert.equal(FakeWS.all.length, 3); // closed: no more reconnects
});

test("state survives a reconnect until replaced", async () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a" } });
  ws.drop();
  assert.equal(ag.track.id, "a");
  ag.close();
});

test("control sends a control message; seek carries a rounded, non-negative position", () => {
  const { ag, ws } = make();
  assert.equal(ag.control("play_pause"), true);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "control", action: "play_pause" });
  ag.control("seek", 61000.6);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "control", action: "seek", position_ms: 61001 });
  ag.control("seek", -50);
  assert.equal(ws.sent.at(-1).position_ms, 0);
  const n = ws.sent.length;
  assert.equal(ag.control("seek"), false);      // seek without a number: not sent
  assert.equal(ag.control("seek", "abc"), false);
  assert.equal(ag.control(""), false);
  assert.equal(ws.sent.length, n);
  ag.control("next", 5000);                      // position only for seek
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "control", action: "next" });
});

test("control and setSettings while disconnected return false and do not throw", () => {
  FakeWS.all = [];
  const ag = new AfterglowClient({ WebSocketImpl: FakeWS });
  assert.equal(ag.control("next"), false);
  assert.equal(ag.setSettings({ glow_enabled: false }), false);
  ag.close();
});

test("setSettings sends set_settings with the partial", () => {
  const { ag, ws } = make();
  assert.equal(ag.setSettings({ glow_enabled: false, monitors: { m1: { view: "neon" } } }), true);
  assert.deepEqual(ws.sent.at(-1), {
    v: 1, type: "set_settings", settings: { glow_enabled: false, monitors: { m1: { view: "neon" } } },
  });
  const n = ws.sent.length;
  assert.equal(ag.setSettings(null), false);
  assert.equal(ag.setSettings([1]), false);
  assert.equal(ag.setSettings("x"), false);
  assert.equal(ws.sent.length, n);
});

test("server status message: ag.backendStatus + backendStatus event, never the status event", () => {
  const { ag, ws } = make();
  const conn = [], back = [], viaOn = [], all = [];
  ag.onStatus = (s) => conn.push(s);
  ag.onBackendStatus = (s) => back.push(s);
  ag.on("backendStatus", (s) => viaOn.push(s));
  ag.on("message", (m) => all.push(m.type));
  const msg = { v: 1, type: "status", source_app: "X", audio: "on", connected: true };
  ws.recv(msg);
  assert.deepEqual(ag.backendStatus, msg);
  assert.deepEqual(back, [msg]);
  assert.deepEqual(viaOn, [msg]);
  assert.deepEqual(conn, []);                    // connection listeners see nothing
  assert.deepEqual(all, ["status"]);             // generic listeners still see it
  ws.recv({ ...msg, audio: "off" });
  assert.equal(ag.backendStatus.audio, "off");
  assert.equal(ag.connected, true);
});

test("connection event keeps its {connected} shape and backendStatus starts null", () => {
  FakeWS.all = [];
  const ag = new AfterglowClient({ WebSocketImpl: FakeWS });
  assert.equal(ag.backendStatus, null);
  const conn = [], back = [];
  ag.onStatus = (s) => conn.push(s);
  ag.onBackendStatus = (s) => back.push(s);
  FakeWS.all[0].open();
  FakeWS.all[0].drop();
  assert.deepEqual(conn, [{ connected: true }, { connected: false }]);
  assert.deepEqual(back, []);
  ag.close();
});
