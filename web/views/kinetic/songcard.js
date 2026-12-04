// Kinetic's song card: the song and artist at the top of the screen, set like the lyrics (heavy
// type, tight spacing) with the album cover beside it. When a song starts, its words spring up
// one after another, the way the lyrics come in. The pure parts are exported for the tests.

export const START_SHOW_MS = 9000;   // "At start": how long the card stays after a song starts

// Is the card shown? mode: always | start | off. sinceMs: ms since this song appeared.
// synced: the view is showing timed lyrics (otherwise its own centre title card is up, so the
// top card would only repeat it).
export function cardShown(mode, sinceMs, synced, hasTrack) {
  if (!hasTrack || !synced || mode === "off") return false;
  if (mode === "start") return sinceMs < START_SHOW_MS;
  return true;
}

// The title's words, each with its delay index (long titles: the words after the 12th come in
// together, so the card is never still arriving after a couple of seconds).
export function titleWords(title) {
  const words = String(title || "").trim().split(/\s+/).filter(Boolean);
  return words.map((text, i) => ({ text, i: Math.min(i, 12) }));
}

const isHex = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);

// Mount the card on `root`. Returns { update(track, {shown, place, art, accent, still, reduced}) }.
export function mountSongCard(root, doc = document) {
  const el = (tag, cls) => { const n = doc.createElement(tag); n.className = cls; return n; };
  const card = el("div", "kc");
  card.setAttribute("aria-hidden", "true");   // the player bar already names the song
  const art = el("div", "kc-art");
  const img = el("div", "kc-img");
  art.append(img);
  const text = el("div", "kc-text");
  const title = el("div", "kc-title");
  const artist = el("div", "kc-artist");
  text.append(title, artist);
  card.append(art, text);
  root.append(card);

  let shownKey = "", artKey = "", shown = null, place = "", withArt = null, accent = "";
  function setArt(t) {
    const key = t.id + "|" + (t.art_url || "");
    if (key === artKey) return;
    artKey = key;
    img.classList.remove("on");
    img.style.backgroundImage = "none";
    art.style.backgroundColor = isHex(t.color) ? t.color : "";
    if (!t.art_url) return;
    const im = new Image();
    im.onload = () => {
      if (artKey !== key) return;   // the song changed while it loaded
      img.style.backgroundImage = `url("${t.art_url}")`;
      img.classList.add("on");
    };
    im.src = t.art_url;
  }
  function update(t, o) {
    if (o.place !== place) { place = o.place; card.dataset.place = place; }
    if (o.art !== withArt) { withArt = o.art; card.classList.toggle("noart", !withArt); }
    if (o.accent !== accent && isHex(o.accent)) { accent = o.accent; card.style.setProperty("--kc-accent", accent); }
    if (t) {
      const key = t.id + "|" + t.title + "|" + t.artist;
      if (key !== shownKey) {
        shownKey = key;
        title.textContent = "";
        for (const w of titleWords(t.title)) {
          const s = el("span", "kc-w");
          s.textContent = w.text;
          s.style.setProperty("--i", String(w.i));
          title.append(s, doc.createTextNode(" "));
        }
        artist.textContent = t.artist || "";
        // a new song while the card is up: the words come in again (new elements animate)
      }
      if (withArt) setArt(t);
    }
    const on = !!o.shown;
    if (on !== shown) { shown = on; card.classList.toggle("on", on); }
  }
  return { el: card, update };
}
