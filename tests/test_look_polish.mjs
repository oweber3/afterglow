import { test } from "node:test";
import assert from "node:assert/strict";
import { localPage } from "./browser/local.mjs";
import { openLook } from "./browser/feed.mjs";

for (const look of ["liquid", "map", "album", "bubbles", "glass"]) {
  test(`${look} at 960 × 540 with a synthetic track and no artwork`, async t => {
    const page = await localPage(t, { width: 960, height: 540 });
    if (!page) return;
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openLook(page, look);
    await page.evaluate(() => {
      song("one", "One two three four", 1300);
      push({ type: "settings", controlbar_hide: "never" });
    });
    if (look === "liquid" || look === "map") {
      await page.evaluate(() => push({ type: "lyrics", track_id: "one", status: "not_found", lines: [] }));
      const note = page.locator(look === "map" ? "#status" : ".status-text");
      await note.waitFor();
      const size = await note.evaluate(n => parseFloat(getComputedStyle(n).fontSize));
      assert.ok(size >= 15, `${size}px status`);
    } else if (look === "album") {
      await page.evaluate(() => push({ type: "playback", track_id: "one", playing: false, position_ms: 1300 }));
      await page.waitForSelector("body.paused #artPh.on");
      await page.evaluate(() => Promise.all(document.querySelector("#pause").getAnimations().map(a => a.finished)));
      assert.equal(await page.locator("#pause").evaluate(n => getComputedStyle(n).opacity), "0");
    } else if (look === "bubbles") {
      const last = page.locator(".bubble .w").last();
      await last.waitFor();
      const dim = await last.evaluate(n => Number(getComputedStyle(n).opacity));
      assert.ok(dim >= 0.7 && dim < 0.92, `upcoming opacity ${dim}`);
    } else {
      const gaps = [];
      for (const position of ["bottom", "top"]) {
        await page.evaluate(position => push({ type: "settings", controlbar_position: position }), position);
        await page.locator(".ag-qp-gear").click();
        await page.locator(".ag-qp.open").waitFor();
        gaps.push(await page.evaluate(() => {
          const bar = document.querySelector(".ag-cb").getBoundingClientRect();
          const panel = document.querySelector(".ag-qp.open").getBoundingClientRect();
          return Math.max(bar.top - panel.bottom, panel.top - bar.bottom);
        }));
        await page.keyboard.press("Escape");
        await page.locator(".ag-qp").waitFor({ state: "hidden" });
      }
      assert.ok(gaps.every(g => g >= 7.5), `clearance in pixels ${gaps}`);
    }
  });
}
