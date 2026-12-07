// Street names taken from the words of a lyric line: "Streetlights hum along the harbour wall"
// turns onto "Harbour Wall", "Meet me by the river" onto "River Rd", "Dancing in the kitchen light"
// onto "Kitchen Light Ln". Afterglow's own addition: Stanza's Map only ever shows the real street
// the route is on.
//
// Two pure pieces, no DOM and nothing random, so a song gets the same streets every time:
//   streetFromLine(text)       the street one line would turn onto, or null when it has no good phrase
//   planLyricStreets(texts)    which legs of a song get one (about one in three, never two in a row,
//                              and a chorus is always the same street), as an array of name|null
//
// The phrase is a concrete noun phrase: the words that follow an article or a possessive ("the
// harbour wall", "my kitchen"), best after a preposition ("along the harbour wall") and near the end
// of the line, or a capitalised place after a preposition ("down to Lisbon"). Pronouns, verbs and
// filler ("thing", "time", "way", "something") are never picked; a hand-made stoplist below stands
// in for a word list. At most two words, at most MAX_NAME characters with the suffix.

import { createSeed } from "./mapmath.js";

export const MAX_NAME = 18;      // the whole street name, suffix included
export const GAP = 2;            // legs between two lyric streets: one leg in three
const MAX_WORDS = 2;

const SUFFIXES = Object.freeze(["St", "Ave", "Ln", "Rd", "Way", "Blvd"]);

const set = (text) => new Set(text.split(/\s+/).filter(Boolean));

// Words that start a noun phrase ("that" is left out: it is mostly a pronoun in lyrics).
const DETERMINERS = set("the a an my your our his her their its this these those every each some");

const PREPOSITIONS = set(`along by on in under down across to at beside near over through into onto
  towards toward past behind beneath below above around inside outside between beyond from off up
  against within upon underneath alongside amid among`);

// Anything that is not a noun worth naming a street after: pronouns, auxiliaries and common verbs,
// conjunctions, adverbs, interjections. A phrase ends at the first of these.
const STOP = set(`i me you he she it we they us them him himself herself myself yourself itself
  ourselves themselves who whom whose which what where when why how that there here
  am is are was were be been being isn't aren't wasn't weren't do does did done doing don't doesn't didn't
  have has had having haven't hasn't hadn't will would can could shall should may might must won't
  wouldn't can't couldn't shouldn't i'm i've i'll i'd you're you've you'll you'd he's she's it's we're
  we've we'll we'd they're they've they'll they'd that's there's here's what's let's let's
  get gets got go goes going gone went come comes came coming take takes took make makes made
  say says said know knows knew see sees saw want wants need needs feel feels felt keep keeps kept
  hold holds held find finds found tell tells told give gives gave leave leaves left stay stays stayed
  sing sings sang run runs ran fall falls fell turn turns turned look looks looked hum hums
  begin begins began start starts end ends fade fades burn burns shine shines glow glows play plays
  dance dances move moves rise rises shake shakes break breaks cry cries fly flies ride rides wait waits
  call calls ring rings sleep sleeps dream dreams drift drifts fly sway sways
  and or but nor so yet if then than as because while until unless although though
  not no never nearly just still always ever even only also too very really almost maybe
  now again once twice soon already tonight today tomorrow yesterday more most less much many
  all any both few other another such own same else
  oh ooh yeah hey ah la na woah whoa mm hmm uh yeh ha doo da
  with without for of about like out away back down up off over`);

// Too vague to be a street: never picked, and a phrase holding one is dropped.
const FILLER = set(`way ways thing things time times something nothing everything anything someone
  everyone anyone nobody somebody everybody anybody stuff kind lot lots bit sort part sake one ones
  while moment reason`);

// Fine only when nothing better is in the line.
const WEAK = set("love loves heart hearts life night nights day days");

// A phrase ending in one of these already reads as a street, so it gets no suffix.
const PLACE_ENDINGS = set(`road rd street st lane ln avenue ave boulevard blvd highway hwy wall
  walls bridge square park pier hill hills row drive dr alley gardens garden station corner path
  walk terrace court crescent place close mews quay wharf`);

// Landscape and waterside words take a road: "River Rd", "Shore Rd".
const LANDSCAPE = set(`river water creek lake bay shore shoreline beach coast sea ocean harbour harbor
  canal stream brook valley forest woods meadow mountain mountains island cliff pond`);

// Words that mark a line as English: a song with few of them gets no lyric streets, because the
// stoplists above would not know its other language.
const ENGLISH = set(`the a an and to of in on you i me my we it is are was be for with that this
  your our they he she his her at by from up down all not no but so if what when how love`);

