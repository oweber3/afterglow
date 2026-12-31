// Run: node --test tests/test_client.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { AfterglowClient, resolveUrl, FALLBACK_URL, LYRICS_LEAD_MS, builtInLeadMs } from "../web/shared/client.js";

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
  assert.equal(resolveUrl({ protocol: "http:", host: "h:1", search: "?ws=ws://127.0.0.1:2/ws" }), "ws://127.0.0.1:2/ws");
});

test("resolveUrl: ?ws= is honoured only for loopback ws:// and wss://", () => {
  const page = (ws) => resolveUrl({ protocol: "http:", host: "127.0.0.1:8765", search: "?ws=" + encodeURIComponent(ws) });
  const own = "ws://127.0.0.1:8765/ws";
  for (const ok of ["ws://127.0.0.1:8766/ws", "ws://localhost:8766/ws", "ws://[::1]:8766/ws", "wss://localhost/ws"]) {
    assert.equal(page(ok), ok, ok);
  }
  for (const bad of ["wss://evil.example/ws", "ws://evil.example:8765/ws", "ws://127.0.0.1.evil.example/ws",
    "ws://localhost.evil.example/ws", "ws://192.168.1.5:8765/ws", "http://127.0.0.1:8766/ws",
    "https://127.0.0.1/ws", "javascript:alert(1)", "not a url", "//127.0.0.1:8766/ws"]) {
    assert.equal(page(bad), own, bad);
  }
  assert.equal(resolveUrl({ protocol: "file:", host: "", search: "?ws=wss://evil.example/ws" }), FALLBACK_URL);
  // Unencoded in a real link, too.
  assert.equal(resolveUrl({ protocol: "http:", host: "127.0.0.1:8765", search: "?ws=wss://evil.example/ws" }), own);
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
  assert.equal(ag.setOffset(100), 0, "nothing was sent: the unchanged offset, not the one asked for");
  ag.close();
});

test("setOffset reports the offset in effect: the new one when sent, the old one when not", () => {
  // the offset already in the app comes back, not the one that went nowhere (AG65)
  FakeWS.all = [];
  const off = new AfterglowClient({ WebSocketImpl: FakeWS });
  off.settings = { lyrics_offset_ms: 250 };
  assert.equal(off.setOffset(-50), 250);
  assert.equal(off.lyricsOffsetMs, 250);
  assert.equal(off.setOffset(99999), 250, "clamped or not, unsent is unsent");
  off.close();
  // open again: the value asked for, applied and returned
  const { ag, ws } = make();
  assert.equal(ag.setOffset(-50), -50);
  assert.equal(ag.lyricsOffsetMs, -50);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "set_offset", lyrics_offset_ms: -50 });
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

test("control volume sends the level, clamped, and needs a number", () => {
  const { ag, ws } = make();
  assert.equal(ag.control("volume", 0.4237), true);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "control", action: "volume", level: 0.424 });
  ag.control("volume", 7);
  assert.equal(ws.sent.at(-1).level, 1);
  ag.control("volume", -1);
  assert.equal(ws.sent.at(-1).level, 0);
  const n = ws.sent.length;
  assert.equal(ag.control("volume"), false);
  assert.equal(ag.control("volume", null), false);
  assert.equal(ag.control("volume", "loud"), false);
  assert.equal(ws.sent.length, n);
  ag.close();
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

// ---- position guard ----
const pb = (ws, o) => ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 10000, sampled_at_ms: 0, ...o });
const guarded = (opts) => {
  const r = make(opts);
  r.ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 300000 } });
  return r;
};

test("guard: small backward jitter held, released when caught up", () => {
  const { ag, ws } = guarded();
  pb(ws, {});
  assert.equal(ag.livePositionMs(1000), 11000);
  pb(ws, { position_ms: 10700, sampled_at_ms: 1000 }); // raw 10700, 300 behind
  assert.equal(ag.livePositionMs(1000), 11000);
  assert.equal(ag.guardStats.holds, 1);
  assert.equal(ag.guardStats.lastHoldMs, 300);
  assert.equal(ag.livePositionMs(1200), 11000);
  assert.equal(ag.livePositionMs(1400), 11100);
  assert.equal(ag.positionMs(1000), 10700); // raw stays raw
});

test("guard: big backward jump followed at once", () => {
  const { ag, ws } = guarded();
  pb(ws, {});
  ag.livePositionMs(1000);
  pb(ws, { position_ms: 6000, sampled_at_ms: 1000 });
  assert.equal(ag.livePositionMs(1000), 6000);
});

test("guard: reason seek follows small backward at once", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "tick" });
  ag.livePositionMs(1000);
  pb(ws, { position_ms: 10700, sampled_at_ms: 1000, reason: "seek" });
  assert.equal(ag.livePositionMs(1000), 10700);
});

