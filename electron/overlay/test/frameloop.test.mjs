// How often a glow page writes a frame, and what it leaves out: the page follows the
// beat (springs of 100-300 ms) at OUT_RATE updates a second instead of the screen's
// 60-240, a beat on screen takes every screen frame so its flare and wave are never
// stepped over, and a frame whose rounded values are the ones already on screen writes
// nothing at all. The rules live in glow.mjs so they can be held still here:
// OutputPacer (when the next update may happen), GlowModel.beatLive (when a beat needs
// every frame) and frameLook / frameKey (what one update writes, rounded to what the
// screen can tell apart).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OUT_RATE, MIN_OUT_RATE, MAX_OUT_RATE, outRate, OutputPacer, DEFAULTS,
  frameLook, frameKey, LOOK_FIELDS, opacityByte, opacityCss,
  pulseLayers, ambientLayers, springStep, easeInOut, GlowModel,
} from "../renderer/glow.mjs";

// The model's output for a page, with the fields frameLook reads.
const out = (over = {}) => ({
  visibility: 1, gain: 1, brightness: 0.6, flare: 0, wave: 0,
  weights: [1, 0], palettes: [["#ff0000", "#00ff00", "#0000ff"], null],
  orbit: 0, drift: 0, ambient: 0, reduced: false,
  phase: 0.25, driftPos: 0, speed: 1,
  ...over,
});

// The page's loop: a screen frame every `frameMs`, and an update at the first one the
// pacer says is due (overlay.mjs waits for that time, then takes the next rAF).
// Returns the times it wrote a frame.
function runLoop(pacer, ms, frameMs = 1000 / 60) {
  const at = [];
  for (let now = 0; now < ms; now += frameMs) {
    if (!pacer.due(now)) continue;
    pacer.mark(now);
    at.push(now);
  }
  return at;
}

const gapMs = (at) => (at[at.length - 1] - at[0]) / (at.length - 1);
const perSecond = (at) => 1000 / gapMs(at);
const minGap = (at) => Math.min(...at.slice(1).map((t, i) => t - at[i]));

// -- the rate ------------------------------------------------------------------------
test("a glow page updates OUT_RATE (20) times a second by default", () => {
  assert.equal(OUT_RATE, 20);
  const pacer = new OutputPacer();
  assert.equal(pacer.rateHz, OUT_RATE);
  assert.equal(pacer.intervalMs, 50);
  const at = runLoop(pacer, 10_000);
  assert.ok(Math.abs(perSecond(at) - 20) < 0.05, `${perSecond(at).toFixed(2)} a second`);
  assert.ok(minGap(at) >= 49, "never closer together than the interval");
});

test("the cap holds on a 60, a 144 and a 240 Hz screen", () => {
  for (const hz of [60, 144, 240]) {
    const at = runLoop(new OutputPacer(20), 4000, 1000 / hz);
    assert.ok(minGap(at) >= 49, `${hz} Hz: two updates ${minGap(at).toFixed(2)} ms apart`);
    // At most the cap; a screen whose frames do not line up with 50 ms keeps a few
    // updates back (144 Hz: 55.6 ms apart, 18 a second), never more.
    const ps = perSecond(at);
    assert.ok(ps <= 20.5 && ps > 17, `${hz} Hz: ${ps.toFixed(2)} a second`);
  }
  // Half a second of 60 Hz frames is 30 screen frames and 10 updates.
  assert.equal(runLoop(new OutputPacer(20), 500).length, 10);
});

test("other rates: 60 means every screen frame, 15 means every fourth", () => {
  assert.ok(Math.abs(gapMs(runLoop(new OutputPacer(60), 2000)) - 1000 / 60) < 0.01);
  assert.ok(Math.abs(gapMs(runLoop(new OutputPacer(20), 4000)) - 50) < 0.05);
  assert.ok(Math.abs(gapMs(runLoop(new OutputPacer(15), 4000)) - 66.68) < 0.05);
});

