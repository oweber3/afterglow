import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const VIEW = fileURLToPath(new URL("../web/views/bubbles/", import.meta.url));
const require = createRequire(new URL("./visual/package.json", import.meta.url));
let chromium;
try { ({ chromium } = require("playwright")); } catch (err) {
  if (err.code !== "MODULE_NOT_FOUND") throw err;
}
const skip = chromium ? false : "Install Chromium in tests/visual";

test("AG25: the clipped bubble retains rounded top corners", { skip }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="item"><div class="bubble win" style="--win-top: 25px">A long line</div></div>');
    await page.addStyleTag({ path: path.join(VIEW, "bubbles.css") });
    const clip = await page.locator(".win").evaluate(el => getComputedStyle(el).clipPath);
    assert.match(clip, /25px.*round [1-9]/);
  } finally { await browser.close(); }
});
