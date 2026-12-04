import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cardPlacement,
  ECHO_GAIN,
  GLOW_GAIN,
  MOVEMENT_GAIN,
  OPTIONS,
  parseOptionValue,
  readOptions,
  ROW_PITCH,
  SIZE_SCALE,
  THEMES,
  themeColors,
} from "../web/views/cascade/options.js";
import {
  bandScale,
  computeVerticalPositions,
  ECHO_SCALE,
  lyricsBand,
  planCascadeRows,
  playerBarTop,
  ROW_PITCH_EM,
  viewportMetrics,
} from "../web/views/cascade/layout.js";

test("every option is well formed, with a unique cascade_ key and URL parameter", () => {
  const keys = new Set(), params = new Set();
  for (const o of OPTIONS) {
    assert.match(o.key, /^cascade_[a-z_]+$/);
    assert.notEqual(o.key, "cascade_background", "cascade_background belongs to the backdrop");
    assert.ok(!keys.has(o.key) && !params.has(o.param), o.key);
    keys.add(o.key);
    params.add(o.param);
    assert.ok(o.label && o.help && !o.help.endsWith("."), o.key);
    assert.ok(o.kind === "choice" || o.kind === "toggle");
    if (o.kind === "choice") {
      assert.ok(o.values.length >= 2);
      assert.ok(o.values.some((v) => v.value === o.default), `${o.key} default must be a value`);
      for (const v of o.values) assert.ok(typeof v.value === "string" && v.label);
    }
  }
  // URL parameters the page already uses for other things
  for (const taken of ["motion", "still", "bg", "demo", "fps", "ws", "pause", "clear"]) {
    assert.ok(!params.has(taken), `?${taken} is taken`);
  }
  assert.ok(OPTIONS.length >= 8 && OPTIONS.length <= 12);
});

test("the defaults look exactly like the view did before the options existed", () => {
  const o = readOptions({}, new URLSearchParams(""));
  assert.deepEqual(o, {
    card: "off", cardpos: "top-left", size: "medium", echo: "faint", spacing: "normal",
    underline: "sweep", highlight: "glow", glow: "normal", theme: "album", movement: "normal", case: "as-is",
  });
  assert.equal(readOptions(undefined, undefined).card, "off");
  // every default maps to "no change"
  assert.equal(SIZE_SCALE[o.size], 1);
  assert.equal(ECHO_GAIN[o.echo], 1);
  assert.equal(GLOW_GAIN[o.glow], 1);
  assert.equal(MOVEMENT_GAIN[o.movement], 1);
  assert.equal(ROW_PITCH[o.spacing], ROW_PITCH_EM);
  // album theme = the track's own colours (or the fixed accent passed in as accentFor's result)
  const track = { id: "t", color: "#ff9f1c", palette: ["#ff9f1c", "#c4470a"] };
  assert.deepEqual(themeColors("album", track, { color: track.color, palette: track.palette }),
    { color: track.color, palette: track.palette });
});

test("URL parameter wins, then the setting, then the default; invalid values are ignored", () => {
  const settings = { cascade_theme: "cool", cascade_size: "huge", cascade_card: "glass" };
  const o = readOptions(settings, new URLSearchParams("theme=mono&card=bogus&echo=off"));
  assert.equal(o.theme, "mono");        // URL beats the setting
  assert.equal(o.card, "glass");        // invalid URL value -> the setting
  assert.equal(o.size, "medium");       // invalid setting -> default
  assert.equal(o.echo, "off");          // URL only
  // a plain object works as the params too
  assert.equal(readOptions({}, { underline: "line" }).underline, "line");
  // non-string settings never pass for a choice
  assert.equal(readOptions({ cascade_glow: 2 }, null).glow, "normal");
});

test("toggle values parse from URL words and booleans", () => {
  const opt = { kind: "toggle" };
  for (const s of ["1", "on", "true", "ON", " yes "]) assert.equal(parseOptionValue(opt, s), true);
  for (const s of ["0", "off", "false", "no"]) assert.equal(parseOptionValue(opt, s), false);
  assert.equal(parseOptionValue(opt, true), true);
  assert.equal(parseOptionValue(opt, "maybe"), undefined);
  assert.equal(parseOptionValue(opt, 1), undefined);
});

