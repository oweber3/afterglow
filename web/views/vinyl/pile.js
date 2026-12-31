// Which cover is on the stand and which are on the pile. Pure, no DOM.
//
// The app isn't told what plays next, so the pile holds what has played: when an album gives way
// to another, its cover leaves the stand for the top of the pile.

export const PILE_MAX = 24;            // beyond this the lowest one goes: nobody can see it
export const KEEP_MS = 12 * 3600_000;  // a pile left longer than this is cleared away
export const STORE_KEY = "afterglow.vinyl.pile";

// The same number for the same cover, so a sleeve lies the same way every time it is drawn.
export function seedOf(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

export function coverOf(track) {
  return { id: track.id ?? null, url: track.art_url || null, album: track.album ? `${track.artist || ""}\n${track.album}` : "" };
}

// One album's songs share a cover, even when its picture arrives in two versions.
export function sameCover(a, b) {
  return !!a && !!b && ((a.id !== null && a.id === b.id) || (!!a.url && a.url === b.url) || (!!a.album && a.album === b.album));
}

export function createPile(saved = null) {
  let stand = saved?.stand || null;
  let pile = saved?.pile || [];
  return {
    get stand() { return stand; },
    get pile() { return pile; },
    // Put `cover` on the stand. Returns "same" (nothing to do), "swap" (a better picture of the
    // cover already there, or the first one) or "stack" (the old one goes to the pile).
    show(cover) {
      if (sameCover(stand, cover)) {
        const url = cover.url || stand.url;
        const changed = url !== stand.url;
        stand = { ...cover, url };
        return changed ? "swap" : "same";
      }
      const old = stand;
      stand = cover;
      // An album played again is taken back out of the pile.
      pile = pile.filter((c) => !sameCover(c, cover));
      if (!old) return "swap";
      pile = [...pile, old].slice(-PILE_MAX);
      return "stack";
    },
    // A cover whose picture is gone (the app cleared it).
    drop(url) { pile = pile.filter((c) => c.url !== url); },
  };
}

const clean = (c) => (c && typeof c === "object" && (c.url === null || (typeof c.url === "string" && /^\/art\/[\w.-]+$/.test(c.url)))
  ? { id: typeof c.id === "string" ? c.id : null, url: c.url, album: typeof c.album === "string" ? c.album : "" } : null);

export function loadPile(storage, now = Date.now()) {
  try {
    const raw = JSON.parse(storage.getItem(STORE_KEY));
    if (!raw || !(now - raw.at >= 0 && now - raw.at < KEEP_MS) || !Array.isArray(raw.pile)) return null;
    return { stand: clean(raw.stand), pile: raw.pile.map(clean).filter(Boolean).slice(-PILE_MAX) };
  } catch { return null; }
}

export function savePile(storage, { stand, pile }, now = Date.now()) {
  try { storage.setItem(STORE_KEY, JSON.stringify({ at: now, stand, pile })); } catch { /* full or unavailable */ }
}