test("the rate falls between MIN_OUT_RATE and MAX_OUT_RATE, whatever it is told", () => {
  for (const [given, want] of [
    [undefined, OUT_RATE], [null, OUT_RATE], ["", OUT_RATE], ["fast", OUT_RATE], [0, OUT_RATE], [-3, OUT_RATE],
    [1, MIN_OUT_RATE], ["15", 15], [20, 20], [59.5, 59.5], [1000, MAX_OUT_RATE], [Infinity, OUT_RATE],
  ]) {
    assert.equal(outRate(given), want, `?rate=${String(given)}`);
  }
  assert.equal(new OutputPacer(1).intervalMs, 1000 / MIN_OUT_RATE);
});

test("an update is never due early, and a forced one does not slow the cadence", () => {
  const pacer = new OutputPacer();
  assert.ok(pacer.due(0), "the first frame is due at once");
  pacer.mark(1000);
  assert.equal(pacer.waitMs(1000), 49);
  assert.equal(pacer.due(1048), false);
  assert.equal(pacer.due(1049), true);
  // A beat, a settings change or a resize writes a frame off the beat ...
  pacer.mark(1010);
  // ... and the next one is one interval after that frame, not after the beat.
  assert.equal(pacer.due(1058), false);
  assert.equal(pacer.due(1059), true);
  assert.equal(pacer.setRate(30), 30);
  assert.equal(pacer.intervalMs, 1000 / 30);
});

// -- fewer frames, the same speed ----------------------------------------------------
test("a coarser step is the same spring: one 50 ms step is three 16.7 ms ones", () => {
  for (const spring of [DEFAULTS.spring, DEFAULTS.flareSpring, DEFAULTS.waveSpring, DEFAULTS.pushSpring]) {
    let one = { x: 0, v: 0 };
    one = springStep(one, 1, 50, spring);
    let three = { x: 0, v: 0 };
    for (let i = 0; i < 3; i++) three = springStep(three, 1, 50 / 3, spring);
    assert.ok(Math.abs(one.x - three.x) < 1e-9, `x ${one.x} vs ${three.x}`);
    assert.ok(Math.abs(one.v - three.v) < 1e-9, `v ${one.v} vs ${three.v}`);
  }
});

test("an update rate of 20 does not slow the glow down", () => {
  const fade = (stepMs, ms) => {
    const m = new GlowModel({ style: "pulse" });
    m.setConnected(true, 0);
    m.setTrack({ id: "t1", title: "Made Up", palette: ["#ff0000", "#00ff00", "#0000ff"] }, 0);
    m.setPlayback(true, 0);
    let last = m.step(0);
    for (let t = stepMs; t <= ms; t += stepMs) last = m.step(t);
    return last;
  };
  // The fade in takes fadeInMs whatever the step: half of it is half shown.
  const at20 = fade(50, 300);
  const at60 = fade(1000 / 60, 300);
  assert.ok(Math.abs(at20.visibility - easeInOut(0.5)) < 1e-6, String(at20.visibility));
  assert.ok(Math.abs(at20.visibility - at60.visibility) < 1e-6);
  // ... and the comet is as far round the perimeter after the same time.
  assert.ok(Math.abs(at20.phase - at60.phase) < 0.01, `${at20.phase} vs ${at60.phase}`);
});

// -- a beat at every rate ------------------------------------------------------------
// The beat is the one thing a cap can step over: its flare is held for 80 ms and its
// wave runs from 40 to 150 ms after it, so a page that only looked every 200 ms would
// see next to nothing of a beat landing just after an update. Two rules keep a beat's
// values the ones the screen's own rate shows, whatever the cap:
//
//   the beat's own time  the interval a beat landed in is cut at that beat (GlowModel
//                        .step), so its flare, wave and push start there and the first
//                        value after a beat depends on how long the beat has been there,
//                        not on when the page last looked.
//   the burst            a beat on screen takes every screen frame — out.beatLive, for
//                        beatShowMs at least and afterwards until its springs have
//                        settled — and the cap takes over again once it is over.
//
// The springs are solved exactly (springStep), so an interval takes the same curve
// however it is cut up.

