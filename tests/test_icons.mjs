// Run: node --test tests/test_icons.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { iconFor } from "../web/shared/icons.js";

const here = dirname(fileURLToPath(import.meta.url));
const sharedDir = join(here, "..", "web", "shared");
const data = JSON.parse(readFileSync(join(sharedDir, "data", "icons.json"), "utf8"));
const iconsDir = join(sharedDir, "icons");

test("exact words resolve to their icon path", () => {
  assert.equal(iconFor("rain", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("moon", data), "icons/moon.svg");
  assert.equal(iconFor("money", data), "icons/dollar-sign.svg");
});

test("case and surrounding punctuation are ignored", () => {
  assert.equal(iconFor("Rain", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("RAIN!", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("(rain),", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("  \"Moon\"?  ", data), "icons/moon.svg");
});

test("plurals and possessives resolve", () => {
  assert.equal(iconFor("clouds", data), "icons/cloud.svg");
  assert.equal(iconFor("stars", data), "icons/star.svg");
  assert.equal(iconFor("cars", data), "icons/car.svg");
  assert.equal(iconFor("rain's", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("cries", data), "icons/frown.svg");
});

test("-ing and -ed forms resolve", () => {
  assert.equal(iconFor("raining", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("burning", data), "icons/flame.svg");
  assert.equal(iconFor("running", data), "icons/person-standing.svg");
  assert.equal(iconFor("died", data), "icons/skull.svg");
  assert.equal(iconFor("cried", data), "icons/frown.svg");
});

test("casual spellings resolve", () => {
  assert.equal(iconFor("rainin'", data), "icons/cloud-rain.svg");
  assert.equal(iconFor("burnin'", data), "icons/flame.svg");
  assert.equal(iconFor("nite", data), "icons/moon.svg");
  assert.equal(iconFor("luv", data), "icons/heart.svg");
});

test("unknown, empty and missing input return null", () => {
  assert.equal(iconFor("xylophonewibble", data), null);
  assert.equal(iconFor("", data), null);
  assert.equal(iconFor("   ", data), null);
  assert.equal(iconFor("!!!", data), null);
  assert.equal(iconFor(undefined, data), null);
  assert.equal(iconFor("rain", null), null);
});

test("every icon named in icons.json exists as a file", () => {
  const names = new Set(Object.values(data));
  assert.ok(names.size > 0);
  for (const name of names) {
    assert.doesNotThrow(
      () => readFileSync(join(iconsDir, `${name}.svg`)),
      `missing icons/${name}.svg`,
    );
  }
});

test("no unused SVG is present in icons/", () => {
  const used = new Set(Object.values(data).map((name) => `${name}.svg`));
  const present = readdirSync(iconsDir).filter((f) => f.endsWith(".svg"));
  const unused = present.filter((f) => !used.has(f));
  assert.deepEqual(unused, [], `unused SVG files: ${unused.join(", ")}`);
});