test("guard: with reason field present, a 5s drop without seek is held", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "tick" });
  ag.livePositionMs(1000);
  pb(ws, { position_ms: 6000, sampled_at_ms: 1000, reason: "tick" });
  assert.equal(ag.livePositionMs(1000), 11000);
});

test("guard: repeat restart near 0 followed", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "tick", position_ms: 200000 });
  ag.livePositionMs(0);
  pb(ws, { position_ms: 300, sampled_at_ms: 100, reason: "tick" });
  assert.equal(ag.livePositionMs(100), 300);
});

test("guard: repeat restart near 0 followed with a large lyrics offset", () => {
  const { ag, ws } = guarded();
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: 2000 });
  pb(ws, { reason: "tick", position_ms: 200000 });
  ag.livePositionMs(0);
  pb(ws, { position_ms: 300, sampled_at_ms: 100, reason: "tick" });
  assert.equal(ag.livePositionMs(100), 2300);
});

test("guard: track change resets", () => {
  const { ag, ws } = guarded();
  pb(ws, {});
  ag.livePositionMs(1000);
  ws.recv({ v: 1, type: "track", track: { id: "b", duration_ms: 300000 } });
  pb(ws, { track_id: "b", position_ms: 10200, sampled_at_ms: 1000 });
  assert.equal(ag.livePositionMs(1000), 10200);
});

test("guard: offset change resets", () => {
  const { ag, ws } = guarded();
  pb(ws, {});
  assert.equal(ag.livePositionMs(1000), 11000);
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: -500 });
  assert.equal(ag.livePositionMs(1000), 10500);
  ag.setOffset(-100);
  assert.equal(ag.livePositionMs(1000), 10900);
});

test("guard: hold never exceeds 2500 ms", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "tick" });
  ag.livePositionMs(0);                       // high 10000
  pb(ws, { position_ms: 9000, sampled_at_ms: 0, playing: false, reason: "tick" });
  pb(ws, { position_ms: 9000, sampled_at_ms: 0, reason: "tick" }); // playing again, raw 9000+now
  assert.equal(ag.livePositionMs(0), 10000);  // behind 1000: hold starts at 0
  pb(ws, { position_ms: 5000, sampled_at_ms: 0, reason: "tick" }); // keeps being behind
  assert.equal(ag.livePositionMs(2500), 10000);
  assert.equal(ag.livePositionMs(2501), 7501); // accepted
});

test("guard: paused backward change is a seek", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "tick" });
  ag.livePositionMs(1000);
  pb(ws, { playing: false, position_ms: 10500, sampled_at_ms: 1000, reason: "pause" });
  assert.equal(ag.livePositionMs(1000), 10500);
});

test("guard: off returns raw positions", () => {
  const { ag, ws } = guarded({ guardPosition: false });
  pb(ws, {});
  assert.equal(ag.livePositionMs(1000), 11000);
  pb(ws, { position_ms: 10700, sampled_at_ms: 1000 });
  assert.equal(ag.livePositionMs(1000), 10700);
  assert.equal(ag.guardStats.holds, 0);
});

// ---- playback.rate and the backend's real reasons ----
test("positionMs advances at playback.rate (1 when absent or not a number)", () => {
  const { ag, ws } = guarded();
  pb(ws, { rate: 1.05 });
  assert.equal(ag.positionMs(1000), 11050);
  pb(ws, { rate: 0.9 });
  assert.equal(ag.positionMs(1000), 10900);
  pb(ws, {});                                    // older backend: no rate
  assert.equal(ag.positionMs(1000), 11000);
  pb(ws, { rate: "fast" });
  assert.equal(ag.positionMs(1000), 11000);
  pb(ws, { rate: null });
  assert.equal(ag.positionMs(1000), 11000);
  pb(ws, { playing: false, rate: 0 });           // paused: unchanged
  assert.equal(ag.positionMs(1000), 10000);
});

test("livePositionMs uses the rate too", () => {
  const { ag, ws } = guarded();
  pb(ws, { rate: 0.9, reason: "adjust" });
  assert.equal(ag.livePositionMs(1000), 10900);
  assert.equal(ag.livePositionMs(2000), 11800);
});

test("guard: a slewed line re-pushed with its rate never holds or steps back", () => {
  const { ag, ws } = guarded();
  // The backend's line: re-anchored every 250 ms at a changing rate,
  // "adjust" on each change, "" on heartbeats.
  const rates = [1, 0.95, 0.9, 0.9, 0.95, 1, 1.05, 1.1, 1.05, 1, 0.97, 1];
  let pos = 10000, at = 0, rate = 1, last = -Infinity;
  pb(ws, { position_ms: pos, sampled_at_ms: at, rate, reason: "" });
  for (let i = 0; i < 48; i++) {
    pos += 250 * rate;
    at += 250;
    rate = rates[i % rates.length];
    pb(ws, { position_ms: Math.round(pos), sampled_at_ms: at, rate, reason: i % 8 === 0 ? "" : "adjust" });
    for (let t = at; t < at + 250; t += 25) {
      const p = ag.livePositionMs(t);
      assert.ok(p >= last, `stepped back at ${t}: ${p} < ${last}`);
      last = p;
    }
  }
  assert.equal(ag.guardStats.holds, 0);
});

