// Header and background options of the bubbles view. They are chosen in the app's settings
// window and arrive on the feed's `settings` message; a URL parameter overrides them (for
// testing). Pure, no DOM.
export const HEADER_VALUES = ["song", "clock", "both", "none"];
export const BG_VALUES = ["black", "art"];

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
