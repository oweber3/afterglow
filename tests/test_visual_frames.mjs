// Check the rendered words as well as the image. A small clipping error or
// an empty word layer can stay below the screenshot's pixel tolerance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { localPage } from "./browser/local.mjs";
import { openLook } from "./browser/feed.mjs";

const phrase = "Copper meadow evening fern";
const selectors = {
  vinyl: "#wall .line.on .word",
  eclipse: ".lyric-layer.on .lyric-word.current",
  kinetic: "#words .row .wrap > span:first-child",
  neon: ".sign .row .w .t",
};

for (const look of [...Object.keys(selectors), "notifications"]) {
  test(`${look} draws a timed lyric and keeps it in bounds after resizing`, async t => {
    const page = await localPage(t, { width: 960, height: 540 });
    if (!page) return;
    await openLook(page, look, "still=1");
    await page.evaluate(text => {
      song("frame", text);
      const words = text.split(" ").map((text, i) => ({ text, start_ms: i * 1000, end_ms: (i + 1) * 1000 }));
      push({ type: "lyrics", status: "synced", track_id: "frame", word_synced: true,
        lines: [{ text, start_ms: 0, end_ms: 5000, sung_end_ms: 4000, words }] });
    }, phrase);
    for (const viewport of [{ width: 960, height: 540 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => document.fonts.ready);
      if (look === "notifications") {
        await page.waitForFunction(() => {
          const c = document.getElementById("feed");
          if (c.width !== innerWidth || !Number(getComputedStyle(c).opacity)) return false;
          const pixels = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
          return pixels.some((value, i) => i % 4 === 3 && value > 127);
        });
        assert.match(await page.locator("#current-text").textContent(), /meadow/i);
        continue;
      }
      await page.waitForFunction(selector => [...document.querySelectorAll(selector)].some(el =>
        el.textContent.toLowerCase().includes("meadow")), selectors[look]);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const boxes = await page.locator(selectors[look]).evaluateAll(elements => elements.map(el => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return { text: el.textContent, left, top, right, bottom };
      }));
      if (look === "neon") assert.equal(boxes.map(b => b.text).join(" ").toLowerCase(), phrase.toLowerCase());
      for (const box of boxes) {
        assert.ok(box.right > box.left && box.bottom > box.top, JSON.stringify(box));
        assert.ok(box.left >= -1 && box.right <= viewport.width + 1 &&
          box.top >= -1 && box.bottom <= viewport.height + 1, JSON.stringify(box));
      }
    }
  });
}
