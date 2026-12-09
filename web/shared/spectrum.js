// Sample equally spaced centres across the audio feed's bands, bass first.
// An older or invalid feed returns null so the view can fall back to level.
export function resampleSpectrum(spectrum, count) {
  if (!Array.isArray(spectrum) || spectrum.length < 2 || !Number.isInteger(count) || count < 1) return null;
  if (!spectrum.every((value) => Number.isFinite(value))) return null;
  const last = spectrum.length - 1;
  return Array.from({ length: count }, (_, i) => {
    const position = Math.min(last, Math.max(0, (i + .5) / count * spectrum.length - .5));
    const low = Math.floor(position), high = Math.min(last, low + 1);
    const value = spectrum[low] + (spectrum[high] - spectrum[low]) * (position - low);
    return Math.max(0, Math.min(1, value));
  });
}