const TRACK = Object.freeze({ id: "t1", title: "Made Up", palette: ["#ff0000", "#00ff00", "#0000ff"], color: "#ff0000" });

// When a page at `rate` writes its frames with nothing forcing one: the intervals a beat
// can land inside.
const updateTimes = (rate, ms = 2000) => runLoop(new OutputPacer(rate), ms);

// One glow page at `rate`: screen frames every 1/hz, and a frame written at the first
// screen frame the loop wants one at — at once after a forced one (a beat, a settings
// change), otherwise one interval after the last update. Its beat lands at `beatMs`, an
// absolute time on the model's clock, so a page at another rate can be given the very
// same beat.
function runPage(rate, { hz = 60, ms = 1600, beatMs = 700, style = "orbit" } = {}) {
  const frameMs = 1000 / hz;
  const pacer = new OutputPacer(rate);
  const m = new GlowModel({ style });
  m.setConnected(true, 0);
  m.setTrack(TRACK, 0);
  m.setPlayback(true, 0);
  const writes = [];
  let next = 0;        // when the loop wants its next frame (Infinity: it rests)
  let audioAt = 0;
  let beatSent = false;
  for (let t = 0; t <= ms; t += frameMs) {
    // The feed's audio, 30 a second. The level moves as music's does, so the page keeps
    // its cadence between beats (a level that never moved would settle and rest).
    for (; audioAt + 30 <= t; audioAt += 30) m.setAudio({ level: 0.45 + 0.1 * Math.sin(audioAt / 300) }, audioAt);
    if (!beatSent && t >= beatMs) {
      m.setAudio({ level: 0.5, beat: true }, beatMs); // the beat's own time, between two frames
      beatSent = true;
      next = t;    // wake(true): the next screen frame, whatever the cap
    }
    if (t + 1e-9 < next) continue;
    pacer.mark(t);
    const out = m.step(t);
    writes.push({ t, out, look: frameLook(out) });
    // wake(out.beatLive) while the beat is still moving; the loop rests when settled.
    next = out.settled ? Infinity : out.beatLive ? t + 1e-6 : t + pacer.intervalMs - 1;
  }
  return { writes, beatMs };
}

const between = (writes, from, to = Infinity) => writes.filter((w) => w.t > from && w.t <= to);
const peakOf = (writes, key) => Math.max(...writes.map(key));
const gapsOf = (writes) => writes.slice(1).map((w, i) => w.t - writes[i].t);
// The last frame a page wrote with the beat on screen: where its burst ends.
const burstEnd = (writes) => peakOf(writes.filter((w) => w.out.beatLive), (w) => w.t);

