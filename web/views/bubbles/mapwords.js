// Map moments: lines that are about going somewhere or about a kind of place, without naming
// a real one. classifyLine() finds "journey" lines (leaving, distance: "drive away", "miles
// away", "long way home") and "mood" places (town, city, road, ocean, home). planMoments()
// decides which of a song's lines actually get a card, so they stay a treat, not a pattern.
// Pure: no DOM, tested in tests/test_mapwords.mjs. Real places (places.js) always win; the
// caller passes them in.

export const MOOD_KINDS = ["town", "city", "road", "ocean", "home"];
export const MOMENT_GAP = 4;     // a mood/journey card at most every 4 lines (3 lines without one between)
export const REPEAT_GAP = 16;    // the same line (a chorus) gets a card at most once in 16 lines

// Straight quotes and plain hyphens, one character for one, so indexes match the original.
const clean = (s) => String(s || "").replace(/[‘’ʼ`]/g, "'").replace(/[‐-―]/g, "-");

const AWAY_VERBS = "drive|drives|drove|driving|ride|rides|rode|riding|run|runs|ran|running|walk|walks|walked|walking|" +
  "fly|flies|flew|flying|sail|sails|sailed|sailing|drift|drifts|drifted|drifting|head|heads|headed|heading|" +
  "roll|rolls|rolled|rolling|going|went|slip|slipped|slipping|move|moves|moved|moving|pull|pulled|pulling";
const PLACEISH = "town|city|place|state|country|house|home|coast|valley|county|neighbourhood|neighborhood";

const JOURNEY = [
  new RegExp(`\\b(?:${AWAY_VERBS})\\s+(?:so\\s+|far\\s+)?away\\b(?!\\s+from\\s+(?:me|you|him|her|us|them|it|love|the\\s+truth)\\b)`),
  /\b(?:get|gets|got|getting)\s+(?:far\s+)?away\b(?!\s+(?:with|from\s+(?:it|that|this|me|you|him|her|them)\b))/,
  new RegExp(`\\b(?:leave|leaves|leaving|left)\\s+(?:this|that|the|my|our|your|his|her)\\s+(?:little\\s+|old\\s+|small\\s+|whole\\s+|sleepy\\s+)?(?:${PLACEISH})\\b`),
  /\b(?:leave|leaves|leaving|left)\s+(?:town|home|tonight|today|tomorrow|for\s+good|at\s+dawn|at\s+first\s+light|in\s+the\s+morning|on\s+the\s+(?:first|next|last|early|morning|midnight)\b)/,
  /\b(?:i'm|im|i\s+am|we're|we\s+are|you're|you\s+are|she's|he's|they're)\s+leaving\s*(?:[.,!?;:-]|$)/,
  /\b(?:\d+|a\s+(?:hundred|thousand|million)|(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]+(?:hundred|thousand))?|hundred|thousand|hundreds\s+of|thousands\s+of|so\s+many|too\s+many|a\s+few|for)\s+miles\b/,
  /\bmiles\s+(?:away|from|and\s+miles|to\s+go|behind)\b/,
  /\b(?:a|the|this)\s+long\s+(?:way|road|ride|drive)\s+(?:home|back|from\s+home)\b/,
  /\bfar\s*,?\s*(?:far\s+)?(?:away|from\s+(?:here|home|you|me|this))\b/,
  /\bfaraway\b/,
  /\bhit\s+the\s+road\b/,
  /\b(?:catch|catching|caught|take|taking|took|board|boarding|boarded|on|missed|miss)\s+(?:the|a|that|this|my)\s+(?:last\s+|next\s+|late\s+|early\s+|midnight\s+|morning\s+|night\s+|slow\s+|(?:north|south|east|west)bound\s+)?(?:train|bus|plane|flight|ferry)\b(?!\s+of\b)/,
  /\bacross\s+the\s+(?:country|state|states|border|map|world|ocean|sea|desert|plains|water)\b/,
  /\b(?:pack|packs|packed|packing)\s+(?:up\s+)?(?:my|our|your|his|her|the)\s+(?:bags?|car|things|suitcase|truck)\b/,
  /\bout\s+of\s+(?:this|that)\s+(?:town|city|place)\b/,
  /\brear-?\s?view\b/,
  /\bon\s+(?:my|our|your|the)\s+way\s+(?:home|back|out|to\s+you)\b/,
];

// Mood places: [kind, pattern, reject(lower, index, matchText, original)].
const DRIVE_EMOTION = /^\s+(?:(?:me|you|him|her|us|them|myself|yourself)\s+)?(?:crazy|wild|mad|insane|nuts|bananas|up\s+the\s+wall|to\s+(?:drink|tears|madness|distraction|the\s+edge)|out\s+of\s+(?:my|your|his|her|their)\s+mind|it\s+home)/;
const DRIVE_LITERAL = /^\s+(?:me|you|him|her|us|them)\s+(?:home|to\s+the|down|through|around|across|out\s+to|back|away)\b/;
const MOOD = [
  ["ocean", /\b(?:oceans?|seas|seaside|coast|coastline|shores?|shoreline|beach|beaches|harbou?r|sea)\b/, (lo, i, m) =>
    /^\s+of\b/.test(lo.slice(i + m.length)) ||                      // "a sea of faces"
    (/^shores?$/.test(m) && /^\s+up\b/.test(lo.slice(i + m.length)))],   // "shore up"
  ["road", /\b(?:highways?|freeways?|interstate|motorway|turnpike|backroads?|roads?)\b/, (lo, i, m, orig) =>
    isName(orig, i) ||
    /^\s+to\s+(?:recovery|success|ruin|redemption)\b/.test(lo.slice(i + m.length)) ||
    /\b(?:middle\s+of\s+the|one\s+for\s+the)\s+$/.test(lo.slice(0, i))],
  ["road", /\b(?:drive|drives|drove|driving)\b(?!-)/, (lo, i, m) => {
    const after = lo.slice(i + m.length), before = lo.slice(0, i);
    if (/(?:hard|sex|test|disk|flash|thumb|usb)[\s-]+$/.test(before)) return true;
    if (DRIVE_EMOTION.test(after) || /^\s+force\b/.test(after)) return true;
    if (/^\s+(?:me|you|him|her|us|them)\b/.test(after) && !DRIVE_LITERAL.test(after)) return true;
    return /^\s+(?:it|that|this)\s+home\b/.test(after);
  }],
  ["city", /\b(?:city|cities|downtown|skyline|skyscrapers?|streets|subway|boulevards?)\b/, () => false],
  ["town", /\b(?:town|towns|village|villages|small-town)\b/, (lo, i, m) =>
    /\b(?:go|goes|went|going)\s+to\s+$/.test(lo.slice(0, i)) && /^\s+on\b/.test(lo.slice(i + m.length))],   // "went to town on it"
  ["home", /\b(?:home|homeward|hometown|front\s+porch|porch\s+light|doorstep)\b/, (lo, i, m) => {
    const after = lo.slice(i + m.length), before = lo.slice(0, i);
    if (m === "home" && /^[\s-]+(?:runs?|team|page|screen|plate|stretch|base|game|button|office|made|work)\b/.test(after)) return true;
    return m === "home" && /\b(?:bring|brings|brought|bringing|hit|hits|drive|drives|drove|driving|hammer|hammered|ram|rammed)\s+(?:it|that|this|the\s+\w+)\s+$/.test(before);
  }],
];

// A capitalised word in the middle of a sentence, or one after a capitalised word ("Mill road"),
// is part of a name ("Abbey Road"). Lines in Title Case or ALL CAPS carry no such signal.
function isName(orig, i) {
  const words = orig.match(/[A-Za-z][A-Za-z']*/g) || [];
  if (words.length >= 3) {
    const caps = words.filter((w) => /^[A-Z]/.test(w)).length;
    if (caps / words.length >= 0.8) return false;
  }
  const before = orig.slice(0, i);
  const sentenceStart = /(?:^|[.!?]\s*)["'(]*\s*$/.test(before);
  if (/^[A-Z]/.test(orig[i] || "") && !sentenceStart) return true;
  const prev = /([A-Za-z][A-Za-z']*)\s+$/.exec(before);
  if (prev && /^[A-Z]/.test(prev[1]) && prev[1] !== "I" && !/(?:^|[.!?]\s*)["'(]*\s*$/.test(before.slice(0, prev.index))) return true;
  return false;
}

const tidy = (s) => s.replace(/[\s.,!?;:-]+$/, "").trim();

// -> null | {type: "journey" | "mood", kind: "journey" | town | city | road | ocean | home,
//            matched: text from the line, at: its index}
export function classifyLine(text) {
  const orig = clean(text);
  if (!orig.trim()) return null;
  const lo = orig.toLowerCase();
  const src = lo.length === orig.length ? orig : lo;   // indexes into the original when they line up
  for (const re of JOURNEY) {
    const m = re.exec(lo);
    if (m) return { type: "journey", kind: "journey", matched: tidy(src.slice(m.index, m.index + m[0].length)), at: m.index };
  }
  let best = null;
  for (const [kind, re, reject] of MOOD) {
    const g = new RegExp(re.source, "g");
    let m;
    while ((m = g.exec(lo))) {
      if (best && m.index >= best.at) break;
      if (!reject(lo, m.index, m[0], src)) { best = { type: "mood", kind, matched: tidy(src.slice(m.index, m.index + m[0].length)), at: m.index }; break; }
    }
  }
  return best;
}

// Which lines get a mood or journey card. texts: the song's lyric lines in order (empty lines
// already left out); real[i]: line i names a real place (it gets the real card, exempt from the
// cap). A mood/journey card needs at least `gap` lines since the last map card of any kind, is
// never right before a real-place card, and a repeated line (a chorus) waits REPEAT_GAP lines.
// Returns Map(line index -> classifyLine result).
export function planMoments(texts, real = [], { gap = MOMENT_GAP, repeatGap = REPEAT_GAP } = {}) {
  const out = new Map();
  const seen = new Map();
  let last = -Infinity;
  for (let i = 0; i < texts.length; i++) {
    if (real[i]) { last = i; continue; }
    if (i - last < gap || real[i + 1]) continue;
    const m = classifyLine(texts[i]);
    if (!m) continue;
    const key = clean(texts[i]).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key) && i - seen.get(key) < repeatGap) continue;
    out.set(i, m);
    seen.set(key, i);
    last = i;
  }
  return out;
}

// The card's text: the words from the line as its title, and what kind of map it is.
const SUB = { journey: "Trip · on the way", road: "Road trip", town: "Small town", city: "Downtown", ocean: "By the sea", home: "Home" };
export function momentLabels(m) {
  let name = String(m.matched || "").replace(/^(?:i'm|im|i am|we're|we are|you're|you are|she's|he's|they're)\s+/i, "");
  name = name.charAt(0).toUpperCase() + name.slice(1);
  let sub = SUB[m.kind] || "Shared location";
  if (sub.toLowerCase() === name.toLowerCase()) sub = "Shared location";
  return { name, sub };
}