test("fixed colour themes ignore the track; the album theme needs a track", () => {
  for (const name of ["warm", "cool", "mono"]) {
    assert.deepEqual(themeColors(name, null, null), THEMES[name]);
    assert.match(THEMES[name].color, /^#[0-9a-f]{6}$/);
  }
  assert.equal(themeColors("album", null, null), null);
  const track = { color: "#123456", palette: ["#123456"] };
  assert.deepEqual(themeColors("album", track, null), { color: "#123456", palette: ["#123456"] });
});

test("bottom-left card only stays beside the player bar on wide screens", () => {
  assert.equal(cardPlacement("bottom-left", 1280, 720), "bottom-left");
  assert.equal(cardPlacement("bottom-left", 1920, 1080), "bottom-left");
  assert.equal(cardPlacement("bottom-left", 1080, 1920), "top-left");
  assert.equal(cardPlacement("bottom-left", 1024, 768), "top-left");
  assert.equal(cardPlacement("top-right", 1080, 1920), "top-right");
});

// --- layout: band, player bar, row pitch -------------------------------------

test("without a band the vertical placement is unchanged", () => {
  for (const [W, H] of [[1280, 720], [2560, 1440], [1080, 1920]]) {
    const minDim = Math.min(W, H);
    const h = viewportMetrics(W, H).maxBlockH;
    const a = computeVerticalPositions(h, h * 0.8, H, minDim);
    const b = computeVerticalPositions(h, h * 0.8, H, minDim, { top: H * 0.06, bottom: H * 0.955 });
    for (const k of ["activeTop", "activeCenter", "echoCenter"]) assert.ok(Math.abs(a[k] - b[k]) < 1e-6, k);
    assert.ok(Math.abs(bandScale({ top: H * 0.06, bottom: H * 0.955 }, H) - 1) < 1e-9);
    assert.equal(bandScale(null, H), 1);
  }
});

test("the player bar top matches the shared bar's size", () => {
  // 1280x720: bottom 4vh (28.8) + 44.64 disc + 2 x 6.48 padding -> ~633.6
  assert.ok(Math.abs(playerBarTop(1280, 720) - 633.6) < 1);
  assert.ok(playerBarTop(1080, 1920) > 1920 * 0.88 && playerBarTop(1080, 1920) < 1920 * 0.93);
});

test("the active line and the line below it stay clear of the card and the player bar", () => {
  for (const [W, H] of [[1280, 720], [1920, 1080], [1080, 1920]]) {
    const minDim = Math.min(W, H);
    for (const cardBottom of [0, minDim * 0.12]) {
      const band = lyricsBand(W, H, cardBottom);
      assert.ok(band.top > cardBottom);
      assert.ok(band.bottom < playerBarTop(W, H));
      const h = viewportMetrics(W, H).maxBlockH * bandScale(band, H);   // the tallest planned line
      const vp = computeVerticalPositions(h, h, H, minDim, band);
      const echoTop = vp.echoCenter - 0.5 * ECHO_SCALE * h;
      const echoBottom = vp.echoCenter + 0.5 * ECHO_SCALE * h;
      assert.ok(vp.activeTop >= band.top - 0.01, `${W}x${H} card ${cardBottom}: active top`);
      assert.ok(echoTop > vp.activeTop + h, `${W}x${H} card ${cardBottom}: echo clears active`);
      assert.ok(echoBottom <= band.bottom + 0.01, `${W}x${H} card ${cardBottom}: echo above the bar`);
    }
  }
});

test("row pitch option spaces rows without changing the default plan", () => {
  const words = [340, 460, 160, 170, 320, 410];
  const a = planCascadeRows(words, 1280, 720);
  const b = planCascadeRows(words, 1280, 720, { rowPitchEm: ROW_PITCH_EM });
  assert.deepEqual(a, b);
  const airy = planCascadeRows(words, 1280, 720, { rowPitchEm: ROW_PITCH.airy });
  const tight = planCascadeRows(words, 1280, 720, { rowPitchEm: ROW_PITCH.tight });
  assert.ok(Math.abs(airy.rowPitch / airy.fs - ROW_PITCH.airy) < 1e-9);
  assert.ok(Math.abs(tight.rowPitch / tight.fs - ROW_PITCH.tight) < 1e-9);
  for (const p of [airy, tight]) assert.ok(p.blockH <= viewportMetrics(1280, 720).maxBlockH + 0.5);
});
