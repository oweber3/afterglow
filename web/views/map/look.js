// The Map's colours and type: Afterglow's, taken from the song's cover instead of from MapKit.
//
// Stanza's Map wears Apple Maps' navigation clothes (blue puck, red pin, MapKit's navy dark map
// with slate roofs and mauve and brick blocks, an iOS banner). Afterglow's views take their colour
// from the current album cover, so this module turns the cover into everything the map paints:
//
//   city       ground, roofs, tinted blocks, parks, street names: dark and low in saturation, from
//              track.palette (the backend's own extractor; nothing is extracted again here), so the
//              lyrics stay readable and the map still reads as this album
//   route      the trail, the puck, the end pin and the arrival ring: the album accent
//              (shared/prefs.js accentFor: a fixed accent_color wins over the album's)
//   surfaces   the banner and the arrival card: the shared glass look (tokens.css), tinted a touch
//              by the cover, with the shared text colours, radii and font
//
// All of it is worked out once per song (makeLook), never per frame. A new song fades from the old
// look to the new one over a moment (createLookTracker); a frame in between costs a handful of
// colour mixes, and a settled one costs nothing.
//
// A canvas cannot read CSS variables, so readTheme() reads the tokens it needs once, through
// getComputedStyle in the page and through a plain lookup in tests. THEME_FALLBACK repeats those
// token values for the places that cannot read them; tests/test_stanza_map.mjs checks the two
// still agree.
//
// Pure apart from getComputedStyle in the page's own readTheme call, so tests/test_stanza_map.mjs
// runs it in Node.

import { hexToRgb, rgbToHsv, hsvToRgb } from "../../shared/backdrop.js";
import { accentFor, paletteFromAccent } from "../../shared/prefs.js";
import { lyricsCanvasFont } from "../../shared/fonts.js";
import { smoothstep } from "./mapmath.js";

const HEX = /^#[0-9a-f]{6}$/i;
const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);
const channel = (n) => Math.max(0, Math.min(255, Math.round(n)));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// ---- the tokens a canvas needs ----------------------------------------------------------------

// What the map reads from tokens.css, by the name each piece goes by here.
export const THEME_TOKENS = Object.freeze({
  text: "--ag-white",
  caption: "--ag-white-60",
  line: "--ag-line",
  lineStrong: "--ag-line-strong",
  rim: "--ag-white-22",
  sheen: "--ag-white-08",
  panel: "--ag-quick-panel-fill",
  black: "--ag-black",
  ink: "--ag-home-on-accent",
  gold: "--ag-eclipse-gold",
  radiusBanner: "--ag-radius-22",
  radiusArrival: "--ag-radius-18",
  font: "--ag-font-player",
});

// The same tokens' values, for a canvas that cannot read them (and the Node tests' default).
export const THEME_FALLBACK = Object.freeze({
  text: "#fff",
  caption: "rgba(255, 255, 255, 0.6)",
  line: "rgba(255, 255, 255, 0.1)",
  lineStrong: "rgba(255, 255, 255, 0.18)",
  rim: "rgba(255, 255, 255, 0.22)",
  sheen: "rgba(255, 255, 255, 0.08)",
  panel: "rgba(30, 30, 32, 0.9)",
  black: "#000",
  ink: "#16100c",
  gold: "#ffb23a",
  radiusBanner: "22px",
  radiusArrival: "18px",
  font: '"Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif',
});

// "#rgb", "#rrggbb", "rgb(r, g, b)" and "rgba(r, g, b, a)" (commas or spaces) -> { rgb, a }, else null.
export function parseColor(text) {
  const s = String(text ?? "").trim().toLowerCase();
  let found = /^#([0-9a-f]{3})$/.exec(s);
  if (found) return { rgb: [...found[1]].map((c) => parseInt(c + c, 16)), a: 1 };
  found = /^#([0-9a-f]{6})$/.exec(s);
  if (found) return { rgb: hexToRgb(`#${found[1]}`), a: 1 };
  found = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (!found) return null;
  const a = found[4] === undefined ? 1 : found[4].endsWith("%") ? parseFloat(found[4]) / 100 : parseFloat(found[4]);
  return { rgb: [Number(found[1]), Number(found[2]), Number(found[3])], a: clamp01(a) };
}

export const cssRgba = (rgb, a = 1) => `rgba(${channel(rgb[0])},${channel(rgb[1])},${channel(rgb[2])},${(+a).toFixed(3)})`;
export const cssRgb = (rgb) => `rgb(${channel(rgb[0])},${channel(rgb[1])},${channel(rgb[2])})`;

