// A song as a walk: one leg per lyric line, longer lines walking further.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - MapPlan (lines, spans, announced, end, legAt, walked)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Input is the song's timed words, grouped by lyric line: lines[i] is an array of
// {text, start_ms, end_ms}. A line with no words is not a leg (Stanza's TimedLyrics never carries
// an empty line either). Times are kept in whole milliseconds for the seed key, so the same song
// walks the same way in every browser and language; the walk itself works in seconds like the
// source. Pure: no DOM.
//
// The plan also decides, once, which legs turn onto a street named after their lyric
// (lyricstreets.js): `streets[leg]` is that name or null.

import { createSeed } from "./mapmath.js";
import { planLyricStreets } from "./lyricstreets.js";

// How far one line walks, in metres; the same limits as the source.
export const LEG_RULES = Object.freeze({
  metresPerWord: 38,
  shortestLeg: 130,
  longestLeg: 480,
  announceDelay: 0.3,   // the next leg appears this long after a line ends
  shortestWord: 0.14,   // seconds; a very short word still moves the puck a little
  restGap: 0.8,         // a longer silence between two words is a rest: the puck waits it out
});

// When each word moves the puck: from where the word before it finished to the end of this one, so
// a sung phrase is walked in one movement instead of stopping and setting off at every word.
// Each word still carries one equal share of the leg, and still reaches it where the word ends
// (MapPlan's per-word share, timed). A breath between words is walked through; a longer silence is
// a rest, and the puck stands still until the next word begins.
function movesFor(words) {
  const moves = [];
  const end = words.at(-1).end;
  const minDuration = Math.min(LEG_RULES.shortestWord, (end - words[0].start) / words.length);
  let from = words[0].start;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const next = words[index + 1];
    const latestEnd = end - (words.length - index - 1) * minDuration;
    // Reserve time for the remaining words, even when the whole line is very short.
    const to = next ? Math.min(latestEnd, Math.max(word.end, from + minDuration)) : end;
    moves.push({ from, to });
    if (!next) break;
    from = next.start - word.end <= LEG_RULES.restGap
      ? to : Math.min(latestEnd, Math.max(next.start, to));
  }
  return moves;
}

// lines: [[{text, start_ms, end_ms}, ...], ...] in song order. Returns null without words.
export function createPlan(lines) {
  const groups = [];
  const everyWord = [];
  for (const words of lines || []) {
    if (!Array.isArray(words) || !words.length) continue;
    const group = [];
    for (const word of words) {
      const startMs = Math.round(Number(word.start_ms));
      const endMs = Math.round(Number(word.end_ms));
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      group.push({
        text: String(word.text ?? ""),
        start: startMs / 1000,
        end: Math.max(startMs, endMs) / 1000,
        startMs,
        endMs: Math.max(startMs, endMs),
        line: groups.length,
      });
    }
    if (!group.length) continue;
    groups.push(group);
    for (const entry of group) {
      everyWord.push(`${entry.text}\u0001${entry.line}\u0001${entry.startMs}\u0001${entry.endMs}`);
    }
  }
  const all = groups.flat();
  if (!all.length) return null;

  const first = all[0];
  const last = all[all.length - 1];
  // Seeded by a few facts about the song only, so a song keeps the walk it always had.
  const walk = `map|${all.length}|${first.startMs}|${last.endMs}|${first.text}`;
  const seed = createSeed(walk);
  const song = `${walk}|${createSeed(everyWord.join("\n")).value.toString()}`;

  const legs = groups.map((words) => ({
    start: words[0].start,
    end: words[words.length - 1].end,
    words,
    moves: movesFor(words),
  }));
  const spans = legs.map((line) => Math.min(
    Math.max(line.words.length * LEG_RULES.metresPerWord, LEG_RULES.shortestLeg),
    LEG_RULES.longestLeg,
  ));
  const announced = legs.map((line, index) => (index === 0
    ? 0
    : Math.min(line.start, legs[index - 1].end + LEG_RULES.announceDelay)));

  // One street name (or none) per leg, from the words alone: the same song always gets the same ones.
  const streets = planLyricStreets(legs.map((line) => line.words.map((word) => word.text).join(" ")));

  return {
    song,
    seed,
    streets,
    lines: legs,
    spans,
    announced,
    end: last.end,
    // The leg playing at a moment: the last one announced, or the first before the song starts.
    legAt(time) {
      for (let index = announced.length - 1; index >= 0; index--) {
        if (announced[index] <= time) return index;
      }
      return 0;
    },
    // How much of a leg has been walked: each word walks its share from where the one before it
    // finished (see movesFor), so the puck keeps moving through a phrase and rests only in a
    // silence longer than LEG_RULES.restGap. Time only: a seek lands on the same walk.
    walked(leg, time) {
      const line = legs[Math.min(Math.max(leg, 0), legs.length - 1)];
      if (!line) return 0;
      if (time <= line.start) return 0;
      if (time >= line.end) return 1;
      const share = 1 / line.moves.length;
      for (let index = 0; index < line.moves.length; index++) {
        const move = line.moves[index];
        if (time >= move.to) continue;
        const span = move.to - move.from;
        const part = span > 0 ? (time - move.from) / span : 1;
        return (index + Math.min(1, Math.max(0, part))) * share;
      }
      return 1;
    },
  };
}
