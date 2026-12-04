// Font styles for the Bubbles view (settings `bubbles_clock_font`, `bubbles_song_font`) and the lyric
// font of every lyric view (`lyrics_font`, below). Pure, no DOM of its own:
// a view puts the style on an element as data-font="<style>" and its CSS picks the family
// and weights for that style; the bundled fonts are declared in fonts.css.
//   system     the OS font: SF Pro on a Mac, Segoe UI on Windows
//   rounded    Nunito (soft, rounded; the Bubbles clock's original look)
//   clean      Inter (neutral, close to SF Pro on any system)
//   thin       Inter, light weights (lock-screen style)
//   serif      Newsreader (an editorial serif)
//   condensed  Roboto Condensed (tall and narrow)
//   heros      TeX Gyre Heros (a Helvetica clone, regular and bold only)
export const FONT_STYLES = ["system", "rounded", "clean", "thin", "serif", "condensed", "heros"];
export const CLOCK_FONT_DEFAULT = "rounded";
export const SONG_FONT_DEFAULT = "system";

// The style for a setting: the URL override, then the settings field, then the default.
export function fontStyle(settings, key, fallback, fromUrl = null) {
  if (FONT_STYLES.includes(fromUrl)) return fromUrl;
  const v = settings ? settings[key] : undefined;
  return FONT_STYLES.includes(v) ? v : fallback;
}

// ---- the lyric font (setting `lyrics_font`: "view" or one of FONT_STYLES) ----
// Every lyric view keeps its own font for "view". For a style, a view's CSS uses
//   font-family: var(--lyrics-font, <its own>)
//   font-weight: var(--lyrics-wb, <its bold weight>)    (main lyric text)
//   font-weight: var(--lyrics-wr, <its regular weight>) (lighter lyric text)
// and a canvas view builds its font string with lyricsCanvasFont.
const SANS = '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
const LYRICS_FAMILIES = {
  system: `-apple-system, BlinkMacSystemFont, "SF Pro Display", ${SANS}`,
  rounded: `"Afterglow Rounded", ${SANS}`,
  clean: `"Afterglow Clean", ${SANS}`,
  thin: `"Afterglow Clean", ${SANS}`,
  serif: `"Afterglow Serif", Georgia, "Times New Roman", serif`,
  condensed: `"Afterglow Condensed", "Arial Narrow", ${SANS}`,
  heros: `"Afterglow Heros", "Helvetica Neue", Helvetica, Arial, ${SANS}`,
};
// The bundled font a style needs loaded before text can be measured (none for view/system).
const LYRICS_FACES = { rounded: "Afterglow Rounded", clean: "Afterglow Clean", thin: "Afterglow Clean",
  serif: "Afterglow Serif", condensed: "Afterglow Condensed", heros: "Afterglow Heros" };

// The CSS font-family list for a style, or null for "view" (and anything unknown).
export function lyricsFamily(style) {
  return Object.prototype.hasOwnProperty.call(LYRICS_FAMILIES, style) ? LYRICS_FAMILIES[style] : null;
}

// The weight to draw with: the view's own weight, except "thin" (light: 300 for bold text, 200 else).
export function lyricsWeight(style, weight) {
  if (style !== "thin") return weight;
  return weight >= 600 ? 300 : 200;
}

// A canvas font string: "<weight> <px>px <family>", the view's family for "view".
export function lyricsCanvasFont(style, weight, px, viewFamily) {
  return `${lyricsWeight(style, weight)} ${px}px ${lyricsFamily(style) || viewFamily}`;
}

// The CSS custom properties for a style: name -> value, "" meaning "remove" (the view's own).
export function lyricsFontVars(style) {
  const fam = lyricsFamily(style);
  const thin = style === "thin";
  return {
    "--lyrics-font": fam || "",
    "--lyrics-wb": thin ? String(lyricsWeight(style, 800)) : "",
    "--lyrics-wr": thin ? String(lyricsWeight(style, 400)) : "",
  };
}

// Put a style's custom properties on an element's style (a CSSStyleDeclaration).
export function applyLyricsFontVars(style, decl) {
  for (const [k, v] of Object.entries(lyricsFontVars(style))) {
    if (v) decl.setProperty(k, v);
    else decl.removeProperty(k);
  }
}

// Load the bundled font a style needs (fontSet: document.fonts), so a view can measure with it
// before switching: resolves when it is loaded, failed or not needed. Never rejects.
export function loadLyricsFont(fontSet, style, sample = "Aa") {
  const face = LYRICS_FACES[style];
  if (!face || !fontSet || typeof fontSet.load !== "function") return Promise.resolve();
  const w = lyricsWeight(style, 800);
  return Promise.resolve()
    .then(() => fontSet.load(`${w} 100px "${face}"`, sample))
    .then(() => undefined, () => undefined);
}