test("a beat starts on its own time, wherever it lands inside a capped interval", () => {
  // The whole trajectory has to be the uncapped one: every value a capped page writes, at
  // the time it writes it, is the value a page at the screen's own rate writes at that
  // time. 60 updates a second is the rate the look was drawn at before the cap, and the
  // reference here; both pages sample the same screen frames, so the values are compared
  // frame for frame.
  for (const rate of [5, 20, 60]) {
    const interval = 1000 / rate;
    const updates = updateTimes(rate);
    // Just after the update before the beat, the middle of its interval, and 1 ms before
    // the next update: a beat arriving anywhere in the interval, at every rate.
    for (const offset of [1, interval / 2, interval - 1]) {
      const beatMs = updates[4] + offset;
      const ref = runPage(60, { beatMs });
      const run = runPage(rate, { beatMs });
      const after = (writes) => writes.filter((w) => w.t > beatMs);
      const refPeak = {
        flare: peakOf(after(ref.writes), (w) => Math.abs(w.out.flare)),
        wave: peakOf(after(ref.writes), (w) => Math.abs(w.out.wave)),
        speed: peakOf(after(ref.writes), (w) => Math.abs(w.out.speed - 1)),
      };
      // What the capped page has to reach: a real flare, a real wave, a real push. The
      // wave peaks at about 0.95 between two screen frames, so its sampled peak is a
      // little short of that wherever the beat sits in the frame.
      assert.ok(refPeak.flare > 0.9 && refPeak.wave > 0.85 && refPeak.speed > 0.5,
        `rate ${rate}: the reference beat is a real one (flare ${refPeak.flare.toFixed(2)}, wave ${refPeak.wave.toFixed(2)}, speed ${refPeak.speed.toFixed(2)})`);
      const refOut = new Map(ref.writes.map((w) => [w.t, w.out]));
      let compared = 0;
      for (const w of after(run.writes)) {
        const r = refOut.get(w.t);
        assert.ok(r, `rate ${rate}, beat +${offset} ms: no reference frame at ${w.t.toFixed(1)} ms`);
        const at = `${(w.t - beatMs).toFixed(1)} ms after the beat`;
        assert.ok(Math.abs(w.out.flare - r.flare) <= 0.02 * refPeak.flare,
          `rate ${rate}, beat +${offset} ms: the flare ${at} is ${w.out.flare.toFixed(3)}, 60 a second has ${r.flare.toFixed(3)}`);
        assert.ok(Math.abs(w.out.wave - r.wave) <= 0.02 * refPeak.wave,
          `rate ${rate}, beat +${offset} ms: the wave ${at} is ${w.out.wave.toFixed(3)}, 60 a second has ${r.wave.toFixed(3)}`);
        assert.ok(Math.abs(w.out.speed - r.speed) <= 0.02 * refPeak.speed,
          `rate ${rate}, beat +${offset} ms: the orbit speed ${at} is ${w.out.speed.toFixed(3)}, 60 a second has ${r.speed.toFixed(3)}`);
        compared++;
      }
      assert.ok(compared >= 20, `rate ${rate}, beat +${offset} ms: only ${compared} frames compared`);
    }
  }
});

test("a beat just after a frame flares and waves the same at every update rate", () => {
  // A beat landing a millisecond after an update is the worst case for a capped page: the
  // frame after it is the page's own, whatever the cap. 60 is the reference.
  const at60 = runPage(60, { beatMs: updateTimes(60)[4] + 1, style: "pulse" });
  const ref = between(at60.writes, at60.beatMs);
  const refFlare = peakOf(ref, (w) => w.out.flare);
  const refWave = peakOf(ref, (w) => w.out.wave);
  const refByte = peakOf(ref, (w) => w.look.flare);
  // What the other rates have to reach: a real flare, a real wave, and the widest
  // layer lit (pulse's flare layer is 0.8 of the wave).
  assert.ok(refFlare > 0.9, `the reference flare peaks at ${refFlare.toFixed(3)}`);
  assert.ok(refWave > 0.9, `the reference wave peaks at ${refWave.toFixed(3)}`);
  assert.ok(refByte > 150, `the flare layer lights: ${refByte} of 255`);
  for (const rate of [5, 10, 15, 20, 30, 45]) {
    const run = runPage(rate, { beatMs: updateTimes(rate)[4] + 1, style: "pulse" });
    const after = between(run.writes, run.beatMs);
    const flare = peakOf(after, (w) => w.out.flare);
    const wave = peakOf(after, (w) => w.out.wave);
    const byte = peakOf(after, (w) => w.look.flare);
    assert.ok(Math.abs(flare - refFlare) <= 0.02 * refFlare,
      `rate ${rate}: the flare peaks at ${flare.toFixed(3)}, 60 at ${refFlare.toFixed(3)}`);
    assert.ok(Math.abs(wave - refWave) <= 0.02 * refWave,
      `rate ${rate}: the wave peaks at ${wave.toFixed(3)}, 60 at ${refWave.toFixed(3)}`);
    assert.ok(Math.abs(byte - refByte) <= 2,
      `rate ${rate}: the flare layer reaches ${byte} of 255, 60 ${refByte}`);
  }
});

