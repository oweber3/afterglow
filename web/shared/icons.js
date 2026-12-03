// Maps a lyric word to a Lucide icon file.
//
// Browser use:
//   import { loadIconData, iconFor } from "./icons.js";
//   await loadIconData();            // fetches ./data/icons.json once
//   const src = iconFor("rainin'");  // "icons/cloud-rain.svg" or null
//
// Node / tests use:
//   import { iconFor } from "./icons.js";
//   iconFor("rain", data);           // pass the parsed icons.json directly

const DATA_URL = new URL("./data/icons.json", import.meta.url);
const ICON_DIR = "icons/";

let loaded = null;

export async function loadIconData(url = DATA_URL) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load icons.json: ${response.status}`);
  loaded = await response.json();
  return loaded;
}

// Spellings people use in lyrics that are not plain stems.
const ALIASES = {
  nite: "night",
  tonite: "night",
  luv: "love",
  luvin: "love",
  lovin: "love",
};

// Removes quotes and punctuation around a word, and lowercases it.
// Keeps the trailing "'" of casual endings like "rainin'" by turning it into "in".
export function cleanWord(raw) {
  let w = String(raw ?? "").trim().toLowerCase();
  w = w.replace(/[’‘]/g, "'");
  w = w.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
  w = w.replace(/'s$/, "");
  w = w.replace(/in'$/, "in");
  w = w.replace(/'/g, "");
  return w;
}

// Possible base forms of a word, most likely first.
export function candidates(word) {
  const out = [word];
  const add = (c) => {
    if (c.length >= 2 && !out.includes(c)) out.push(c);
  };
  // undo doubled final consonant (running -> run, stopped -> stop)
  const undouble = (s) => (/([^aeiou])\1$/.test(s) ? s.slice(0, -1) : null);

  if (word.endsWith("ies") || word.endsWith("ied")) add(word.slice(0, -3) + "y");
  if (word.endsWith("es")) add(word.slice(0, -2));
  if (word.endsWith("s")) add(word.slice(0, -1));

  for (const suffix of ["ing", "in"]) {
    if (word.endsWith(suffix)) {
      const stem = word.slice(0, -suffix.length);
      add(stem);
      add(stem + "e");
      const u = undouble(stem);
      if (u) add(u);
    }
  }
  if (word.endsWith("ed")) {
    const stem = word.slice(0, -2);
    add(stem);
    add(stem + "e");
    const u = undouble(stem);
    if (u) add(u);
  }
  if (word.endsWith("ly")) add(word.slice(0, -2));
  return out;
}

// Returns the icon path (relative to web/shared/) or null.
export function iconFor(word, data = loaded) {
  if (!data) return null;
  const cleaned = cleanWord(word);
  if (!cleaned) return null;

  const base = ALIASES[cleaned] ?? cleaned;
  for (const form of candidates(base)) {
    if (Object.prototype.hasOwnProperty.call(data, form)) {
      return ICON_DIR + data[form] + ".svg";
    }
  }
  return null;
}