const stripEdges = (word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const asciiApostrophes = (text) => String(text ?? "").replace(/[‘’ʼ`´]/g, "'");

function tokens(text) {
  return asciiApostrophes(text).split(/\s+/).map(stripEdges).filter(Boolean);
}

const isWord = (word) => /^\p{L}[\p{L}'-]*$/u.test(word);
const isCapitalised = (word) => /^\p{Lu}\p{Ll}/u.test(word);

// The hash that picks a suffix: the same text always gives the same one (the seeded draw the rest of
// the Map uses, see mapmath.createSeed).
function hashOf(text) {
  return createSeed(`street|${text}`).value;
}

function titleCase(words) {
  return words.map((word) => word.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("-")).join(" ");
}

function withSuffix(words) {
  const last = words[words.length - 1];
  if (PLACE_ENDINGS.has(last)) return titleCase(words);
  if (LANDSCAPE.has(last)) return `${titleCase(words)} Rd`;
  const pick = Number(hashOf(words.join(" ")) % BigInt(SUFFIXES.length));
  return `${titleCase(words)} ${SUFFIXES[pick]}`;
}

// The last two words of the noun phrase starting at `from` (the noun is at its end: "old train
// station" -> "train station"), or null when there is no noun phrase there.
function phraseAt(lower, raw, from) {
  const found = phraseWords(lower, raw, from);
  const words = found.slice(-MAX_WORDS);
  if (!words.length || words.some((word) => FILLER.has(word) || word.length < 3)) return null;
  return words;
}

function phraseWords(lower, raw, from) {
  const words = [];
  for (let i = from; i < lower.length && words.length < MAX_WORDS + 2; i++) {
    const word = lower[i];
    if (!isWord(raw[i]) || STOP.has(word) || DETERMINERS.has(word) || PREPOSITIONS.has(word)) break;
    // A word that reads as a verb or an adverb ends the phrase rather than joining it.
    if (words.length && word.length > 4 && /(?:ing|ed|ly)$/.test(word)) break;
    if (!words.length && word.length > 4 && /ly$/.test(word)) break;
    words.push(word);
  }
  return words;
}

// How good a candidate is: after a preposition beats after an article alone, a place name beats
// both, the end of the line beats the start, and a weak word is a last resort.
function scoreOf(kind, index, count, words) {
  let score = kind === "place" ? 4.5 : kind === "prep" ? 3 : 1;
  score += count > 1 ? index / (count - 1) : 1;
  if (words.some((word) => WEAK.has(word))) score -= 2.5;
  return score;
}

// The street a line would turn onto, or null.
export function streetFromLine(text) {
  const raw = tokens(text);
  if (raw.length < 2) return null;
  const lower = raw.map((word) => word.toLowerCase());
  const mixedCase = /\p{Ll}/u.test(String(text)) && /\p{Lu}/u.test(String(text));
  let best = null;
  for (let i = 0; i < lower.length; i++) {
    let found = null;
    if (DETERMINERS.has(lower[i]) && i + 1 < lower.length) {
      const words = phraseAt(lower, raw, i + 1);
      if (words) found = { words, kind: i > 0 && PREPOSITIONS.has(lower[i - 1]) ? "prep" : "article" };
    } else if (mixedCase && i > 0 && PREPOSITIONS.has(lower[i - 1]) && isCapitalised(raw[i]) && raw[i] !== "I") {
      // a named place after a preposition: "down to Lisbon"
      const words = phraseAt(lower, raw, i);
      if (words) found = { words: words.length > 1 && !isCapitalised(raw[i + 1]) ? words.slice(0, 1) : words, kind: "place" };
    }
    if (!found) continue;
    const score = scoreOf(found.kind, i, lower.length, found.words);
    if (!best || score >= best.score) best = { score, words: found.words };
  }
  if (!best) return null;
  // Too long with two words: keep the last, which is the thing itself ("kitchen light" -> "light").
  for (const words of [best.words, best.words.slice(-1)]) {
    const name = withSuffix(words);
    if (name.length <= MAX_NAME) return name;
  }
  return null;
}

// A line as a key: the same words in the same order are the same line, whatever the punctuation or
// the case, so a chorus is recognised each time it comes back.
export function lineKey(text) {
  return tokens(text).join(" ").toLowerCase();
}

// Which legs of a song get a lyric street. `texts[i]` is the lyric of leg i ("" for none). Returns
// an array of names (or null) the same length, decided only by the texts:
//   * about one leg in three: a new street needs GAP legs without one before it;
//   * never two in a row: a line is only chosen when no leg beside any of its repeats has one;
//   * a repeated line is the same street every time it comes back, even where that breaks the spacing.
export function planLyricStreets(texts) {
  const list = Array.from(texts || [], (text) => String(text ?? ""));
  const out = new Array(list.length).fill(null);
  if (!list.length) return out;

  // Songs that are not in English have words the stoplists do not know; leave their streets alone.
  const all = list.flatMap((text) => tokens(text).map((word) => word.toLowerCase()));
  const known = all.filter((word) => ENGLISH.has(word)).length;
  if (all.length < 4 || known / all.length < 0.18) return out;

  const keys = list.map(lineKey);
  const places = new Map();   // key -> every leg that says it
  keys.forEach((key, index) => {
    if (!key) return;
    if (!places.has(key)) places.set(key, []);
    places.get(key).push(index);
  });
  const names = new Map();    // key -> its street, or null
  for (const key of places.keys()) names.set(key, streetFromLine(list[places.get(key)[0]]));

  const chosen = new Set();
  let last = -Infinity;       // the latest leg, so far, that has a street
  for (let index = 0; index < list.length; index++) {
    const key = keys[index];
    if (!key) continue;
    if (!chosen.has(key) && names.get(key) && index - last > GAP) {
      const spots = places.get(key);
      const touching = spots.some((spot) => [spot - 1, spot + 1].some((near) => near >= 0 && near < list.length
        && chosen.has(keys[near])));
      const repeated = spots.some((spot) => keys[spot + 1] === key);
      if (!touching && !repeated) chosen.add(key);
    }
    if (chosen.has(key)) {
      out[index] = names.get(key);
      last = index;
    }
  }
  return out;
}
