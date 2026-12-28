import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homePreviewUrl, demoPreviewSettings } from "../home/renderer/live-preview.mjs";
import { customiseControls, customiseMore, moreSummary } from "../home/renderer/customise.mjs";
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
  assert.deepEqual(controls.map(({ id }) => id), ["size", "font", "kinetic_entrance", "kinetic_colour", "kinetic_glow", "kinetic_karaoke"]);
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
  assert.equal(colour.label, "Word color");
  assert.equal(colour.value, "palette");
  assert.deepEqual(colour.patch("white"), { kinetic_colour: "white" });
  // its other options are pinned and editable too, but not the ones the view keeps in Settings
  assert.equal(controls.some(({ id }) => id === "kinetic_blur"), false);
});

test("More options holds the rest of a look's settings, in its full-screen panel's sections", () => {
  const schema = JSON.parse(readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
  const groups = viewGroupsFrom(schema);
  const kinetic = groups.find(({ view }) => view === "kinetic");
  const sections = customiseMore(kinetic, { kinetic_background: "cover", accent_color: "#123456" });
  assert.deepEqual(sections.map(({ title }) => title), ["Look", "Words", "Song card", "All looks"]);
  assert.deepEqual(sections[0].controls.map(({ id }) => id), ["kinetic_background"]);
  assert.equal(sections[0].controls[0].value, "cover");
  assert.ok(sections[1].controls.some(({ id }) => id === "kinetic_blur"), "what the panel left out is here");
  const up = new Set(customiseControls(kinetic, {}).map(({ id }) => id));
  for (const { controls } of sections) for (const { id } of controls) assert.equal(up.has(id), false, `${id} shows once`);
  // the lyric options every look shares: Kinetic follows the accent colour but not the alignment
  const shared = sections.at(-1).controls;
  assert.deepEqual(shared.map(({ id }) => id), ["accent"]);
  assert.deepEqual(shared[0].patch("album"), { accent_color: "album" });
  assert.deepEqual(shared[0].options.at(-1), ["#123456", "Custom color"], "a colour picked in Settings still shows");
  assert.equal(moreSummary(sections), "Look, words, song card, all looks");

  // an option that needs a switch is greyed out while it is off
  const album = groups.find(({ view }) => view === "album_art");
  const motion = (on) => customiseMore(album, { motion_artwork: on }).find(({ title }) => title === "Motion artwork").controls;
  assert.equal(motion(false).find(({ id }) => id === "motion_backgrounds").disabled, true);
  assert.equal(motion(true).find(({ id }) => id === "motion_backgrounds").disabled, false);

  // a look with only pinned options has nothing more; no look, nothing at all
  const map = groups.find(({ view }) => view === "map");
  assert.deepEqual(customiseMore(map, {}), []);
  assert.deepEqual(customiseMore(undefined, {}), []);
  const cascade = groups.find(({ view }) => view === "cascade");
  const align = customiseMore(cascade, { lyrics_align: "left" }).at(-1).controls[0];
  assert.equal(align.id, "align");
  assert.equal(align.value, "left");
  assert.deepEqual(align.patch("center"), { lyrics_align: "center" });
});

test("every More options change is one a look may make", async () => {
  const { viewOptionPatch } = await import("../settings/renderer/model.mjs");
  const schema = JSON.parse(readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
  for (const group of viewGroupsFrom(schema)) {
    for (const { controls } of customiseMore(group, {})) {
      for (const control of controls) {
        const value = control.kind === "switch" ? true : control.options[control.options.length - 1][0];
        assert.ok(viewOptionPatch(group.view, control.patch(value)), `${group.view}: ${control.id}`);
      }
    }
  }
});
