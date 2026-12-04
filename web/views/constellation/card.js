// The song card of the Constellation view: a small star-chart plate at the top with the
// cover, title and artist (DOM over the canvas, so it is not redrawn every frame).
// The pure helpers at the top have no DOM, for the tests; mountCard() builds the element.

// Geometry, in vmin (constellation.css uses the same numbers): the card's top edge and height.
export const CARD_TOP_VMIN = 3;
export const CARD_H_VMIN = 9.6;
const CARD_GAP_VMIN = 2.4;   // free sky under the card (the camera drift moves stars a little)

// Pixels at the top of the screen the star walk must leave free for the card.
export function cardReserve(mode, vmin) {
  if (mode === "off" || !(vmin > 0)) return 0;
  return (CARD_TOP_VMIN + CARD_H_VMIN + CARD_GAP_VMIN) * vmin;
}

// What the card shows for a track, or null (nothing playing: the card hides).
export function cardContent(track) {
  if (!track) return null;
  const title = String(track.title || "").trim();
  const artist = String(track.artist || "").trim();
  const album = String(track.album || "").trim();
  if (!title && !artist) return null;
  return {
    title: title || artist,
    sub: title ? [artist, album].filter(Boolean).join(" · ") : album,
    art: track.art_url || "",
  };
}

// A new key means a new card (cross-fade); the same key keeps the card as it is.
export function cardKey(track) {
  const c = cardContent(track);
  return c ? [track.id || "", c.art, c.title, c.sub].join("|") : "";
}

// ---- DOM ----

const STAR_SVG = '<svg viewBox="-10 -10 20 20" aria-hidden="true"><path d="M0-9Q1.4-1.4 9 0Q1.4 1.4 0 9Q-1.4 1.4-9 0Q-1.4-1.4 0-9Z"/></svg>';

function el(doc, cls, html) {
  const e = doc.createElement("div");
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

function makeLayer(doc, c) {
  const layer = el(doc, "cs-layer");
  const art = el(doc, "cs-art");
  const ph = el(doc, "cs-ph", STAR_SVG);
  const img = el(doc, "cs-img");
  art.append(ph, img);
  const who = el(doc, "cs-who");
  const t = el(doc, "cs-title"); t.textContent = c.title;
  const s = el(doc, "cs-sub"); s.textContent = c.sub;
  who.append(t, s);
  layer.append(art, who);
  if (c.art) {
    const im = new Image();
    im.decoding = "async";
    im.onload = () => {
      if (!layer.isConnected) return;   // a later song already replaced this card
      img.style.backgroundImage = `url("${c.art.replace(/"/g, "%22")}")`;
      art.classList.add("loaded");
    };
    im.src = c.art;
  }
  return layer;
}

// update(track, { mode, position, accent, reduced }): applies the card options and shows
// the track (cross-fading on a change of song).
export function mountCard(doc = document) {
  const root = el(doc, "cs-card hidden");
  root.setAttribute("aria-hidden", "true");
  const plate = el(doc, "cs-plate");
  root.append(plate);
  doc.body.append(root);
  let key = null, cur = null, accent = "";

  function update(track, { mode = "plate", position = "center", accent: acc, reduced = false } = {}) {
    root.dataset.style = mode;
    root.dataset.pos = position;
    root.classList.toggle("reduced", !!reduced);
    if (acc && acc !== accent) { accent = acc; root.style.setProperty("--cs-accent", acc); }
    const c = mode === "off" ? null : cardContent(track);
    root.classList.toggle("hidden", !c);
    const k = c ? cardKey(track) : "";
    if (!c || k === key) return;
    key = k;
    const next = makeLayer(doc, c);
    plate.append(next);
    const old = cur;
    cur = next;
    // next frame: the new layer fades (and, with motion, rises) in while the old one fades out
    requestAnimationFrame(() => requestAnimationFrame(() => {
      next.classList.add("on");
      if (old) {
        old.classList.remove("on");
        old.classList.add("out");
        setTimeout(() => old.remove(), 600);
      }
    }));
  }
  return { update, element: root };
}
