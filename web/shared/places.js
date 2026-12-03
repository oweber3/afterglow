// Place detection for lyric lines.
//
// Browser:  import { findPlace, ready } from './places.js'; await ready; findPlace(line)
//           (the data is fetched from ./data/places.json relative to this file)
// Node:     import { createPlaceFinder } from './places.js';
//           const { findPlace } = createPlaceFinder(JSON.parse(text));
//           or setPlacesData(data) to feed the module-level findPlace.
//
// findPlace(lineText) returns {name, display, kind, aliases?, matched} or null.
// Matching is by whole words, case-insensitive and accent-insensitive, longest
// phrase first. Rules for special entries (see tools/build_places.py):
//   exact  phrase only matches with its original capitalization (NYC, LA, the Bay)
//   amb    ambiguous common word (Mobile, Nice, Reading): matches only when it is
//          capitalized and not the first word of the line/sentence, or follows
//          in/to/from/at on a line that has no capitals at all. Title-Case lines
//          and ALL-CAPS lines carry no capitalization signal, so there the word
//          must follow in/to/from/at.

const PREPS = new Set(['in', 'to', 'from', 'at']);
const TOKEN_RE = /[\p{L}\p{N}]+/gu;
const MARK_RE = /\p{M}/gu;

function stripAccents(s) {
  return s.normalize('NFD').replace(MARK_RE, '');
}

function phraseTokens(s) {
  return (stripAccents(s).toLowerCase().match(TOKEN_RE)) || [];
}

function isUpper(ch) {
  return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

// Letters+digits only, with the first letter case-folded, so "The Bay" == "the Bay".
function exactForm(s) {
  const t = stripAccents(s).replace(/[^\p{L}\p{N}]/gu, '');
  return t.charAt(0).toLowerCase() + t.slice(1);
}

export function createPlaceFinder(data) {
  const places = Array.isArray(data) ? data : (data && data.places) || [];
  // first token -> candidate phrases, longest first
  const byFirst = new Map();
  const seen = new Set();

  for (const entry of places) {
    const exactSet = new Set((entry.exact || []).map(exactForm));
    const phrases = [entry.name, ...(entry.aliases || [])];
    for (const p of phrases) {
      const toks = phraseTokens(p);
      if (!toks.length) continue;
      const key = toks.join(' ');
      if (seen.has(key)) continue; // first claimant wins (build script orders by priority)
      seen.add(key);
      const rec = {
        entry,
        toks,
        len: toks.length,
        chars: key.length,
        exact: exactSet.has(exactForm(p)) ? exactForm(p) : null,
        amb: !!entry.amb,
        // all-caps abbreviation (LA, ATL, DC): ignore on all-caps lines / "la la la" repeats
        abbrev: exactSet.has(exactForm(p)) && /^[\p{Lu}\p{N}.\s]+$/u.test(p),
      };
      let list = byFirst.get(toks[0]);
      if (!list) byFirst.set(toks[0], (list = []));
      list.push(rec);
    }
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.len - a.len || b.chars - a.chars);

  function findPlace(lineText) {
    if (!lineText || typeof lineText !== 'string') return null;
    const text = stripAccents(lineText);
    const toks = [];
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(text)) !== null) {
      toks.push({ w: m[0].toLowerCase(), s: m.index, e: m.index + m[0].length });
    }
    if (!toks.length) return null;

    let hasLower = false;
    let hasUpper = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === ch.toLowerCase() && ch !== ch.toUpperCase()) hasLower = true;
      else if (isUpper(ch)) hasUpper = true;
      if (hasLower && hasUpper) break;
    }
    const allCaps = hasUpper && !hasLower;
    const noCaps = !hasUpper;
    // Title Case line: every longer word starts with a capital, so capitals tell us nothing.
    let longWords = 0;
    let longCapped = 0;
    for (const t of toks) {
      if (t.e - t.s > 3 && !/^\p{N}/u.test(text.slice(t.s, t.e))) {
        longWords++;
        if (isUpper(text.charAt(t.s))) longCapped++;
      }
    }
    const titleCase = longWords >= 3 && longCapped === longWords;
    const noCapSignal = allCaps || titleCase;

    let best = null;
    let bestStart = 0;
    for (let i = 0; i < toks.length; i++) {
      const cands = byFirst.get(toks[i].w);
      if (!cands) continue;
      for (const c of cands) {
        if (best && c.len < best.len) break; // list is longest-first; nothing better here
        if (i + c.len > toks.length) continue;
        let ok = true;
        for (let k = 1; k < c.len; k++) {
          if (toks[i + k].w !== c.toks[k]) { ok = false; break; }
        }
        if (!ok) continue;
        const slice = text.slice(toks[i].s, toks[i + c.len - 1].e);
        if (c.exact !== null) {
          if (exactForm(slice) !== c.exact) continue;
          if (c.abbrev) {
            if (allCaps) continue;
            // "LA LA LA" style repetition is a vocalization, not a place
            const prev = toks[i - 1];
            const next = toks[i + c.len];
            if ((prev && prev.w === c.toks[0]) || (next && next.w === c.toks[0])) continue;
          }
        }
        if (c.amb) {
          const prev = i > 0 ? toks[i - 1] : null;
          const afterPrep = prev !== null && PREPS.has(prev.w);
          let ok2 = false;
          if (noCapSignal) {
            ok2 = afterPrep;
          } else if (noCaps) {
            ok2 = afterPrep;
          } else if (isUpper(text.charAt(toks[i].s))) {
            // not the first word of the line or of a sentence
            let sentenceStart = i === 0;
            if (!sentenceStart) {
              const gap = text.slice(prev.e, toks[i].s);
              sentenceStart = /[.!?]/.test(gap);
            }
            ok2 = !sentenceStart;
          }
          if (!ok2) continue;
        }
        if (!best || c.len > best.len) { // equal length: leftmost wins
          best = c;
          bestStart = i;
        }
        break; // longest valid candidate for this start position
      }
    }
    if (!best) return null;
    const e = best.entry;
    const out = { name: e.name, display: e.display, kind: e.kind };
    if (e.aliases) out.aliases = e.aliases;
    out.matched = text.slice(toks[bestStart].s, toks[bestStart + best.len - 1].e);
    return out;
  }

  return { findPlace, size: seen.size };
}

// ---- module-level finder (browser use) -------------------------------------

let current = null;

export function setPlacesData(data) {
  current = createPlaceFinder(data);
  return current;
}

export function findPlace(lineText) {
  return current ? current.findPlace(lineText) : null;
}

export function placesLoaded() {
  return current !== null;
}

// Fetch the data file (default: ./data/places.json next to this module).
export async function loadPlaces(url) {
  const target = url || new URL('./data/places.json', import.meta.url);
  const res = await fetch(target);
  if (!res.ok) throw new Error(`places.json: HTTP ${res.status}`);
  setPlacesData(await res.json());
  return current;
}

// In a browser, start loading immediately; await `ready` before relying on findPlace.
export const ready =
  typeof document !== 'undefined' ? loadPlaces().catch(() => null) : Promise.resolve(null);