test("guard: backward reason adjust (or a heartbeat) is held, seek is followed", () => {
  const { ag, ws } = guarded();
  pb(ws, { rate: 1, reason: "" });
  assert.equal(ag.livePositionMs(1000), 11000);
  pb(ws, { position_ms: 10960, sampled_at_ms: 1000, rate: 1, reason: "adjust" }); // 40 ms behind
  assert.equal(ag.livePositionMs(1000), 11000);
  assert.equal(ag.livePositionMs(1020), 11000);
  assert.equal(ag.livePositionMs(1060), 11020);  // caught up: released
  pb(ws, { position_ms: 9000, sampled_at_ms: 1100, rate: 1, reason: "adjust" }); // 2 s behind
  assert.equal(ag.livePositionMs(1100), 11020);  // held: only a seek goes back
  pb(ws, { position_ms: 9000, sampled_at_ms: 1100, rate: 1, reason: "" });
  assert.equal(ag.livePositionMs(1150), 11020);
  pb(ws, { position_ms: 10500, sampled_at_ms: 1200, rate: 1, reason: "seek" });
  assert.equal(ag.livePositionMs(1200), 10500);
});

test("guard: play and pause only restart the hold timer", () => {
  const { ag, ws } = guarded();
  pb(ws, { reason: "" });
  assert.equal(ag.livePositionMs(1000), 11000);
  pb(ws, { position_ms: 5000, sampled_at_ms: 1000, reason: "adjust" });
  assert.equal(ag.livePositionMs(1000), 11000);   // hold starts at 1000
  assert.equal(ag.livePositionMs(3000), 11000);
  pb(ws, { position_ms: 5500, sampled_at_ms: 3000, reason: "play" }); // reason play, still behind
  assert.equal(ag.livePositionMs(3000), 11000);   // not followed back
  assert.equal(ag.livePositionMs(5400), 11000);   // timer restarted at 3000, not 1000
  assert.equal(ag.livePositionMs(5501), 8001);    // 2500 ms after the restart: accepted

  // A real pause, then a resume a little behind it: the resume is held, not followed.
  const r = guarded();
  pb(r.ws, { reason: "" });
  r.ag.livePositionMs(1000);
  pb(r.ws, { playing: false, position_ms: 11000, sampled_at_ms: 1000, rate: 0, reason: "pause" });
  assert.equal(r.ag.livePositionMs(1500), 11000);
  pb(r.ws, { playing: true, position_ms: 10900, sampled_at_ms: 2000, rate: 1, reason: "play" });
  assert.equal(r.ag.livePositionMs(2000), 11000);
  assert.equal(r.ag.livePositionMs(2150), 11050);
});

// ---- built-in lyrics lead ---------------------------------------------------
const syncedFor = (id, extra = {}) => ({
  v: 1, type: "lyrics", track_id: id, status: "synced", word_synced: false,
  lines: [{ start_ms: 1000, end_ms: 3000, text: "made up line" }], plain: null, ...extra,
});

test("builtInLeadMs: the lead for synced lyrics, 0 for anything else", () => {
  assert.ok(LYRICS_LEAD_MS > 0 && LYRICS_LEAD_MS <= 150);
  assert.equal(builtInLeadMs({ status: "synced", word_synced: true }), LYRICS_LEAD_MS);
  assert.equal(builtInLeadMs({ status: "synced", word_synced: false }), LYRICS_LEAD_MS);
  for (const status of ["loading", "plain", "instrumental", "not_found"]) assert.equal(builtInLeadMs({ status }), 0);
  assert.equal(builtInLeadMs(null), 0);
});

test("livePositionMs adds the built-in lead only while the current track has synced lyrics", () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 60000 } });
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 1000, sampled_at_ms: 5000 });
  assert.equal(ag.livePositionMs(5500), 1500); // no lyrics yet: nothing to lead
  ws.recv({ v: 1, type: "lyrics", track_id: "a", status: "loading", lines: [], plain: null });
  assert.equal(ag.livePositionMs(5500), 1500);
  ws.recv(syncedFor("a"));
  assert.equal(ag.builtInLeadMs, LYRICS_LEAD_MS);
  assert.equal(ag.livePositionMs(5500), 1500 + LYRICS_LEAD_MS);
  assert.equal(ag.positionMs(5500), 1500); // the song position itself is untouched
  ws.recv(syncedFor("old")); // lyrics of another track: not used
  assert.equal(ag.builtInLeadMs, 0);
});