test("a beat is drawn on every screen frame, then the cap is back", () => {
  for (const rate of [5, 20]) {
    const run = runPage(rate, { ms: 2400, beatMs: 400 });
    const end = burstEnd(run.writes);
    // Every screen frame while the beat is on screen: no gap longer than one, and the
    // flare's rise and the wave's arrival are all there (a capped page would show two
    // or three frames of the whole beat).
    const beat = between(run.writes, run.beatMs - 1, end);
    assert.ok(beat.length >= 17, `rate ${rate}: ${beat.length} frames in the beat`);
    assert.ok(Math.max(...gapsOf(beat)) <= 1000 / 60 + 0.01,
      `rate ${rate}: frames ${Math.max(...gapsOf(beat)).toFixed(1)} ms apart at most`);
    // The whole wave is inside the burst: it peaks about 155 ms after the beat.
    const waveWindow = between(run.writes, run.beatMs + DEFAULTS.waveDelayMs, run.beatMs + DEFAULTS.waveDelayMs + DEFAULTS.waveHoldMs);
    assert.ok(waveWindow.length >= 6, `rate ${rate}: ${waveWindow.length} frames in the wave's window`);
    assert.ok(peakOf(waveWindow, (w) => w.out.wave) > 0.85,
      `rate ${rate}: the wave arrives inside it (${peakOf(waveWindow, (w) => w.out.wave).toFixed(3)} of its 0.95 peak)`);
    // ... and after it the page is back at its rate: a second of the cap.
    const second = between(run.writes, end, end + 1000);
    assert.equal(second.length, rate, `rate ${rate}: ${second.length} frames in the second after the beat`);
    assert.ok(Math.min(...gapsOf(second)) >= 1000 / rate - 1,
      `rate ${rate}: frames ${Math.min(...gapsOf(second)).toFixed(1)} ms apart at the cap`);
  }
});

