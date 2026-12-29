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
} from "../../../web/shared/overlay/glow.mjs";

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
//   the burst            a beat on screen takes every screen frame for a fixed
//                        beatShowMs — long enough for the flare and the wave, which have
//                        both settled by then — and the cap takes over again at once.
//                        Orbit's push is still easing at that point; the cap draws the
//                        rest of it, from the exact values the burst left.
//
// The springs are solved exactly (springStep), so an interval takes the same curve
// however it is cut up.

const TRACK = Object.freeze({ id: "t1", title: "Made Up", palette: ["#ff0000", "#00ff00", "#0000ff"], color: "#ff0000" });

// When a page at `rate` writes its frames with nothing forcing one: the intervals a beat
// can land inside.
const updateTimes = (rate, ms = 2000) => runLoop(new OutputPacer(rate), ms);

// One glow page at `rate`: screen frames every 1/hz, and a frame written at the first
// screen frame the loop wants one at — at once after a forced one (a beat, a settings
// change), otherwise one interval after the last update. Its first beat lands at
// `beatMs`, an absolute time on the model's clock, so a page at another rate can be given
// the very same beat; `beatEveryMs` repeats it (120 BPM is every 500 ms).
function runPage(rate, { hz = 60, ms = 1600, beatMs = 700, beatEveryMs = 0, style = "orbit" } = {}) {
  const frameMs = 1000 / hz;
  const pacer = new OutputPacer(rate);
  const m = new GlowModel({ style });
  m.setConnected(true, 0);
  m.setTrack(TRACK, 0);
  m.setPlayback(true, 0);
  const writes = [];
  let next = 0;                    // when the loop wants its next frame (Infinity: it rests)
  let audioAt = 0;
  let beatAt = beatMs;             // the next beat's own time (Infinity: no more)
  const beatStep = beatEveryMs > 0 ? beatEveryMs : Infinity;
  for (let t = 0; t <= ms; t += frameMs) {
    // The feed's audio, 30 a second. The level moves as music's does, so the page keeps
    // its cadence between beats (a level that never moved would settle and rest).
    for (; audioAt + 30 <= t; audioAt += 30) m.setAudio({ level: 0.45 + 0.1 * Math.sin(audioAt / 300) }, audioAt);
    if (t >= beatAt) {
      m.setAudio({ level: 0.5, beat: true }, beatAt); // the beat's own time, between two frames
      beatAt += beatStep;
      next = t;    // wake(true): the next screen frame, whatever the cap
    }
    if (t + 1e-9 < next) continue;
    pacer.mark(t);
    const out = m.step(t);
    writes.push({ t, out, look: frameLook(out) });
    // wake(out.beatLive) while the beat is on screen; the loop rests when settled.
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
      // Long enough for the burst and a good stretch of the cap after it.
      const ref = runPage(60, { beatMs, ms: 2400 });
      const run = runPage(rate, { beatMs, ms: 2400 });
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

test("the burst ends at beatShowMs, with the beat's flare and wave settled", () => {
  // The burst is a fixed 300 ms, not "until the beat has settled". Everything the beat
  // shows inside a screen frame is done by then: the timed windows end at 150 ms and the
  // flare and the wave have both settled by about 280 ms, so the cap takes over on a beat
  // that is at rest. Orbit's push is not — it keeps easing for a few hundred ms more — and
  // that is accepted: the cap draws the rest of it, and every value it draws is still the
  // exact one at that instant, because the beat is integrated from its own arrival time.
  // Waiting for the push would leave a page uncapped for good at 120 BPM (the next beat
  // arrives 500 ms in), which is the cost the cap exists to avoid.
  const windows = Math.max(DEFAULTS.flareHoldMs, DEFAULTS.pushHoldMs, DEFAULTS.waveDelayMs + DEFAULTS.waveHoldMs);
  assert.ok(DEFAULTS.beatShowMs > windows, `beatShowMs ${DEFAULTS.beatShowMs} > ${windows}`);
  const frameMs = 1000 / 60;
  for (const style of ["orbit", "pulse"]) {
    for (const sensitivity of [0.2, 0.35, DEFAULTS.beatSensitivity, 1]) {
      const m = new GlowModel({ style });
      m.setConnected(true, 0);
      m.setTrack(TRACK, 0);
      m.setPlayback(true, 0);
      m.setBeatSensitivity(sensitivity);
      m.setAudio({ level: 0.5 }, 0);
      // The beat arrives at its own time, between two screen frames, as the feed's does.
      const beat = 500;
      let sent = false;
      let firstLive = null;
      let lastLive = null;
      let deadAt = null;
      let pushAtEnd = null;
      let peakFlare = 0;
      let peakWave = 0;
      let atEnd = null;
      let out;
      for (let t = 0; t <= beat + DEFAULTS.beatShowMs + 300; t += frameMs) {
        if (!sent && t >= beat) {
          m.setAudio({ level: 0.5, beat: true }, beat);
          sent = true;
        } else {
          m.setAudio({ level: 0.5 }, t);
        }
        out = m.step(t);
        const since = t - beat;
        if (since >= 0) {
          peakFlare = Math.max(peakFlare, Math.abs(out.flare));
          peakWave = Math.max(peakWave, Math.abs(out.wave));
        }
        // The page takes every screen frame exactly while this is true.
        if (out.beatLive) {
          firstLive ??= since;
          lastLive = since;
        } else if (lastLive !== null && deadAt === null) {
          // The first frame the cap draws again: the beat has to look finished by then.
          deadAt = since;
          atEnd = out;
          pushAtEnd = m.push.x;
        }
      }
      const where = `${style} at sensitivity ${sensitivity}`;
      const gain = m.beatGain;
      assert.ok(firstLive !== null && firstLive <= 0.5 * frameMs, `${where}: live at once, at ${String(firstLive)} ms`);
      // The burst covers beatShowMs and stops there: not a frame short, not a frame long.
      assert.ok(lastLive <= DEFAULTS.beatShowMs, `${where}: live until ${lastLive.toFixed(1)} ms, past beatShowMs`);
      assert.ok(lastLive > DEFAULTS.beatShowMs - 2 * frameMs, `${where}: live only until ${lastLive.toFixed(1)} ms`);
      assert.ok(deadAt >= DEFAULTS.beatShowMs - 0.5 * frameMs && deadAt < DEFAULTS.beatShowMs + frameMs,
        `${where}: the cap is back at ${deadAt.toFixed(1)} ms`);
      // The beat really moved first (a beat that never flared could not settle either).
      assert.ok(peakFlare > 0.9 * gain && peakWave > 0.85 * gain,
        `${where}: inside the burst the flare reaches ${(peakFlare / gain).toFixed(2)} and the wave ${(peakWave / gain).toFixed(2)} of a full beat`);
      // By the end of it the flare is at rest and the wave is on the last of its
      // undershoot (0.6 % and 4.1 % of a kick; under 10/255 on the widest layer, which the
      // cap draws at the exact values): nothing the burst could have been extended for.
      assert.ok(Math.abs(atEnd.flare) <= 0.02 * gain, `${where}: at ${deadAt.toFixed(1)} ms the flare is ${(atEnd.flare / gain).toFixed(3)} of a full beat`);
      assert.ok(Math.abs(atEnd.wave) <= 0.05 * gain, `${where}: at ${deadAt.toFixed(1)} ms the wave is ${(atEnd.wave / gain).toFixed(3)} of a full beat`);
      // The push is not settled, and the burst does not wait for it (orbit's speed is it).
      if (style === "orbit") {
        assert.ok(Math.abs(pushAtEnd) > 1e-3,
          `${where}: the push is at rest already (${pushAtEnd.toFixed(4)}), the burst could have been shorter`);
        const speedAtEnd = atEnd.speed;
        out = m.step(m.lastMs + 1000 / 20);
        assert.notEqual(out.speed, speedAtEnd,
          `${where}: the capped frame after the burst leaves the speed where it was`);
      }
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

test("at 120 BPM a 60 Hz screen writes about 44 frames a second, not 60", () => {
  // What the fixed burst buys on a fast song: 300 ms of every 500 ms beat takes the 18
  // screen frames the flare and the wave need, and the other 200 ms the 4 updates the cap
  // allows. A burst that waited for orbit's push to settle would take every frame from one
  // beat to the next — 60 a second, which is the cost the cap exists to avoid.
  for (const style of ["orbit", "pulse"]) {
    const run = runPage(OUT_RATE, { hz: 60, ms: 4000, beatMs: 500, beatEveryMs: 500, style });
    const beats = between(run.writes, 500, 3500);   // whole beats, past the fade-in
    const perSecondAt = (beats.length - 1) * 1000 / (beats[beats.length - 1].t - beats[0].t);
    assert.ok(perSecondAt <= 45, `${style}: ${perSecondAt.toFixed(1)} frames a second at 120 BPM`);
    assert.ok(perSecondAt >= 40, `${style}: ${perSecondAt.toFixed(1)} a second, the bursts are missing`);
    // Every beat still gets its burst, all 18 screen frames of it ...
    for (const beatAt of [500, 1000, 1500, 2000, 2500, 3000]) {
      const burst = between(run.writes, beatAt, beatAt + DEFAULTS.beatShowMs);
      assert.ok(burst.length >= 17, `${style}: ${burst.length} frames in the burst after ${beatAt} ms`);
      assert.ok(Math.max(...gapsOf(burst)) <= 1000 / 60 + 0.01,
        `${style}: frames ${Math.max(...gapsOf(burst)).toFixed(1)} ms apart inside the burst`);
    }
    // ... and the rest of each beat is the cap: nothing closer together than the interval.
    const rest = run.writes.filter((w) => !w.out.beatLive && w.t > 500);
    assert.ok(Math.min(...gapsOf(rest)) >= 1000 / OUT_RATE - 1,
      `${style}: ${Math.min(...gapsOf(rest)).toFixed(1)} ms apart between bursts, at the cap`);
  }
});

test("the page asks the model whether a beat is still on screen", () => {
  // The loop rule itself lives in overlay.mjs: while a beat is on screen the next
  // frame is forced, whatever the pacer says.
  const js = readFileSync(new URL("../../../web/shared/overlay/overlay.mjs", import.meta.url), "utf8");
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

test("a beat heard just before the first frame after a long gap still flares", () => {
  for (const style of ["pulse", "orbit"]) {
    // Two pages hear the same audio (every 30 ms) and the same beat at 990 ms; one has
    // drawn every 20 ms, the other not since 0 ms (a stalled or hidden window).
    const gapM = new GlowModel({ style });
    const ref = new GlowModel({ style });
    for (const m of [gapM, ref]) { m.setConnected(true, 0); m.setTrack(TRACK, 0); m.setPlayback(true, 0); }
    gapM.step(0); ref.step(0);
    for (let t = 0; t <= 960; t += 30) {
      gapM.setAudio({ level: 0.5 }, t); ref.setAudio({ level: 0.5 }, t);
      ref.step(t);
    }
    gapM.setAudio({ level: 0.5, beat: true }, 990); ref.setAudio({ level: 0.5, beat: true }, 990);
    const gap = gapM.step(1000);
    const steady = ref.step(1000);
    assert.ok(steady.flare > 0.01, `${style}: the reference flares (${steady.flare})`);
    assert.ok(Math.abs(gap.flare - steady.flare) <= 0.02 * Math.max(1, steady.flare),
      `${style}: after a 1 s gap the flare is ${gap.flare.toFixed(3)}, drawn all along ${steady.flare.toFixed(3)}`);
  }
});
