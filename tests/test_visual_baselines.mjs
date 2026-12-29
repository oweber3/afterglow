import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import { VIEWPORTS, SCENARIOS } from "./visual/scenarios.mjs";

const visual = new URL("./visual/", import.meta.url);
const views = new URL("../web/views/", import.meta.url);

test("every shipped page has the complete visual matrix in both orientations", () => {
  const missing = [];
  const files = readdirSync(new URL("baselines/", visual));
  const pages = readdirSync(views).filter(name => existsSync(new URL(`${name}/index.html`, views)));
  const scenarios = Object.keys(SCENARIOS).map(s => s + ".png");
  for (const name of pages) {
    for (const [orientation, { width, height }] of Object.entries(VIEWPORTS)) {
      for (const scenario of scenarios) {
        const file = `${name}-${orientation}-${scenario}`;
        if (!files.includes(file)) { missing.push(file); continue; }
        const png = readFileSync(new URL("baselines/" + file, visual));
        assert.equal(png.readUInt32BE(16), width, file);
        assert.equal(png.readUInt32BE(20), height, file);
      }
    }
  }
  assert.equal(missing.length, 0, `${missing.length} missing screenshots, starting with ${missing[0]}`);
});

test("CI runs browser checks and compares screenshots headlessly without accepting changes", () => {
  const workflow = readFileSync(new URL("../.github/workflows/tests.yml", import.meta.url), "utf8");
  const js = workflow.slice(workflow.indexOf("  javascript:"), workflow.indexOf("  visual:"));
  const job = workflow.slice(workflow.indexOf("  visual:"));
  assert.match(js, /working-directory: tests\/visual[\s\S]*npm ci[\s\S]*playwright install chromium[\s\S]*node --test/);
  assert.match(job, /windows-latest[\s\S]*npm ci[\s\S]*playwright install chromium[\s\S]*npm run check/);
  const { scripts } = JSON.parse(readFileSync(new URL("package.json", visual)));
  assert.match(scripts.check, /--grep-invert @fps/);
  assert.match(scripts.check, /--update-snapshots=none/);
});
