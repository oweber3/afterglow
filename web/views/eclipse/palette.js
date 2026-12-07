import { fixedAccent } from "../../shared/prefs.js";

const FADE_MS = 1500;
const HEX = /^#[0-9a-f]{6}$/i;
const valid = (value) => typeof value === "string" && HEX.test(value);

export function rgb(hex) {
  const bits = Number.parseInt(hex.slice(1), 16);
  return [(bits >> 16) / 255, ((bits >> 8) & 255) / 255, (bits & 255) / 255];
}

export function songPalette(track, settings, tokens) {
  // The backend has already extracted a palette from the cover. It can also
  // send a colour before the art arrives, so check for an actual cover.
  const colours = track?.art_url
    ? [track.color, ...(Array.isArray(track.palette) ? track.palette : [])].filter(valid)
    : [];
  const main = colours[0] || tokens.amber;
  const companion = colours.find((colour) => colour !== main) || main;
  const base = rgb(companion), vivid = rgb(main), ink = rgb(tokens.ink);
  const accent = fixedAccent(settings) || main;
  return {
    accent,
    main,
    values: [
      ...base.map((c) => c * 0.085),
      ...vivid.map((c) => c * 0.83),
      ...rgb(colours[0] || tokens.gold).map((c, i) => c * 0.55 + ink[i] * 0.45),
    ],
  };
}

export function paletteFade(initial) {
  const from = new Float32Array(initial);
  const to = new Float32Array(initial);
  const colours = new Float32Array(initial);
  let started = -Infinity;

  function step(now) {
    const left = 1 - Math.min(1, Math.max(0, (now - started) / FADE_MS));
    // Smooth at both ends, including when fading again from an in-flight mix.
    const weight = left * left * (3 - 2 * left);
    for (let i = 0; i < colours.length; i++) colours[i] = to[i] + (from[i] - to[i]) * weight;
    return colours;
  }

  return {
    step,
    active: (now) => now - started < FADE_MS,
    set(next, now) {
      if (next.every((v, i) => Math.fround(v) === to[i])) return;
      from.set(step(now));
      to.set(next);
      started = now;
    },
  };
}
