// The Cascade song card: cover art, title with a thin glowing rule that fills with the song's
// progress (the view's underline sweep in small), and the artist / album line.
// The pure helpers at the top are tested under Node; mountSongCard() is the only DOM code and
// touches nothing until it is called.

// The text the card shows for a track, trimmed; null when nothing is playing.
export function cardText(track) {
  if (!track) return null;
  const s = (v) => (typeof v === "string" ? v.trim() : "");
  return { title: s(track.title) || "Unknown song", artist: s(track.artist), album: s(track.album) };
}

// What a change of track means for the card: "show" (it was hidden), "swap" (another song:
// crossfade to a new face), "text" / "art" (same song, update in place), "hide" or "none".
export function cardChange(prev, next) {
  if (!next) return prev ? "hide" : "none";
  if (!prev) return "show";
  if (prev.id !== next.id) return "swap";
  const a = cardText(prev), b = cardText(next);
  if (a.title !== b.title || a.artist !== b.artist || a.album !== b.album) return "text";
  if ((prev.art_url || "") !== (next.art_url || "")) return "art";
  return "none";
}

// Song progress 0..1 for the card's rule (0 when the duration is unknown).
export function songProgress(positionMs, durationMs) {
  if (!(durationMs > 0) || !(positionMs > 0)) return 0;
  return Math.min(1, positionMs / durationMs);
}

// Loads covers for the current request only: a load that finishes after a newer request is
// dropped, so a late cover can never land on the next song. load(url, done) is injectable.
export function createCoverGate(load) {
  let n = 0;
  return {
    request(url, onReady) {
      const mine = ++n;
      if (!url) return;
      load(url, (ok) => { if (ok && mine === n) onReady(url); });
    },
    clear() { n++; },
  };
}

function loadImage(url, done) {
  const img = new Image();
  img.onload = () => done(true);
  img.onerror = () => done(false);
  img.src = url;
}

const FADE_MS = 420;

// Mounts the card into `host` (an empty element). Returns
// { update(track), setStyle(style, placement), setProgress(frac), setSuppressed(bool) }.
export function mountSongCard(host, { load = loadImage } = {}) {
  const doc = host.ownerDocument;
  const el = (cls, parent) => {
    const e = doc.createElement("div");
    e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  };
  host.classList.add("song");
  const gate = createCoverGate(load);
  let shown = null;        // the track the current face shows
  let face = null;         // { root, art, img, title, artist, album, fill, fillTf }
  let visible = false, suppressed = false, style = "glass";

  function buildFace(track) {
    const root = el("song-face", host);
    const art = el("song-art", root);
    const ph = el("song-art-ph", art);           // placeholder: three stepped bars, the view's motif
    for (let i = 0; i < 3; i++) el("song-art-step s" + i, ph);
    const img = el("song-art-img", art);
    const text = el("song-text", root);
    const title = el("song-title", text);
    const rule = el("song-rule", text);
    const fill = el("song-rule-fill", rule);
    const sub = el("song-sub", text);
    const artist = doc.createElement("span");
    artist.className = "song-artist";
    const album = doc.createElement("span");
    album.className = "song-album";
    sub.append(artist, album);
    const f = { root, art, img, title, artist, album, fill, fillTf: "" };
    fillText(f, track);
    fillArt(f, track);
    return f;
  }

  function fillText(f, track) {
    const t = cardText(track);
    f.title.textContent = t.title;
    f.title.title = t.title;
    f.artist.textContent = t.artist;
    f.album.textContent = t.album;
    f.album.hidden = !t.album;
    f.root.classList.toggle("no-artist", !t.artist);
  }

  function fillArt(f, track) {
    f.art.classList.remove("has-art");
    f.img.style.backgroundImage = "";
    gate.request(track.art_url || "", (url) => {
      f.img.style.backgroundImage = `url("${url.replace(/"/g, "%22")}")`;
      f.art.classList.add("has-art");
    });
  }

  function retire(old) {
    if (!old) return;
    old.root.classList.remove("on");
    old.root.classList.add("off");
    setTimeout(() => old.root.remove(), FADE_MS + 80);
  }

  function enter(track) {
    const f = buildFace(track);
    void f.root.offsetWidth;   // start the fade from the hidden state
    f.root.classList.add("on");
    retire(face);
    face = f;
  }

  function sync() {
    const on = visible && !suppressed && style !== "off";
    host.classList.toggle("on", on);
  }

  return {
    update(track) {
      const change = cardChange(shown, track);
      if (change === "show" || change === "swap") enter(track);
      else if (change === "text") fillText(face, track);
      else if (change === "art") fillArt(face, track);
      else if (change === "hide") { gate.clear(); retire(face); face = null; }
      shown = track || null;
      visible = !!track;
      sync();
    },
    // style: glass | minimal | off; placement: top-left | top | top-right | bottom-left
    setStyle(nextStyle, placement) {
      style = nextStyle;
      host.className = `song style-${nextStyle} pos-${placement}`;
      sync();
    },
    setProgress(frac) {
      if (!face) return;
      const tf = `scaleX(${frac.toFixed(3)})`;
      if (tf !== face.fillTf) { face.fillTf = tf; face.fill.style.transform = tf; }
    },
    // hidden while the big title card (no timed lyrics) already shows the song
    setSuppressed(v) { suppressed = !!v; sync(); },
    // bottom edge in px of the card's space (style on, whatever the song), 0 when off
    reservedBottom() {
      if (style === "off") return 0;
      const r = host.getBoundingClientRect();
      return r.bottom;
    },
  };
}
