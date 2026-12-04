// Ribbon's song card: the song and artist at the top, resting on a small ribbon of their own,
// drawn on the view's canvas in the album colours. With "Song progress" on, the ribbon lights
// up from the left as the song plays and a small glow marks where the song is. The pure parts
// are exported for the tests.

export const START_SHOW_MS = 9000;   // "At start": how long the card stays after a song starts
export const FADE_MS = 450;          // card fade in and out

// Is the card shown? mode: always | start | off. sinceMs: ms since this song appeared.
// synced: timed lyrics are on screen (otherwise the view's own centre title shows the song).
export function cardShown(mode, sinceMs, synced, hasTrack) {
  if (!hasTrack || !synced || mode === "off") return false;
  if (mode === "start") return sinceMs < START_SHOW_MS;
  return true;
}

// How far through the song (0..1), or null when the length is unknown.
export function songProgress(positionMs, durationMs) {
  if (!(durationMs > 0) || !Number.isFinite(positionMs)) return null;
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

// Ease the card's opacity toward its target over FADE_MS (linear, frame-rate independent).
export function stepFade(alpha, target, dtMs) {
  const step = Math.max(0, dtMs) / FADE_MS;
  return target > alpha ? Math.min(target, alpha + step) : Math.max(target, alpha - step);
}

// The card ribbon's points: one gentle wave from x0 to x1 around y, phase-shifted.
// Returns a flat [x, y, x, y, ...] array of n + 1 points.
export function cardWave(x0, x1, y, amp, phase, n = 40) {
  const pts = new Array(2 * (n + 1));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts[2 * i] = x0 + (x1 - x0) * t;
    pts[2 * i + 1] = y - amp * Math.sin(2 * Math.PI * t * 1.25 + phase);
  }
  return pts;
}

// Mount the card's text on `root`. update() returns the text block's rectangle (cached; measured
// again when the text, the window size or the fonts change), for drawing its ribbon.
export function mountSongCard(root, doc = document) {
  const card = doc.createElement("div");
  card.className = "rc";
  card.setAttribute("aria-hidden", "true");   // the player bar already names the song
  const title = doc.createElement("div");
  title.className = "rc-title";
  const artist = doc.createElement("div");
  artist.className = "rc-artist";
  card.append(title, artist);
  root.append(card);
  let key = "", place = "", font = "", op = "", rect = null, measuredW = -1, measuredH = -1;
  const remeasure = () => { rect = null; };
  if (doc.fonts && doc.fonts.addEventListener) doc.fonts.addEventListener("loadingdone", remeasure);
  function update(t, o) {
    if (o.place !== place) { place = o.place; card.dataset.place = place; rect = null; }
    // the lyrics font changed (it may already be loaded, so no fonts "loadingdone" comes)
    if ((o.font || "") !== font) { font = o.font || ""; rect = null; }
    if (t) {
      const k = t.title + "\n" + t.artist;
      if (k !== key) {
        key = k;
        title.textContent = t.title || "";
        artist.textContent = t.artist || "";
        rect = null;
      }
    }
    const s = o.alpha <= 0.001 ? "0" : o.alpha >= 0.999 ? "1" : o.alpha.toFixed(3);
    if (s !== op) { op = s; card.style.opacity = s; }
    const win = doc.defaultView;
    if (win && (win.innerWidth !== measuredW || win.innerHeight !== measuredH)) rect = null;
    if (!rect && o.alpha > 0) {
      measuredW = win ? win.innerWidth : 0;
      measuredH = win ? win.innerHeight : 0;
      // the title and artist shrink to their text (ribbon.css), so together they give its extent
      const a = title.getBoundingClientRect(), b = artist.getBoundingClientRect();
      const parts = [a, b].filter((x) => x.width > 0);
      if (parts.length) {
        rect = {
          left: Math.min(...parts.map((x) => x.left)), right: Math.max(...parts.map((x) => x.right)),
          top: Math.min(...parts.map((x) => x.top)), bottom: Math.max(...parts.map((x) => x.bottom)),
        };
      }
    }
    return rect;
  }
  return { el: card, update, remeasure };
}
