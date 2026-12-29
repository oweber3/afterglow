// The overlay's copy of the accent helpers must match web/shared/prefs.js; the glow follows accent_color.
import test from "node:test";
import assert from "node:assert/strict";
import { fixedAccent as fa1, paletteFromAccent as pa1, GlowModel } from "../../../web/shared/overlay/glow.mjs";
import { fixedAccent as fa2, paletteFromAccent as pa2 } from "../../../web/shared/prefs.js";

const HEX = ["#ff5a36", "#000000", "#ffffff", "#123456", "#80ff00", "#FF5A36", "#3b3b3b", "nope", "#fff", null, 5];
test("paletteFromAccent matches web/shared/prefs.js", () => {
  for (const h of HEX) assert.deepEqual(pa1(h), pa2(h), String(h));
});
test("fixedAccent matches web/shared/prefs.js", () => {
  for (const v of ["album", "#ABCDEF", "#abc", 3, undefined, ""]) {
    assert.equal(fa1({ accent_color: v }), fa2({ accent_color: v }), String(v));
  }
  assert.equal(fa1(null), fa2(null));
});

const track = { id: "1", title: "Made Up", palette: ["#ff0000", "#00ff00", "#0000ff"], color: "#ff0000" };
test("fixed accent replaces the palette, album restores it, both cross-fade", () => {
  const m = new GlowModel();
  m.setConnected(true, 0); m.setPlayback(true, 0);
  m.setTrack(track, 0);
  m.step(16); m.step(1000);
  assert.deepEqual(m.step(1016).palettes[0], track.palette);
  m.setAccent({ accent_color: "#ff5a36" }, 1100);
  let out = m.step(1500);
  assert.ok(out.palettes.filter(Boolean).length === 2, "cross-fading");
  out = m.step(2500);
  assert.deepEqual(out.palettes.filter(Boolean), [pa2("#ff5a36")]);
  m.setTrack({ ...track, id: "2", palette: ["#111111", "#222222", "#333333"] }, 3000);
  assert.deepEqual(m.step(4500).palettes.filter(Boolean), [pa2("#ff5a36")], "track change keeps the accent");
  m.setAccent({ accent_color: "album" }, 5000);
  assert.equal(m.step(5400).palettes.filter(Boolean).length, 2);
  assert.deepEqual(m.step(6500).palettes.filter(Boolean), [["#111111", "#222222", "#333333"]]);
});
test("default settings leave the palette alone", () => {
  const m = new GlowModel();
  m.setTrack(track, 0);
  m.setAccent({}, 10);
  m.setAccent({ accent_color: "album" }, 20);
  assert.deepEqual(m.step(30).palettes.filter(Boolean), [track.palette]);
});
