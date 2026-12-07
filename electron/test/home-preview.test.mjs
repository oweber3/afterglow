import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homePreviewUrl, demoPreviewSettings } from "../home/renderer/live-preview.mjs";
import { customiseControls } from "../home/renderer/customise.mjs";
import { viewGroupsFrom } from "../settings/renderer/model.mjs";

const origin = "http://127.0.0.1:8873";

test("Home embeds the real Album view with its lyrics panel while playing", () => {
  const url = new URL(homePreviewUrl(origin, "album_art", { playing: true }));
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/views/album/");
  assert.equal(url.searchParams.get("lyrics"), "1");
  assert.equal(url.searchParams.has("demo"), false);
  assert.equal(url.searchParams.has("fps"), false, "the view follows Quality");
  assert.equal(url.searchParams.get("embed"), "1", "no player bar inside the preview");
});

test("idle previews use the demo and reduced motion keeps timing without effects", () => {
  const url = new URL(homePreviewUrl(origin, "glass", { reduced: true }));
  assert.equal(url.searchParams.get("demo"), "1");
  assert.equal(url.searchParams.get("motion"), "reduced");
  assert.equal(url.searchParams.has("still"), false);
  assert.deepEqual(demoPreviewSettings({
    render_quality: "balanced", reduced_motion: false, lyrics_offset_ms: 400,
    lyrics_text_scale_views: { glass: 1.25 }, lyrics_font: "serif",
  }, true), {
    render_quality: "balanced", reduced_motion: true,
    lyrics_text_scale_views: { glass: 1.25 }, lyrics_font: "serif",
  });
});

test("hidden Home and unsupported views do not load an iframe", () => {
  assert.equal(homePreviewUrl(origin, "kinetic", { visible: false }), null);
  assert.equal(homePreviewUrl(origin, "floating"), null);
  assert.equal(homePreviewUrl("https://example.com", "kinetic"), null);
});

test("Customise uses Settings' per-look size, font and pinned option controls", () => {
  const schema = JSON.parse(readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
  const group = viewGroupsFrom(schema).find(({ view }) => view === "kinetic");
  const controls = customiseControls(group, {
    lyrics_text_scale_views: { kinetic: 1.15 }, lyrics_text_scale: 0.9,
    lyrics_font: "serif", kinetic_colour: "palette", kinetic_glow: "strong",
  });
  assert.deepEqual(controls.map(({ id }) => id), ["size", "font", "kinetic_entrance", "kinetic_colour", "kinetic_glow"]);
  const [size, font] = controls;
  assert.equal(size.kind, "range");
  assert.equal(size.label, "Lyric size");
  assert.equal(size.value, 1.15, "the look's own size, not the shared one");
  assert.equal(size.text, "115%");
  assert.deepEqual(size.patch(1.25), { lyrics_text_scale_views: { kinetic: 1.25 } });
  assert.equal(font.kind, "select");
  assert.equal(font.value, "serif");
  assert.deepEqual(font.patch("thin"), { lyrics_font: "thin" });
  const colour = controls.find(({ id }) => id === "kinetic_colour");
  assert.equal(colour.kind, "chips");
  assert.equal(colour.label, "Word colour");
  assert.equal(colour.value, "palette");
  assert.deepEqual(colour.patch("white"), { kinetic_colour: "white" });
  // its other options are pinned and editable too, but not the ones the view keeps in Settings
  assert.equal(controls.some(({ id }) => id === "kinetic_blur"), false);
});
