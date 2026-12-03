// Font styles for the Bubbles view (settings `bubbles_clock_font`, `bubbles_song_font`). Pure, no DOM:
// a view puts the style on an element as data-font="<style>" and its CSS picks the family
// and weights for that style; the bundled fonts are declared in fonts.css.
//   system     the OS font: SF Pro on a Mac, Segoe UI on Windows
//   rounded    Nunito (soft, rounded; the Bubbles clock's original look)
//   clean      Inter (neutral, close to SF Pro on any system)
//   thin       Inter, light weights (lock-screen style)
//   serif      Newsreader (an editorial serif)
//   condensed  Roboto Condensed (tall and narrow)
export const FONT_STYLES = ["system", "rounded", "clean", "thin", "serif", "condensed"];
export const CLOCK_FONT_DEFAULT = "rounded";
export const SONG_FONT_DEFAULT = "system";

// The style for a setting: the URL override, then the settings field, then the default.
export function fontStyle(settings, key, fallback, fromUrl = null) {
  if (FONT_STYLES.includes(fromUrl)) return fromUrl;
  const v = settings ? settings[key] : undefined;
  return FONT_STYLES.includes(v) ? v : fallback;
}
