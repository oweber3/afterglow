// Neon's song card: a small sign hanging at the top of the wall, the song in lit tubes over its
// glass outline and the artist under it in small lit letters, inside a glowing frame.
// When a song starts the sign strikes on with a flicker (an opacity animation in neon.css, so
// it costs no layout or paint). The pure parts are exported for the tests.

export const START_SHOW_MS = 9000;   // "At start": how long the card stays after a song starts
export const MIN_FIT = 0.55;         // a long title shrinks to fit, down to this much of its size

// Is the card shown? mode: always | start | off. sinceMs: ms since this song appeared.
// synced: timed lyrics are on screen (otherwise the view's own centre sign shows the song).
export function cardShown(mode, sinceMs, synced, hasTrack) {
  if (!hasTrack || !synced || mode === "off") return false;
  if (mode === "start") return sinceMs < START_SHOW_MS;
  return true;
}

// Font scale that fits text `naturalPx` wide into `boxPx` (1 when it fits; never below MIN_FIT).
export function fitScale(naturalPx, boxPx) {
  if (!(naturalPx > 0) || !(boxPx > 0) || naturalPx <= boxPx) return 1;
  return Math.max(MIN_FIT, boxPx / naturalPx);
}

// One tube of text: the glass outline (.t) and the lit stack (.lit: bloom, glow, core), the same
// layers the lyrics use (neon.css .w).
function tube(doc, text, cls) {
  const w = doc.createElement("span");
  w.className = "w " + cls;
  const t = doc.createElement("span");
  t.className = "t";
  t.textContent = text;
  const lit = doc.createElement("span");
  lit.className = "lit nc-lit";
  for (const c of ["b", "g", "k"]) {
    const s = doc.createElement("span");
    s.className = c;
    s.textContent = text;
    lit.append(s);
  }
  w.append(t, lit);
  return w;
}

// Mount the card on `root`. Returns { el, update(track, {shown, frame, place}) , refit() }.
export function mountSongCard(root, doc = document) {
  const card = doc.createElement("div");
  card.className = "nc";
  card.setAttribute("aria-hidden", "true");   // the player bar already names the song
  root.append(card);
  let key = "", shown = null, frame = "", place = "", fitW = 0;
  let title = null, artist = null;

  function build(t) {
    card.textContent = "";
    const glass = doc.createElement("div");
    glass.className = "nc-glass";             // the frame's unlit glass
    const lit = doc.createElement("div");
    lit.className = "nc-frame nc-lit";        // the frame's light
    const box = doc.createElement("div");
    box.className = "nc-box";
    title = tube(doc, t.title || "", "nc-title");
    box.append(title);
    artist = null;
    if (t.artist) {
      // small type is too fine for tubes: the artist is lit lettering (filled, with a glow)
      artist = doc.createElement("span");
      artist.className = "nc-artist nc-lit";
      artist.textContent = t.artist;
      box.append(doc.createElement("br"), artist);
    }
    card.append(glass, lit, box);
    fitW = 0;
  }
  // Shrink a title or artist too wide for the card (measured at the CSS size).
  function refit() {
    const W = (doc.defaultView && doc.defaultView.innerWidth) || 0;
    if (!title || W === fitW) return;
    fitW = W;
    const box = W * 0.7;
    for (const w of [title, artist]) {
      if (!w) continue;
      w.style.fontSize = "";
      const s = fitScale(w.offsetWidth, box);
      if (s < 1) {
        const base = parseFloat(doc.defaultView.getComputedStyle(w).fontSize) || 0;
        w.style.fontSize = `${(base * s).toFixed(2)}px`;
      }
    }
  }
  function update(t, o) {
    if (o.frame !== frame) { frame = o.frame; card.dataset.frame = frame; }
    if (o.place !== place) { place = o.place; card.dataset.place = place; }
    if (t) {
      const k = t.id + "|" + t.title + "|" + t.artist;
      if (k !== key) { key = k; build(t); }   // new elements: the strike plays again
    }
    const on = !!o.shown && !!t;
    if (on !== shown) { shown = on; card.classList.toggle("on", on); }
    if (on) refit();
  }
  return { el: card, update, refit: () => { fitW = 0; } };
}
