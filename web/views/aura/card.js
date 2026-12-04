// The Aura view's song card: a glass pill at the top with the cover turning slowly like a record,
// the title and artist, and a thin line showing how far into the song it is.

// 0..1 through the song, or 0 when the duration is unknown.
export function songFraction(positionMs, durationMs) {
  if (!(durationMs > 0) || !Number.isFinite(positionMs)) return 0;
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

export function createCard(doc) {
  const el = doc.getElementById("card");
  const art = doc.getElementById("card-art");
  const title = doc.getElementById("card-title");
  const artist = doc.getElementById("card-artist");
  const fill = doc.getElementById("card-progress-fill");
  let on = false, key = "", artUrl = null, frac = -1;
  return {
    update(track, show, fraction) {
      if (track) {
        const k = (track.title || "") + "\n" + (track.artist || "");
        if (k !== key) { key = k; title.textContent = track.title || ""; artist.textContent = track.artist || ""; }
        const u = track.art_url || null;
        if (u !== artUrl) {
          artUrl = u;
          if (u) art.src = u; else art.removeAttribute("src");
        }
      }
      const want = !!show && !!track;
      if (want !== on) { on = want; el.classList.toggle("on", on); }
      const f = Math.round(fraction * 1000) / 1000;
      if (f !== frac) { frac = f; fill.style.transform = `scaleX(${f})`; }
    },
  };
}
