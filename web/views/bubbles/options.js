// Header and background options of the bubbles view. They are chosen in the app's settings
// window and arrive on the feed's `settings` message; a URL parameter overrides them (for
// testing). Pure, no DOM.
export const HEADER_VALUES = ["song", "clock", "both", "none"];
export const BG_VALUES = ["black", "art", "color"];

// URL parameter, then the settings field, then the default (the first value).
export function pickOption(values, fromUrl, fromSettings) {
  if (values.includes(fromUrl)) return fromUrl;
  if (values.includes(fromSettings)) return fromSettings;
  return values[0];
}

// localStorage keys an earlier version used for a per-monitor choice: to be removed.
export function staleKeys(keys) {
  return keys.filter((k) => /^afterglow\.bubbles\.(header|background)\./.test(k));
}

// Clicking the header steps through every option: song, clock, both, none, song, ...
// ("none" leaves an empty strip; a click there brings the song back).
const CLICK_CYCLE = ["song", "clock", "both", "none"];
export function nextHeader(current) {
  const i = CLICK_CYCLE.indexOf(current);
  return CLICK_CYCLE[(i + 1) % CLICK_CYCLE.length];
}
