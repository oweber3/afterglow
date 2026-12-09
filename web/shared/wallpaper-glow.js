// Lock screen mode (Mac): the look's page is drawn off screen and shown as the lock screen's
// wallpaper (?wallpaper=1). There is no glow window over it there, so the page carries the glow
// itself: the shared glow page in a see-through frame on top, fed this page's messages and drawn
// in the same frames as the lyrics.
//
//   const glow = attachWallpaperGlow(ag);                     // draws on its own frame loop
//   const glow = attachWallpaperGlow(ag, { ownLoop: false }); // the look calls glow.draw() itself

export function isWallpaper(search = typeof location !== "undefined" ? location.search : "") {
  try {
    return new URLSearchParams(search || "").get("wallpaper") === "1";
  } catch {
    return false;
  }
}

export function attachWallpaperGlow(ag, { ownLoop = true, doc = document } = {}) {
  let glow;
  const frame = doc.createElement("iframe");
  frame.className = "wallpaper-glow";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Above the look, full size, never in the way; `color-scheme: normal` matches the glow page
  // so Chromium keeps its canvas see-through.
  frame.style.cssText = "position: fixed; inset: 0; z-index: 10; width: 100%; height: 100%;"
    + " border: 0; pointer-events: none; color-scheme: normal;";
  frame.src = new URL("./overlay/?wallpaper=1", import.meta.url).href;
  frame.addEventListener("load", () => {
    glow = frame.contentWindow.afterglowWallpaperGlow;
    glow?.handle({
      type: "snapshot", connected: ag.connected, track: ag.track,
      playback: ag.playback, settings: ag.settings,
    });
    if (ag.audio) glow?.handle(ag.audio);
  });
  for (const type of ["track", "playback", "audio"]) {
    ag.on(type, (message) => glow?.handle(message));
  }
  ag.on("settings", () => glow?.handle({ ...ag.settings, type: "settings" }));
  ag.on("status", ({ connected }) => glow?.handle({ type: "status", connected }));
  doc.body.append(frame);

  const draw = () => glow?.draw();
  if (ownLoop) {
    // rAF callbacks share one rendering update, so the glow still lands in the lyrics' frame.
    const tick = () => { draw(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  return { frame, draw };
}
