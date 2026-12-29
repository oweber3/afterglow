import { origin } from "./local.mjs";

// A synthetic song clock. All messages stay in this browser context.
export async function openLook(page, name, query = "") {
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor() { window.feed = this; }
      send() {}
      close() {}
    };
    window.push = msg => feed.onmessage({ data: JSON.stringify({ v: 1, ...msg }) });
    window.song = (id, text = "Test phrase", position_ms = 1500) => {
      push({ type: "track", track: { id, title: "Test", artist: "Artist", color: "#567aa7", duration_ms: 30000 } });
      push({ type: "lyrics", track_id: id, status: "synced",
        lines: [{ text, start_ms: 0, end_ms: 7000, sung_end_ms: 6500 }] });
      push({ type: "playback", track_id: id, playing: true, rate: 0, position_ms, sampled_at_ms: Date.now(), reason: "seek" });
    };
  });
  await page.goto(`${origin}/web/views/${name}/index.html?${query}`);
  await page.evaluate(() => feed.onopen());
}