test("the beat keeps every screen frame until all of it has settled, push included", () => {
  // The timed windows end at 150 ms; the springs after them hold the rest, and the push
  // outlasts both. The burst has to outlast all of it — a beat cut off in the middle
  // drops from a lit flare layer, or from a comet at 6 % over its base speed, to nothing
  // in one cap interval — and no more than that: it ends when the beat's springs are
  // within a small epsilon of rest, and beatSettleMs is the bound.
  const windows = Math.max(DEFAULTS.flareHoldMs, DEFAULTS.pushHoldMs, DEFAULTS.waveDelayMs + DEFAULTS.waveHoldMs);
  assert.ok(DEFAULTS.beatShowMs > windows, `beatShowMs ${DEFAULTS.beatShowMs} > ${windows}`);
  assert.ok(DEFAULTS.beatSettleMs > DEFAULTS.beatShowMs, `beatSettleMs ${DEFAULTS.beatSettleMs} bounds the burst`);
  // Is a beat's flare, wave or push still moving, as beatLive judges it?
  const moving = (m) => {
    const full = { flare: m.beatGain, wave: m.beatGain, push: DEFAULTS.pushAmount * m.beatGain };
    const away = (s, amp) => Math.abs(s.x) > DEFAULTS.beatRestEps * amp || Math.abs(s.v) > DEFAULTS.beatRestSlope * amp;
    return away(m.flare, full.flare) || away(m.wave, full.wave) || away(m.push, full.push);
  };
  const frameMs = 1000 / 60;
  for (const style of ["orbit", "pulse"]) {
    for (const sensitivity of [0.2, 0.35, DEFAULTS.beatSensitivity, 1]) {
      const m = new GlowModel({ style });
      m.setConnected(true, 0);
      m.setTrack(TRACK, 0);
      m.setPlayback(true, 0);
      m.setBeatSensitivity(sensitivity);
      m.setAudio({ level: 0.5 }, 0);
      const beat = 500;
      let firstLive = null;
      let lastLive = null;
      let deadAt = null;
      let speedAtShow = null;
      let out;
      for (let t = 0; t <= beat + DEFAULTS.beatSettleMs + 200; t += frameMs) {
        m.setAudio({ level: 0.5, beat: t >= beat && t < beat + frameMs }, t);
        out = m.step(t);
        const since = t - beat;
        if (since > 0 && Math.abs(since - DEFAULTS.beatShowMs) < frameMs / 2) speedAtShow = out.speed;
        // The page takes every screen frame exactly while this is true.
        if (out.beatLive) {
          firstLive ??= since;
          lastLive = since;
        } else if (lastLive !== null && deadAt === null) {
          deadAt = since;
        }
      }
      const where = `${style} at sensitivity ${sensitivity}`;
      assert.ok(firstLive !== null && firstLive < frameMs, `${where}: live at once, at ${String(firstLive)} ms`);
      // The push is still moving when the instant 300 ms burst would have ended, which is
      // why the burst no longer ends there.
      const eps = DEFAULTS.beatRestEps * DEFAULTS.pushAmount * m.beatGain;
      assert.ok(Math.abs(speedAtShow - 1) > eps,
        `${where}: the speed is only ${(Math.abs(speedAtShow - 1) / eps).toFixed(1)} eps from rest at beatShowMs`);
      assert.ok(lastLive > DEFAULTS.beatShowMs + 2 * frameMs, `${where}: live until ${lastLive.toFixed(1)} ms`);
      // It ended because the beat had settled, not because the bound ran out ...
      assert.ok(lastLive < DEFAULTS.beatSettleMs - frameMs, `${where}: over by ${deadAt.toFixed(1)} ms, inside the bound`);
      assert.equal(moving(m), false, `${where}: every beat spring is within ${DEFAULTS.beatRestEps} of rest`);
      assert.ok(Math.abs(m.push.x) <= eps, `${where}: the speed is within ${eps.toFixed(3)} of base`);
      // ... and once it is over, the cap is what draws the rest: a frame a cap interval
      // later changes no beat value by more than a couple of opacity steps.
      const { flare: flareOut, wave: waveOut, speed: speedOut } = out;
      out = m.step(m.lastMs + 1000 / 20);
      assert.ok(Math.abs(out.flare - flareOut) < 0.02 && Math.abs(out.wave - waveOut) < 0.02,
        `${where}: the flare and the wave move ${Math.abs(out.flare - flareOut).toFixed(3)} in a capped interval`);
      assert.ok(Math.abs(out.speed - speedOut) < 0.02,
        `${where}: the speed moves ${Math.abs(out.speed - speedOut).toFixed(3)} in a capped interval`);
    }
  }
  // Ambient has no beat flashes and reduced motion has nothing to show: those pages
  // keep their cap (ambient's edge shimmer runs in CSS on the compositor).
  for (const [style, reduced] of [["ambient", false], ["pulse", true], ["orbit", true]]) {
    const m = new GlowModel({ style });
    m.setConnected(true, 0);
    m.setTrack(TRACK, 0);
    m.setPlayback(true, 0);
    m.setReducedMotion(reduced);
    m.setAudio({ level: 0.5, beat: true }, 0);
    assert.equal(m.step(10).beatLive, false, `${style}${reduced ? " reduced" : ""}: no beat frames`);
  }
});

