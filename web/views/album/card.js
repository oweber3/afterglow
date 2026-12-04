// The song card: the Album view's "Card and lyrics" layout (album_layout = "card").
//
// The big now-playing column (#left: cover, title, artist, album, progress, buttons) folds
// into a compact card at the top of the screen (card.css), and the lyrics take the rest.
// It is the same elements, not a copy, so there is only ever one title on screen, the small
// cover still opens the expanded cover, and the progress bar and buttons keep working (and
// still move into the expanded view while it is open). The cover cross-fades (artswap.js)
// and the text fades out and back in on a track change (#info.swap); with reduced motion
// those are short fades only (the cover's spring is off). Nothing playing hides it with the
// rest of the view (body.idle).
//
// Also the album line: the album's name under the artist, in both layouts.

// "Album - Single", "Album (EP)" and the like: the release type is noise on a now-playing screen.
const RELEASE = /\s*(?:[-–—]\s*(?:single|ep)|[([](?:single|ep)[)\]])\s*$/i;
const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();

// The album name to show for a track, or "" (none, or it just repeats the title: a single).
export function albumLine(track) {
  const raw = track && typeof track.album === "string" ? track.album.trim() : "";
  if (!raw) return "";
  const name = raw.replace(RELEASE, "").trim();
  if (!name) return "";
  const title = track && typeof track.title === "string" ? norm(track.title) : "";
  if (title && norm(name) === title) return "";
  return name;
}

// Fill the album line; hidden (no space taken) when off or there is nothing to show.
export function setAlbumText(el, track, show) {
  const text = show ? albumLine(track) : "";
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !text;
}

export const isCardLayout = (opts) => !!opts && opts.layout === "card";
