// Run: node --test tests/test_ribbon_options.mjs
// Ribbon's own options and its song card (the pure parts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPTIONS, waveAmplitude, WAVE, HEAD, springFor } from "../web/views/ribbon/options.js";
import { cardShown, songProgress, stepFade, cardWave, FADE_MS, START_SHOW_MS } from "../web/views/ribbon/songcard.js";
import { viewQuickOptions, currentValue, settingsPatch } from "../web/shared/quickpanel.js";

test("every option is a well-formed choice or switch the quick panel can show", () => {
  const keys = OPTIONS.map((o) => o.key);
  assert.equal(new Set(keys).size, keys.length, "keys are unique");
  for (const o of OPTIONS) {
    assert.match(o.key, /^ribbon_[a-z_]+$/);
    assert.ok(o.label && o.group, o.key);
    assert.ok(o.help && !/\.$/.test(o.help), `${o.key}: one line of help, no full stop`);
    if (o.kind === "toggle") {
      assert.equal(typeof o.default, "boolean");
      assert.deepEqual(settingsPatch(o, !o.default), { [o.key]: !o.default });
    } else {
      assert.equal(o.kind, "choice");
      assert.ok(o.values.some((v) => v.value === o.default), `${o.key}: default is a value`);
      for (const v of o.values) assert.deepEqual(settingsPatch(o, v.value), { [o.key]: v.value });
      assert.equal(currentValue(o, {}), o.default);
    }
  }
});

test("the quick panel: its size, Look (background and pinned options), its other groups, then all views", () => {
  const groups = viewQuickOptions("ribbon");
  assert.deepEqual(groups[0].options.map((o) => o.key), ["lyrics_text_scale"]);
  assert.deepEqual(groups[1].options.map((o) => o.key), ["ribbon_background", "ribbon_wave", "ribbon_head", "ribbon_sung", "lyrics_full_line"]);
  assert.deepEqual(groups.slice(2, -1).map((g) => g.title), ["Words", "Song card"]);
  assert.equal(groups.at(-1).title, "All looks");
  assert.ok(!groups.flatMap((g) => g.options).some((o) => o.key === "ribbon_trail" || o.key === "ribbon_idle"), "retired");
});

test("wave: the gentle wave is the earlier curve; flat is flatter and deep deeper", () => {
  assert.equal(waveAmplitude("gentle", 1000, false), 50);
  assert.equal(waveAmplitude("gentle", 1000, true), 20);
  assert.ok(waveAmplitude("flat", 1000, false) < 50 && waveAmplitude("deep", 1000, false) > 50);
  assert.equal(waveAmplitude("bogus", 1000, false), 50);
  for (const [l, p] of Object.values(WAVE)) assert.ok(p < l, "portrait curves are flatter");
});

test("trail and tip: the trail is always the normal width and the ribbon moves between lines; bright is the earlier look", () => {
  const js = readFileSync(new URL("../web/views/ribbon/ribbon.js", import.meta.url), "utf8");
  assert.ok(!js.includes("ribbon_trail") && !js.includes("O.ribbon_idle"), "the retired Trail and Ribbon between lines are read nowhere");
  assert.deepEqual(OPTIONS.map((o) => o.key).filter((k) => k === "ribbon_trail" || k === "ribbon_idle"), []);
  assert.equal(HEAD.off, null);
  assert.deepEqual(HEAD.bright, [0.8, 0.85, 1.9, 0.22]);
  assert.ok(HEAD.soft[2] < HEAD.bright[2], "the soft halo is smaller");
});

test("speed scales the slide spring but keeps its bounce", () => {
  const ratio = (x) => x.damping / (2 * Math.sqrt(x.stiffness));
  const n = springFor("normal", 450, 26);
  assert.deepEqual(n, { stiffness: 450, damping: 26 });
  for (const s of ["calm", "snappy"]) assert.ok(Math.abs(ratio(springFor(s, 450, 26)) - ratio(n)) < 1e-9);
});

test("song card: shown always, at the start, or never", () => {
  assert.equal(cardShown("always", 1e6, true, true), true);
  assert.equal(cardShown("start", START_SHOW_MS - 1, true, true), true);
  assert.equal(cardShown("start", START_SHOW_MS, true, true), false);
  assert.equal(cardShown("off", 0, true, true), false);
  assert.equal(cardShown("always", 0, false, true), false);
});

test("song progress is clamped and unknown without a length", () => {
  assert.equal(songProgress(30000, 60000), 0.5);
  assert.equal(songProgress(-5, 60000), 0);
  assert.equal(songProgress(90000, 60000), 1);
  assert.equal(songProgress(1000, 0), null);
  assert.equal(songProgress(NaN, 60000), null);
});

test("card fade: linear over FADE_MS either way, never past the target", () => {
  assert.equal(stepFade(0, 1, FADE_MS / 2), 0.5);
  assert.equal(stepFade(0.5, 1, FADE_MS), 1);
  assert.equal(stepFade(1, 0, FADE_MS / 4), 0.75);
  assert.equal(stepFade(0.1, 0, FADE_MS), 0);
  assert.equal(stepFade(0.3, 0.3, 16), 0.3);
  assert.equal(stepFade(0.3, 1, -50), 0.3, "a clock going back does nothing");
});

test("card ribbon: spans its ends around the line", () => {
  const p = cardWave(10, 110, 50, 4, 0, 10);
  assert.equal(p.length, 22);
  assert.equal(p[0], 10);
  assert.equal(p[20], 110);
  for (let i = 1; i < p.length; i += 2) assert.ok(Math.abs(p[i] - 50) <= 4 + 1e-9);
});

test("styles: the card and the sung-word colours", () => {
  const css = readFileSync(new URL("../web/views/ribbon/ribbon.css", import.meta.url), "utf8");
  assert.match(css, /shared\/tokens\.css/);
  assert.match(css, /\.rc\[data-place="center"\]/);
  assert.match(css, /data-sung="accent"/);
  assert.match(css, /data-sung="dim"/);
});

// A fake document for mountSongCard: an element's width follows its text and the page's font.
function cardDoc() {
  const page = { font: "view" };
  const make = () => {
    const e = {
      className: "", dataset: {}, style: {}, textContent: "", children: [],
      setAttribute() {}, append(...c) { e.children.push(...c); },
      getBoundingClientRect() {
        const w = e.textContent.length * (page.font === "view" ? 10 : 20);
        return { left: 100, right: 100 + w, top: 10, bottom: 40, width: w, height: 30 };
      },
    };
    return e;
  };
  return { page, doc: { createElement: make, defaultView: { innerWidth: 1920, innerHeight: 1080 } } };
}

test("song card: its ribbon follows a lyrics font change (measured again)", async () => {
  const { mountSongCard } = await import("../web/views/ribbon/songcard.js");
  const { page, doc } = cardDoc();
  const root = { append() {} };
  const card = mountSongCard(root, doc);
  const t = { title: "Paper Lanterns", artist: "Night" };
  const before = card.update(t, { alpha: 1, place: "left", font: "view" });
  assert.equal(before.right - before.left, 140);
  page.font = "serif";   // the lyrics font switched: the card's text is now wider
  const after = card.update(t, { alpha: 1, place: "left", font: "serif" });
  assert.equal(after.right - after.left, 280, "the ribbon spans the text in the new font");
});
