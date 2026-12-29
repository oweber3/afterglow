import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { localPage } from "./browser/local.mjs";
import { openLook } from "./browser/feed.mjs";

// Read the real renderer's private state without shipping a diagnostics API.
async function probe(page, name, expose, query) {
  const path = `web/views/${name}/${name}.js`;
  const src = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  await page.route("**/" + path, route => route.fulfill({
    contentType: "text/javascript", body: src + "\nwindow.probe = () => (" + expose + ");",
  }));
  await openLook(page, name, query);
}

test("Cascade forgets measurements between tracks", async t => {
  const page = await localPage(t);
  if (!page) return;
  await probe(page, "cascade", "[...widthCache.keys()]");
  for (let i = 0; i < 12; i++) {
    await page.evaluate(i => song(String(i), "Fixture" + i), i);
    await page.waitForFunction(i => probe().some(word => word.toLowerCase() === "fixture" + i), i);
  }
  const words = await page.evaluate(() => probe().filter(w => /^fixture/i.test(w)).length);
  t.diagnostic("retained unique track words after 12 tracks = " + words);
  assert.equal(words, 1);
});

test("Bubbles keeps a beat across art refreshes but never takes it to the next song", async t => {
  const page = await localPage(t);
  if (!page) return;
  await probe(page, "bubbles", "accents.near(1500)");
  const seen = await page.evaluate(() => {
    song("a");
    push({ type: "audio", beat: true, level: 0.6 });
    push({ type: "track", track: { id: "a", title: "Test", color: "#deabcd" } });
    const first = probe();
    push({ type: "track", track: { id: "b", title: "Next" } });
    const next = probe();
    push({ type: "audio", beat: true, level: 0.6 }); // still on the old playback clock
    return [first, next, probe()];
  });
  assert.deepEqual(seen, [true, false, false]);
});

test("Notifications keeps lyric resolution on a 2x screen in Balanced and avoids filtering the whole canvas", async t => {
  const page = await localPage(t);
  if (!page) return;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => Object.defineProperty(window, "devicePixelRatio", { value: 2 }));
  await probe(page, "notifications", "({ dpr, filter: canvas.style.filter })", "quality=balanced");
  const result = await page.evaluate(async () => {
    song("one", "Fixture sample");
    push({ type: "lyrics", status: "synced", track_id: "one",
      lines: Array.from({ length: 6 }, (_, i) => ({ text: "Fixture " + i, start_ms: i * 2000, end_ms: (i + 1) * 2000 })) });
    let blurred = 0;
    for (let i = 0; i < 12; i++) {
      push({ type: "playback", playing: true, rate: 0, position_ms: 1920 + i * 25,
        track_id: "one", sampled_at_ms: Date.now(), reason: "seek" });
      await new Promise(requestAnimationFrame);
      if (probe().filter) blurred++;
    }
    return { dpr: probe().dpr, blurred };
  });
  t.diagnostic(JSON.stringify(result));
  assert.deepEqual(result, { dpr: 2, blurred: 0 });
});
