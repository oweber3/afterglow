// Look settings the views follow: lyric text size, fixed accent colour, Bubbles place card,
// each view's background, the lyric font and alignment.
// Pure helpers, no imports and no DOM, so the palette function can be copied as is (the glow
// overlay does that). A missing or invalid field means the default, so an older backend works.

export const TEXT_SCALE_MIN = 0.75;
export const TEXT_SCALE_MAX = 1.5;
const MIN_BRIGHTNESS = 0.55; // every colour must stay visible on black, as in afterglow/color.py

const clampScale = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, v)) : null);

// A view's lyric text size: lyrics_text_scale_views[view] ({"bubbles": 1.15, ...}) when it has
// one, else lyrics_text_scale (every view's size before the per-view sizes existed). A finite
// number, clamped to 0.75..1.5; anything else is skipped, and with neither the size is 1.
// `view` is the view's folder name (album, bubbles, ...); without it only lyrics_text_scale counts.
export function textScale(settings, view) {
  const views = settings ? settings.lyrics_text_scale_views : undefined;
  const own = view && views && typeof views === "object" && Object.hasOwn(views, view) ? clampScale(views[view]) : null;
  if (own !== null) return own;
  return clampScale(settings ? settings.lyrics_text_scale : undefined) ?? 1;
}

// accent_color: "#rrggbb" (any case) -> lower-case hex; "album" or anything else -> null.
export function fixedAccent(settings) {
  const v = settings ? settings.accent_color : undefined;
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null;
}

// <view>_background: "black", "art" (blurred album art), "color" (soft album colours), "pools"
// (bright pools of the album's colors drifting slowly) or "cover" (the album art itself, sharp,
// filling the screen; drag to pan). The Album view has no "cover": its own sharp cover sits in
// front of its background already.
// A missing or unknown value means the view's default: "color" for the Album view, else "black".
export const BACKGROUNDS = ["black", "art", "color", "pools", "cover"];
export const ALBUM_BACKGROUNDS = ["black", "art", "color", "pools"];
export function backgroundsFor(view) {
  return view === "album" ? ALBUM_BACKGROUNDS : BACKGROUNDS;
}
export function backgroundDefault(view) {
  return view === "album" ? "color" : "black";
}
export function backgroundMode(settings, view) {
  const v = settings ? settings[view + "_background"] : undefined;
  return backgroundsFor(view).includes(v) ? v : backgroundDefault(view);
}

// lyrics_font: "view" (each view keeps its own font) or a bundled font style (fonts.js
// FONT_STYLES; listed here too so this file keeps no imports). Anything else: "view".
export const LYRICS_FONTS = ["view", "system", "rounded", "clean", "thin", "serif", "condensed", "heros"];
export function lyricsFont(settings) {
  const v = settings ? settings.lyrics_font : undefined;
  return LYRICS_FONTS.includes(v) ? v : "view";
}

// lyrics_align: "view" (each view's own layout), "left" or "center". Anything else: "view".
export const LYRICS_ALIGNS = ["view", "left", "center"];
export function lyricsAlign(settings) {
  const v = settings ? settings.lyrics_align : undefined;
  return LYRICS_ALIGNS.includes(v) ? v : "view";
}

// lyrics_full_line: a look that hides the words still to come shows the whole line instead, those
// words gray until each is sung (for singing along). Off unless it is really true.
export const AHEAD_OPACITY = 0.45;   // a word still to come, where a look draws it itself
export function fullLine(settings) {
  return !!settings && settings.lyrics_full_line === true;
}

// The hover player bar: controlbar_hide ("fast", "normal", "slow", "never": how long it stays after
// the mouse stops), controlbar_position ("bottom" or "top") and controlbar_size ("normal" or
// "compact"). Anything else (or a backend without them): normal, bottom, normal. "normal" follows the
// cursor's own idle timer (cursor.js); fast and slow have their own, in ms.
export const CONTROLBAR_HIDES = ["fast", "normal", "slow", "never"];
export const CONTROLBAR_POSITIONS = ["bottom", "top"];
export const CONTROLBAR_SIZES = ["normal", "compact"];
export const CONTROLBAR_HIDE_MS = { fast: 1500, slow: 6000 };
export function controlBarPrefs(settings) {
  const pick = (key, list, fallback) => (settings && list.includes(settings[key]) ? settings[key] : fallback);
  return {
    hide: pick("controlbar_hide", CONTROLBAR_HIDES, "normal"),
    position: pick("controlbar_position", CONTROLBAR_POSITIONS, "bottom"),
    size: pick("controlbar_size", CONTROLBAR_SIZES, "normal"),
  };
}

// bubbles_place_card: false only when it is exactly false.
export function placeCardOn(settings) {
  return !(settings && settings.bubbles_place_card === false);
}

// bubbles_map_moments: journey and mood maps as well as real places (only while the place card
// is on). Off only when it is exactly false, so an older backend without the key keeps them on.
export function mapMomentsOn(settings) {
  return placeCardOn(settings) && !(settings && settings.bubbles_map_moments === false);
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}
function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}
function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

// A 3-colour palette from one colour: [the colour, a hue-shifted companion, a lighter
// opposite-shifted one], all lifted to at least the backend's minimum brightness so they glow
// on black. The first entry is the accent itself (lifted if it was too dark).
export function paletteFromAccent(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const [h, s, v] = rgbToHsv(hexToRgb(hex));
  const lift = (x) => Math.max(x, MIN_BRIGHTNESS);
  const main = rgbToHex(hsvToRgb(h, s, lift(v)));
  const second = rgbToHex(hsvToRgb(h + 28, s, lift(v * 0.85)));
  const third = rgbToHex(hsvToRgb(h - 28, s * 0.5, 1));
  return [main, second, third];
}

// What a view uses as its accent: {color, palette}. A fixed accent_color wins; otherwise the
// track's own values (undefined when there is no track, so each view's own fallback applies).
export function accentFor(track, settings) {
  const fixed = fixedAccent(settings);
  if (fixed) {
    const palette = paletteFromAccent(fixed);
    return { color: palette[0], palette };
  }
  return {
    color: track ? track.color : undefined,
    palette: track ? track.palette : undefined,
  };
}