function themeColour(get, name, fallback) {
  const parsed = parseColor(get(name)) || parseColor(fallback);
  return { rgb: parsed.rgb, a: parsed.a, css: cssRgba(parsed.rgb, parsed.a) };
}
function themeLength(get, name, fallback) {
  const n = parseFloat(get(name));
  return Number.isFinite(n) && n >= 0 ? n : parseFloat(fallback);
}

// The map's theme from a lookup (token name -> its text, "" when unknown). In the page:
//   readTheme((name) => getComputedStyle(document.documentElement).getPropertyValue(name))
export function readTheme(get = () => "") {
  const T = THEME_TOKENS;
  const F = THEME_FALLBACK;
  const font = String(get(T.font) || "").trim();
  return {
    text: themeColour(get, T.text, F.text),
    caption: themeColour(get, T.caption, F.caption),
    line: themeColour(get, T.line, F.line),
    lineStrong: themeColour(get, T.lineStrong, F.lineStrong),
    rim: themeColour(get, T.rim, F.rim),
    sheen: themeColour(get, T.sheen, F.sheen),
    panel: themeColour(get, T.panel, F.panel),
    black: themeColour(get, T.black, F.black),
    ink: themeColour(get, T.ink, F.ink),
    gold: themeColour(get, T.gold, F.gold),
    radii: {
      banner: themeLength(get, T.radiusBanner, F.radiusBanner),
      arrival: themeLength(get, T.radiusArrival, F.radiusArrival),
    },
    font: font || F.font,
  };
}

export const NEUTRAL_THEME = readTheme();

// ---- the typeface ------------------------------------------------------------------------------

// The lyric words and the cards' figures follow lyrics_font like every lyric view (shared/fonts.js);
// "view" is the shared player family. The street names keep that family whatever the setting says:
// they are map furniture, not lyrics.
const typeface = { style: "view", family: NEUTRAL_THEME.font };

export function setTypeface(style, family) {
  typeface.style = style || "view";
  typeface.family = family || NEUTRAL_THEME.font;
}
export const font = (weight, px) => lyricsCanvasFont(typeface.style, weight, px, typeface.family);
export const uiFont = (weight, px) => `${weight} ${px}px ${typeface.family}`;

// ---- the cover's colours -----------------------------------------------------------------------

// The look of a song with no cover: the same quiet slate-violet grey the "color" backdrop falls back to.
const NEUTRAL_COVER = Object.freeze(["#5a5a66", "#5a5a66", "#5a5a66"]);

// Up to three hex colours for a cover, or null: track.palette, else track.color spread into a
// palette the way a fixed accent is (prefs.js paletteFromAccent).
export function coverColours(track) {
  if (!track || typeof track !== "object") return null;
  const palette = Array.isArray(track.palette) ? track.palette.filter((c) => typeof c === "string" && HEX.test(c)) : [];
  if (palette.length >= 3) return palette.slice(0, 3).map((c) => c.toLowerCase());
  if (palette.length === 2) return [palette[0], palette[1], palette[1]].map((c) => c.toLowerCase());
  const one = palette[0] || (typeof track.color === "string" && HEX.test(track.color) ? track.color : null);
  return one ? paletteFromAccent(one.toLowerCase()) : null;
}

// How dark and how colourful the city may be: the lyrics sit on a banner, not on the city, but the
// map is the whole picture behind them, so it stays down in the shadows.
export const CITY = Object.freeze({
  groundValue: 0.16,
  groundSaturation: 0.45,   // of the cover colour's own, ...
  saturationCap: 0.3,       // ... and never more than this
  roofValues: [0.3, 0.38],  // two storeys of roof brightness
  roofSaturation: 0.42,
  tintValues: [0.34, 0.3, 0.36],
  tintSaturation: 0.5,
  tintCap: 0.38,
  warmValues: [0.3, 0.33, 0.36],
  parkValue: 0.26,
  treeValue: 0.4,
  edgeValue: 0.23,
  labelFill: 0.5,           // alpha of the street names
  labelHalo: 0.6,
  accentFloor: 0.62,        // the accent is lifted to at least this brightness, as the views do
});

const hsvOf = (hex) => rgbToHsv(hexToRgb(hex));