test("the page asks the model whether a beat is still on screen", () => {
  // The loop rule itself lives in overlay.mjs: while a beat is on screen the next
  // frame is forced, whatever the pacer says.
  const js = readFileSync(new URL("../renderer/overlay.mjs", import.meta.url), "utf8");
  assert.match(js, /if \(!out\.settled\) \{\s*wake\(out\.beatLive\);/,
    "a frame after a beat goes uncapped until the beat is done");
});

// -- the same picture ----------------------------------------------------------------
test("frameLook writes the look the formulas describe, as bytes", () => {
  // Orbit at rest: the border stays softly lit (0.4 + 0.15 * brightness).
  const orbit = frameLook(out({ brightness: 0.6, orbit: 1 }));
  assert.equal(orbit.core, 125); // 0.4 + 0.15 * 0.6 = 0.49
  assert.equal(orbit.vis, 255);
  assert.equal(orbit.w0, 255);
  assert.equal(orbit.w1, 0);
  assert.equal(orbit.xfade, false);
  assert.equal(orbit.empty1, true, "the second palette is not on screen");

  // Pulse: the layer opacities are pulseLayers', unchanged by the frame's rounding.
  const pulseOut = out({ brightness: 0.42, flare: 0.8, wave: 0.3 });
  const pl = pulseLayers(pulseOut);
  const pulse = frameLook(pulseOut);
  assert.equal(pulse.core, opacityByte(pl.core));
  assert.equal(pulse.halo, opacityByte(pl.halo));
  assert.equal(pulse.bloom, opacityByte(pl.bloom));
  assert.equal(pulse.flare, opacityByte(pl.flare));

  // Ambient at rest: the ambient layers' steady level.
  const al = ambientLayers(out({ brightness: 0.6 }));
  const amb = frameLook(out({ brightness: 0.6, ambient: 1 }));
  assert.equal(amb.acore, opacityByte(al.core));
  assert.equal(amb.ahalo, opacityByte(al.halo));
  assert.equal(amb.abloom, opacityByte(al.bloom));

  // Drift draws its own strips, so the ring's layers have no palette to show.
  const drift = frameLook(out({ drift: 1 }));
  assert.equal(drift.drift, 255);
  assert.equal(drift.core, 0);
  assert.equal(drift.empty0, true, "the border layers are dark while drift is alone");

  // Faded out, and reduced motion: the flags the page turns into classes.
  const off = frameLook(out({ visibility: 0, gain: 0.5 }));
  assert.equal(off.off, true);
  assert.equal(off.vis, 0);
  assert.equal(frameLook(out({ reduced: true })).reduced, true);
});

test("the same values are the same key, and a frame that changes nothing is skipped", () => {
  const a = frameLook(out());
  assert.equal(frameKey(frameLook(out())), frameKey(a));

  // Motion is not part of the look: the comets and the drift line keep moving while
  // the look holds, and the page writes their positions separately.
  const moved = frameLook(out({ phase: 0.7, driftPos: 0.31, speed: 1.9 }));
  assert.equal(frameKey(moved), frameKey(a), "a moved comet is not a new look");

  // A step the screen cannot show (less than half a byte) is no new picture ...
  assert.equal(frameKey(frameLook(out({ visibility: 0.999 }))), frameKey(a));
  // ... one byte is.
  assert.notEqual(frameKey(frameLook(out({ visibility: 0.99 }))), frameKey(a));
  assert.notEqual(frameKey(frameLook(out({ brightness: 0.61 }))), frameKey(a));
  assert.notEqual(frameKey(frameLook(out({ orbit: 1 }))), frameKey(a));
});

test("the key covers every value the look writes (nothing can be left out of it)", () => {
  const look = frameLook(out());
  assert.deepEqual(Object.keys(look).sort(), [...LOOK_FIELDS].sort());
  // Each field on its own makes a different key: a forgotten one would skip frames
  // that do change the picture.
  for (const name of LOOK_FIELDS) {
    const v = look[name];
    const other = typeof v === "boolean" ? !v : v === 255 ? 254 : 255;
    assert.notEqual(frameKey({ ...look, [name]: other }), frameKey(look), `${name} is part of the key`);
  }
});

test("an opacity is written as the byte the compositor can tell apart", () => {
  assert.equal(opacityByte(-1), 0);
  assert.equal(opacityByte(0), 0);
  assert.equal(opacityByte(1), 255);
  assert.equal(opacityByte(2), 255);
  assert.equal(opacityByte(0.5), 128);
  assert.equal(opacityCss(255), "1.0000");
  assert.equal(opacityCss(0), "0.0000");
  assert.equal(opacityCss(128), "0.5020");
});
