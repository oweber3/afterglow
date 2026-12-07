import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homePreviewUrl, demoPreviewSettings } from "../home/renderer/live-preview.mjs";
import { customiseOptions } from "../home/renderer/customise.mjs";
import { viewGroupsFrom } from "../settings/renderer/model.mjs";

const origin = "http://127.0.0.1:8873";

test("Home embeds the real Album view with its lyrics panel while playing", () => {
  const url = new URL(homePreviewUrl(origin, "album_art", { playing: true }));
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/views/album/");
  assert.equal(url.searchParams.get("lyrics"), "1");
  assert.equal(url.searchParams.has("demo"), false);
  assert.equal(url.searchParams.has("fps"), false, "the view follows Quality");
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

test("Customise uses Settings' per-look size, font and pinned option labels", () => {
  const schema = JSON.parse(readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
  const group = viewGroupsFrom(schema).find(({ view }) => view === "kinetic");
  const rows = customiseOptions(group, {
    lyrics_text_scale_views: { kinetic: 1.15 }, lyrics_text_scale: 0.9,
    lyrics_font: "serif", kinetic_colour: "palette", kinetic_glow: "strong",
  });
  assert.deepEqual(rows.slice(0, 2), [["Lyric size", "115%"], ["Lyric font", "Serif"]]);
  assert.ok(rows.some(([label, value]) => label === "Word colour" && value === "Palette"));
  assert.ok(rows.some(([label, value]) => label === "Glow" && value === "Strong"));
  assert.equal(rows.some(([label]) => label === "Motion blur"), false);
});
