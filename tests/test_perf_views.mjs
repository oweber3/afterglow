// tests/perf "views" mode: the URL every view is opened with. The query is built by a pure
// helper, so --quality can be checked without a browser, a mock or a measurement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./perf/lib/common.mjs";
import { QUALITIES, qualityArg, viewQuery } from "./perf/modes/views.mjs";
import { renderQuality } from "../web/shared/quality.js";

// The arguments as run.mjs hands them over.
const args = (...argv) => parseArgs(argv);

test("--quality takes full or balanced, in either spelling, any case", () => {
  assert.deepEqual(QUALITIES, ["full", "balanced"]);
  assert.equal(qualityArg(args("--quality", "full")), "full");
  assert.equal(qualityArg(args("--quality", "balanced")), "balanced");
  assert.equal(qualityArg(args("--quality=balanced")), "balanced");
  assert.equal(qualityArg(args("--quality", "  Balanced ")), "balanced");
});

test("no --quality leaves the page on its setting", () => {
  assert.equal(qualityArg(args()), null);
  assert.equal(viewQuery(args()), "");
});

test("--quality refuses anything else, including the flag with no value", () => {
  for (const bad of ["auto", "low", "", "fuller", "bal"]) {
    assert.throws(() => qualityArg(args("--quality", bad)), /--quality needs "full" or "balanced"/, bad);
  }
  assert.throws(() => qualityArg(args("--quality")), /--quality needs "full" or "balanced"/);
  // It is refused while the query is built, i.e. before the mock or the browser starts.
  assert.throws(() => viewQuery(args("--quality", "auto")), /--quality/);
});

test("a bad --quality stops the run before it starts; a good one reaches every view", () => {
  assert.throws(() => viewQuery(args("--quality", "Full-Fast")), /--quality needs/);
  assert.equal(viewQuery(args("--quality", "full")), "?quality=full");
  assert.equal(viewQuery(args("--quality", "balanced")), "?quality=balanced");
});

test("--fps-cap, --bg and --quality share one query", () => {
  const q = viewQuery(args("--fps-cap", "fps=0", "--bg", "art", "--quality", "balanced"));
  const params = new URLSearchParams(q.slice(1));
  assert.equal(q.startsWith("?"), true);
  assert.deepEqual([...params.keys()].sort(), ["bg", "fps", "quality"]);
  assert.equal(params.get("fps"), "0");
  assert.equal(params.get("bg"), "art");
  assert.equal(params.get("quality"), "balanced");
  // --bg alone keeps working as before.
  assert.equal(viewQuery(args("--bg", "cover")), "?bg=cover");
});

test("the quality the tool appends is the one the views read", () => {
  // A Retina Mac on the default "auto" setting resolves to balanced; the URL wins over it.
  const mac = { dpr: 2, platform: "MacIntel", onBattery: false };
  const at = (argv) => renderQuality({ render_quality: "auto" }, mac, viewQuery(args(...argv)));
  assert.equal(at([]), "balanced");
  assert.equal(at(["settings"]) /* no flag */, "balanced");
  assert.equal(at(["--quality", "full"]), "full");
  assert.equal(at(["--quality", "balanced"]), "balanced");
  // And it wins over an explicit setting too, so both levels can be measured on one machine.
  const forced = (v) => renderQuality({ render_quality: v }, mac, viewQuery(args("--quality", "full")));
  assert.equal(forced("balanced"), "full");
});