// Everything the city and the route paint, as plain [r, g, b] arrays (so two looks can be mixed).
function colours(cover, accentHex, theme) {
  const [c0, c1, c2] = cover.map(hsvOf);
  const cap = (s, k, limit = CITY.saturationCap) => Math.min(limit, s * k);
  const ground = hsvToRgb(c1[0], cap(c1[1], CITY.groundSaturation), CITY.groundValue);

  const [ha, sa, va] = hsvOf(accentHex);
  const accent = hsvToRgb(ha, sa, Math.max(va, CITY.accentFloor));

  const roofs = [];
  for (const value of CITY.roofValues) {
    // the roofs keep to the two main colours; the third is for the warm blocks and the parks
    for (const c of [c1, c0, c1]) roofs.push(hsvToRgb(c[0], cap(c[1], CITY.roofSaturation), value));
  }
  const tints = CITY.tintValues.map((value, i) => hsvToRgb(c0[0] + (i - 1) * 8, cap(c0[1], CITY.tintSaturation, CITY.tintCap), value));
  const warm = CITY.warmValues.map((value, i) => hsvToRgb(c2[0] + (i - 1) * 8, cap(c2[1], CITY.tintSaturation, CITY.tintCap), value));

  const surfaceTint = hsvToRgb(c1[0], cap(c1[1], 0.6, 0.4), 0.22);
  return {
    ground,
    roofs,
    tints,
    warm,
    park: hsvToRgb(c2[0], cap(c2[1], 0.5), CITY.parkValue),
    tree: hsvToRgb(c2[0], cap(c2[1], 0.55, 0.34), CITY.treeValue),
    edge: hsvToRgb(c1[0], cap(c1[1], 0.55), CITY.edgeValue),
    labelFill: hsvToRgb(c1[0], 0.1, 0.92),
    labelHalo: hsvToRgb(c1[0], cap(c1[1], 0.45), 0.07),
    accent,
    casing: hsvToRgb(ha, Math.min(1, sa * 1.1), 0.38),
    ahead: mix(accent, [255, 255, 255], 0.45),
    card: mix(theme.panel.rgb, surfaceTint, 0.35),
  };
}

// The strings a frame needs, made once with the look (and again for each step of a fade).
function finalize(c, theme, key) {
  return {
    key,
    c,
    theme,
    css: {
      ground: cssRgb(c.ground),
      edge: cssRgb(c.edge),
      labelFill: cssRgba(c.labelFill, CITY.labelFill),
      labelHalo: cssRgba(c.labelHalo, CITY.labelHalo),
      accent: cssRgb(c.accent),
      casing: cssRgb(c.casing),
      card: cssRgba(c.card, theme.panel.a),
    },
  };
}

// The look of a song. `track` is the feed's track (or null), `settings` the feed's settings (the
// fixed accent_color), `theme` from readTheme.
export function makeLook(track, settings, theme = NEUTRAL_THEME) {
  const cover = coverColours(track);
  const named = accentFor(track, settings).color;
  const accentHex = typeof named === "string" && HEX.test(named) ? named.toLowerCase() : null;
  const fixed = settings && typeof settings.accent_color === "string" && HEX.test(settings.accent_color);
  // With no cover and no accent of its own the route takes Afterglow's own gold.
  const accent = accentHex || (fixed ? settings.accent_color.toLowerCase() : null);
  const goldHex = `#${theme.gold.rgb.map((n) => channel(n).toString(16).padStart(2, "0")).join("")}`;
  const key = `${(cover || NEUTRAL_COVER).join(",")}|${accent || goldHex}`;
  return finalize(colours(cover || NEUTRAL_COVER, accent || goldHex, theme), theme, key);
}

export const NEUTRAL_LOOK = makeLook(null, null, NEUTRAL_THEME);

// ---- fading from one look to the next ------------------------------------------------------------

function lerpDeep(a, b, t) {
  return Array.isArray(a) ? a.map((v, i) => lerpDeep(v, b[i], t)) : a + (b - a) * t;
}

// A look part of the way to another (t 0 is `a`, 1 is `b`). The theme is the target's.
export function blendLooks(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const c = {};
  for (const name of Object.keys(b.c)) c[name] = lerpDeep(a.c[name], b.c[name], t);
  return finalize(c, b.theme, b.key);
}

export const LOOK_FADE_MS = 900;

// The look the frame at `nowMs` paints with. set() starts a fade to a new look from wherever the
// last one had got to; at() returns the same object until the next frame of a fade is due.
export function createLookTracker(initial = NEUTRAL_LOOK, { fadeMs = LOOK_FADE_MS } = {}) {
  let from = initial;
  let to = initial;
  let current = initial;
  let since = 0;
  let settled = true;
  return {
    set(look, nowMs = 0, instant = false) {
      if (look.key === to.key && look.theme === to.theme) return;
      from = current;
      to = look;
      since = nowMs;
      settled = !!instant || !(fadeMs > 0);
      if (settled) current = to;
    },
    at(nowMs = 0) {
      if (settled) return current;
      const t = (nowMs - since) / fadeMs;
      if (t >= 1) {
        current = to;
        settled = true;
      } else {
        current = blendLooks(from, to, smoothstep(t));
      }
      return current;
    },
    get target() { return to; },
  };
}
