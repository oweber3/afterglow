// Small drawings of each view (not screenshots: no album art or lyrics are shipped).
// Used by the home window and the tray flyout. Shapes are drawn by look.css (.pv-*),
// sized in container units, so one drawing works from a 44 px chip to a 200 px tile.

// view -> the elements inside it: [class, count] pairs, in order.
const PARTS = {
  album_art: [["art", 1], ["stack", 1]],
  bubbles: [["b", 3]],
  cascade: [["l", 4]],
  constellation: [["d", 5], ["l hi", 1]],
  floating: [["l", 3]],
  kinetic: [["k", 2]],
  lens: [["l", 1], ["w", 1]],
  aura: [["glow", 2], ["l hi", 1]],
  glass: [["gc", 1]],
  notifications: [["b", 3]],
  liquid: [["l", 4]],
  map: [["route", 1]],
  eclipse: [["esc", 1], ["l hi", 1], ["l", 1]],
  neon: [["n", 1], ["l", 1]],
  ribbon: [["band", 1]],
  off: [["off", 1]],
};

export const PREVIEW_VIEWS = Object.keys(PARTS);

// A <div class="pv pv-<view>"> drawing of `view`. art: the cover's URL, shown in the
// Album drawing when there is one.
export function previewEl(view, { art = null } = {}) {
  const v = Object.hasOwn(PARTS, view) ? view : "off";
  const el = document.createElement("div");
  const base = { notifications: "bubbles", liquid: "cascade" }[v] || v;
  el.className = `pv pv-${base}`;
  el.setAttribute("aria-hidden", "true");
  const inner = document.createElement("div");
  inner.className = "in";
  for (const [cls, n] of PARTS[v]) {
    for (let i = 0; i < n; i++) {
      const part = document.createElement(cls === "art" && art ? "img" : "i");
      part.className = cls;
      if (cls === "art" && art) {
        part.src = art;
        part.alt = "";
      }
      if (cls === "stack") {
        for (const c of ["l", "l hi", "l"]) {
          const line = document.createElement("i");
          line.className = c;
          part.append(line);
        }
      }
      if (cls === "off") part.textContent = "Off";
      inner.append(part);
    }
  }
  el.append(inner);
  return el;
}
