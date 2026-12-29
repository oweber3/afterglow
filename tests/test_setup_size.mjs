import { test } from "node:test";
import assert from "node:assert/strict";
import { localPage, origin } from "./browser/local.mjs";

test("the last setup step fits the minimum Home size with and without preferences", async t => {
  const page = await localPage(t, { width: 560, height: 520 });
  if (!page) return;
  await page.addInitScript(() => {
    window.afterglowHome = { onMessage(fn) { window.send = fn; }, ready() {}, action() {} };
  });
  for (const setupPrefs of [{ closeQuits: false }, null]) {
    await page.goto(origin + "/electron/home/renderer/index.html");
    await page.evaluate(setupPrefs => send({ type: "snapshot", app: { setup: true, setupPrefs } }), setupPrefs);
    for (let i = 0; i < (setupPrefs ? 4 : 3); i++) await page.click('[data-setup="next"]');
    const layout = await page.evaluate(() => {
      const step = document.querySelector(".step:not([hidden])");
      step.scrollTop = step.scrollHeight;
      const bar = document.querySelector(".setup-bar").getBoundingClientRect();
      const tips = [...document.querySelectorAll("#setup-tips li")];
      return {
        overflow: document.body.scrollWidth - innerWidth,
        nav: bar.right <= innerWidth && bar.bottom <= innerHeight,
        readable: tips.length > 0 && tips.every(tip => tip.scrollWidth <= tip.clientWidth &&
          tip.scrollHeight <= tip.clientHeight && tip.getBoundingClientRect().bottom <= bar.top),
      };
    });
    assert.deepEqual(layout, { overflow: 0, nav: true, readable: true });
  }
});