test("the user's offset is a fine adjustment on top of the built-in lead", () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 60000 } });
  ws.recv(syncedFor("a", { word_synced: true }));
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 10000, sampled_at_ms: 0 });
  assert.equal(ag.lyricsShiftMs, LYRICS_LEAD_MS);
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: -150 });
  assert.equal(ag.lyricsShiftMs, LYRICS_LEAD_MS - 150);
  assert.equal(ag.livePositionMs(0), 10000 + LYRICS_LEAD_MS - 150);
  ws.recv({ v: 1, type: "settings", lyrics_offset_ms: 0 });
  assert.equal(ag.livePositionMs(0), 10000 + LYRICS_LEAD_MS); // offset 0 = the built-in default
  assert.equal(ag.lyricsOffsetMs, 0); // the slider value itself is not changed
});

test("guard: synced lyrics arriving mid-song move the lyric position forward, never hold", () => {
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 60000 } });
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 10000, sampled_at_ms: 0, reason: "" });
  assert.equal(ag.livePositionMs(0), 10000);
  ws.recv(syncedFor("a"));
  assert.equal(ag.livePositionMs(10), 10010 + LYRICS_LEAD_MS);
  assert.equal(ag.guardStats.holds, 0);
});

test("guard: a seek's small re-report labelled adjust is held, not replayed", () => {
  // The backend labels Apple Music's re-report of a seek ~0.4-0.6 s earlier
  // "adjust" (afterglow/clock.py SEEK_REREPORT_MS): the lyrics wait for it.
  const { ag, ws } = make();
  ws.recv({ v: 1, type: "track", track: { id: "a", duration_ms: 300000 } });
  ws.recv(syncedFor("a"));
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 60000, sampled_at_ms: 0, reason: "seek" });
  const atSeek = ag.livePositionMs(500);
  ws.recv({ v: 1, type: "playback", track_id: "a", playing: true, position_ms: 59870, sampled_at_ms: 500, reason: "adjust" });
  assert.equal(ag.livePositionMs(500), atSeek); // held, not 630 ms back
  assert.equal(ag.livePositionMs(1200), 59870 + 700 + LYRICS_LEAD_MS); // caught up and moving again
});
test("song timing changes the lyric position for that track only", () => {
  const ag = new AfterglowClient({ autoConnect: false });
  const song_key = "paper band\nfolded sky";
  ag._handle({ type: "track", track: { id: "made-up", song_key } });
  ag._handle({ type: "settings", lyrics_offset_ms: 200, song_offsets_ms: { [song_key]: 500 } });
  assert.equal(ag.livePositionMs(), ag.builtInLeadMs + 700);
  assert.equal(ag.lyricsOffsetMs, 200);
  ag._handle({ type: "track", track: { id: "another", song_key: "paper band\nwindow lights" } });
  assert.equal(ag.livePositionMs(), ag.builtInLeadMs + 200);
});

test("setSingerLevel sends rounded, clamped singer_level with no enabled field when karaoke is available", () => {
  const { ag, ws } = make();
  assert.equal(ag.setSingerLevel(40), false, "not available yet");
  assert.equal(ws.sent.length, 0);
  ws.recv({ v: 1, type: "karaoke", available: false, enabled: false, state: "off", singer_level: 50 });
  assert.equal(ag.setSingerLevel(40), false, "still unavailable");
  ws.recv({ v: 1, type: "karaoke", available: true, enabled: true, state: "on", singer_level: 50 });
  assert.equal(ag.setSingerLevel(40), true);
  assert.deepEqual(ws.sent.at(-1), { v: 1, type: "set_karaoke", singer_level: 40 });
  assert.equal("enabled" in ws.sent.at(-1), false);
  assert.equal(ag.setSingerLevel(42.6), true);
  assert.equal(ws.sent.at(-1).singer_level, 43);
  assert.equal(ag.setSingerLevel(-15), true);
  assert.equal(ws.sent.at(-1).singer_level, 0);
  assert.equal(ag.setSingerLevel(150), true);
  assert.equal(ws.sent.at(-1).singer_level, 100);
  assert.equal(ag.setSingerLevel("35"), true);
  assert.equal(ws.sent.at(-1).singer_level, 35);
  const n = ws.sent.length;
  for (const bad of [NaN, Infinity, -Infinity, null, undefined, true, false, "", "   ", "loud"]) {
    assert.equal(ag.setSingerLevel(bad), false, `rejects ${String(bad)}`);
  }
  assert.equal(ws.sent.length, n);
  ws.drop();
  assert.equal(ag.setSingerLevel(20), false, "disconnected");
  ag.close();
});
